/**
 * What uninstalling a plugin from the app would remove, and why it may not.
 * The removal itself is `removePlugin`; this only reads.
 *
 * Stricter than `timon plugin remove`, which the operator runs knowing the
 * machine: from the app, a plugin another installed one needs stays.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CATALOG } from '../kernel/catalog.js';
import { CONFIG_FILE } from '../config/load.js';
import { PLUGINS_DIR } from '../paths.js';
import { resolveBuiltins, type ResolvedBuiltin } from './builtin.js';
import { builtinNamed, bundleChildIds, packageOfId } from './install.js';
import { discoverPlugins } from './loader.js';
import { resolveId } from './toggle.js';

export type UninstallPlan = {
  id: string;
  pkg: string;
  label: string | null;
  /** The plugins a bundle takes with it. */
  children: Array<{ id: string; label: string | null }>;
};

export type UninstallRefusalCode = 'unknown' | 'module' | 'builtin' | 'required';

export class UninstallRefusal extends Error {
  constructor(
    readonly code: UninstallRefusalCode,
    message: string,
    /** `required` only: the installed plugins that need what would be removed. */
    readonly requiredBy: string[] = [],
  ) {
    super(message);
    this.name = 'UninstallRefusal';
  }
}

export type UninstallPlanOptions = {
  root?: string;
  config?: string;
  builtins?: readonly ResolvedBuiltin[];
};

type Discovered = ReturnType<typeof discoverPlugins>[number];

const idOf = (d: Discovered): string => ('refusal' in d ? d.pkg : d.manifest.id);
const labelOf = (d: Discovered | undefined): string | null => (d && !('refusal' in d) ? d.manifest.label ?? null : null);

/** The npm dependencies of an installed package; none when its `package.json` cannot be read. */
function dependenciesOf(dir: string): string[] {
  try {
    const json = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { dependencies?: unknown };
    return typeof json.dependencies === 'object' && json.dependencies !== null ? Object.keys(json.dependencies) : [];
  } catch {
    return [];
  }
}

/** `id` is what the gallery shows: a manifest id, or the npm name of a refused package. */
export function planUninstall(id: string, opts: UninstallPlanOptions = {}): UninstallPlan {
  const root = opts.root ?? PLUGINS_DIR;
  const builtins = opts.builtins ?? resolveBuiltins();
  const module = () => new UninstallRefusal('module', `\`${id}\` is a module of Timon, not an installed plugin — it can only be disabled`);
  const builtin = () => new UninstallRefusal('builtin', `\`${id}\` is built into Timon and cannot be uninstalled — disable it instead`);
  if (CATALOG.some((m) => m.id === id)) throw module();
  // The gallery shows the built-in under its id; a user copy of it is listed under its npm name.
  if (builtinNamed(id, builtins) === id) throw builtin();
  const pkg = packageOfId(id, root);
  if (!pkg) {
    if (builtinNamed(id, builtins)) throw builtin();
    if (CATALOG.some((m) => m.id === resolveId(id))) throw module();
    throw new UninstallRefusal('unknown', `unknown plugin \`${id}\``);
  }

  const installed = discoverPlugins(root);
  const target = installed.find((d) => d.pkg === pkg);
  const manifest = target && !('refusal' in target) ? target.manifest : null;
  const children = bundleChildIds(manifest, opts.config ?? CONFIG_FILE).map((childId) => {
    const childPkg = packageOfId(childId, root);
    return { id: childId, pkg: childPkg, label: labelOf(installed.find((d) => d.pkg === childPkg)) };
  });

  const leaving = new Set([pkg, ...children.flatMap((c) => (c.pkg ? [c.pkg] : []))]);
  const leavingIds = new Set([...(manifest ? [manifest.id] : []), ...children.map((c) => c.id)]);
  const requiredBy = installed
    .filter((d) => !leaving.has(d.pkg))
    .filter((d) => (!('refusal' in d) && d.manifest.contains.some((c) => leavingIds.has(c)))
      || dependenciesOf(d.dir).some((dependency) => leaving.has(dependency)))
    .map(idOf);
  if (requiredBy.length) {
    throw new UninstallRefusal('required', `\`${id}\` is needed by ${requiredBy.join(', ')} — uninstall that first`, requiredBy);
  }
  return { id: manifest?.id ?? pkg, pkg, label: labelOf(target), children: children.map(({ id: childId, label }) => ({ id: childId, label })) };
}
