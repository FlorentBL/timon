/**
 * What the update service keeps between two daemon runs, under
 * `<home>/marketplace/` (CDC F-UPD-1, F-UPD-3, F-UPD-4):
 *
 * - `updates.json`: the plugins whose updates apply on their own (off unless
 *   a person switched them on: decision 13), the updates already announced
 *   (one notification per wave, never twice for the same `id@version`), the
 *   version a rollback left (auto-update never brings it back by itself), and
 *   the release kept for a rollback.
 * - `rollback/<id>/<version>.tgz`: the archive of the release an update
 *   replaced, one per plugin. A second update replaces it.
 *
 * The archive is taken BEFORE the update, from where the plugins root
 * recorded the installed release (`file:<name>-<version>.tgz`, how the gallery
 * lays an archive down), and only becomes the kept one once the plugin really
 * runs the new version: a preview nobody confirmed changes nothing.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { isMarketplaceVersion } from './contract.js';

export const UPDATES_FILE = 'updates.json';
export const ROLLBACK_DIRNAME = 'rollback';
/** Announced updates remembered; past it the oldest are forgotten, which only risks one repeat. */
const NOTIFIED_MAX = 500;

const PluginIdSchema = z.string().regex(/^[a-z0-9-]{3,40}$/);
const VersionSchema = z.string().max(64).refine(isMarketplaceVersion);
const ReleaseSchema = z.object({ pkg: z.string().min(1).max(214), version: VersionSchema });
const PendingSchema = ReleaseSchema.extend({ to: VersionSchema });

// Every fallback is built afresh: a literal given to `.catch` is one object
// shared by every parse, and the state is mutated in place.
const StateSchema = z.object({
  auto: z.record(PluginIdSchema, z.literal(true)).catch(() => ({})),
  notified: z.array(z.string().max(120)).max(NOTIFIED_MAX).catch(() => []),
  held: z.record(PluginIdSchema, VersionSchema).catch(() => ({})),
  kept: z.record(PluginIdSchema, ReleaseSchema).catch(() => ({})),
  pending: z.record(PluginIdSchema, PendingSchema).catch(() => ({})),
}).catch(() => ({ auto: {}, notified: [], held: {}, kept: {}, pending: {} }));
type State = z.infer<typeof StateSchema>;

export type KeptRelease = { pkg: string; version: string; file: string };

function safeFileName(value: string): string {
  return value.replace(/^@/, '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^[.-]+/, '').slice(0, 100) || 'plugin';
}

/** `@acme/foo@1.2.0` laid in the plugins root the way the gallery names an archive it persists. */
export function pluginsRootArchiveName(pkg: string, version: string): string {
  return `${safeFileName(pkg)}-${safeFileName(version)}.tgz`;
}

/**
 * The archive file the plugins root recorded for `pkg`, or `null` when it was
 * installed from something else (a folder, the registry): no copy of it can
 * be put back.
 */
export function recordedArchive(pluginsRoot: string, pkg: string): string | null {
  let deps: unknown;
  try {
    deps = (JSON.parse(readFileSync(join(pluginsRoot, 'package.json'), 'utf8')) as { dependencies?: unknown }).dependencies;
  } catch {
    return null;
  }
  if (typeof deps !== 'object' || deps === null) return null;
  const spec = (deps as Record<string, unknown>)[pkg];
  if (typeof spec !== 'string' || !spec.startsWith('file:') || !/\.(tgz|tar\.gz)$/i.test(spec)) return null;
  const file = resolve(pluginsRoot, spec.slice('file:'.length));
  try {
    return statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

export class UpdateStore {
  private state: State;

  constructor(private readonly dir: string) {
    this.state = this.read();
  }

  private read(): State {
    try {
      return StateSchema.parse(JSON.parse(readFileSync(join(this.dir, UPDATES_FILE), 'utf8')));
    } catch {
      return StateSchema.parse({});
    }
  }

  /** Read before every access: an uninstall, the CLI's included, edits the file under the daemon. */
  private refresh(): State {
    this.state = this.read();
    return this.state;
  }

  private save(): void {
    mkdirSync(this.dir, { recursive: true });
    const file = join(this.dir, UPDATES_FILE);
    const temp = `${file}.tmp`;
    writeFileSync(temp, `${JSON.stringify(this.state, null, 2)}\n`);
    renameSync(temp, file);
  }

  private archivePath(id: string, version: string): string {
    return join(this.dir, ROLLBACK_DIRNAME, id, `${safeFileName(version)}.tgz`);
  }

  // -- auto-update ----------------------------------------------------------

  autoEnabled(id: string): boolean {
    return this.refresh().auto[id] === true;
  }

  autoPlugins(): string[] {
    return Object.keys(this.refresh().auto);
  }

  setAuto(id: string, enabled: boolean): void {
    this.refresh();
    if (enabled) this.state.auto[id] = true;
    else delete this.state.auto[id];
    this.save();
  }

  // -- announced waves ------------------------------------------------------

  /** The keys never announced yet, which are now remembered as announced. */
  announce(keys: readonly string[]): string[] {
    const known = new Set(this.refresh().notified);
    const fresh = [...new Set(keys)].filter((key) => !known.has(key));
    if (fresh.length === 0) return [];
    this.state.notified = [...this.state.notified, ...fresh].slice(-NOTIFIED_MAX);
    this.save();
    return fresh;
  }

  // -- the version a rollback left -----------------------------------------

  held(id: string): string | null {
    return this.refresh().held[id] ?? null;
  }

  hold(id: string, version: string | null): void {
    this.refresh();
    if (version) this.state.held[id] = version;
    else delete this.state.held[id];
    this.save();
  }

  // -- the release kept for a rollback --------------------------------------

  kept(id: string): KeptRelease | null {
    const release = this.refresh().kept[id];
    if (!release) return null;
    const file = this.archivePath(id, release.version);
    return existsSync(file) ? { ...release, file } : null;
  }

  /**
   * Copies the archive of the installed release aside before it is replaced
   * by `to`. `false` when the plugins root recorded no archive for it: the
   * update can still go on, without a way back.
   */
  snapshot(id: string, release: { pkg: string; version: string }, to: string, pluginsRoot: string): boolean {
    const source = recordedArchive(pluginsRoot, release.pkg);
    if (!source) return false;
    const target = this.archivePath(id, release.version);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target);
    const previous = this.refresh().pending[id];
    if (previous && previous.version !== release.version && previous.version !== this.state.kept[id]?.version) {
      rmSync(this.archivePath(id, previous.version), { force: true });
    }
    this.state.pending[id] = { pkg: release.pkg, version: release.version, to };
    this.save();
    return true;
  }

  /**
   * Reads what the plugin runs now. The snapshot becomes the kept release once
   * the plugin runs the version it was taken for, and the release kept before
   * it is deleted: one archive per plugin. Still on the snapshot's own
   * version, nothing changed yet; on any other, the snapshot is dropped.
   */
  settle(id: string, installed: { pkg: string; version: string } | null): void {
    const pending = this.refresh().pending[id];
    if (!pending) return;
    if (installed && installed.pkg === pending.pkg && installed.version === pending.version) return;
    delete this.state.pending[id];
    if (installed && installed.pkg === pending.pkg && installed.version === pending.to) {
      const before = this.state.kept[id];
      if (before && before.version !== pending.version) rmSync(this.archivePath(id, before.version), { force: true });
      this.state.kept[id] = { pkg: pending.pkg, version: pending.version };
    } else if (pending.version !== this.state.kept[id]?.version) {
      rmSync(this.archivePath(id, pending.version), { force: true });
    }
    this.save();
  }

  pendingFor(id: string): { version: string; to: string } | null {
    const pending = this.refresh().pending[id];
    return pending ? { version: pending.version, to: pending.to } : null;
  }

  // -- uninstall ------------------------------------------------------------

  /**
   * Drops everything kept for a plugin that was removed. Automatic updates were
   * a person's yes for that install: a later one starts manual. `true` when
   * they were on.
   */
  forget(id: string): boolean {
    if (!PluginIdSchema.safeParse(id).success) return false;
    const state = this.refresh();
    const auto = state.auto[id] === true;
    if (!auto && !state.held[id] && !state.kept[id] && !state.pending[id]) return false;
    delete state.auto[id];
    delete state.held[id];
    delete state.kept[id];
    delete state.pending[id];
    this.save();
    rmSync(join(this.dir, ROLLBACK_DIRNAME, id), { recursive: true, force: true });
    return auto;
  }
}
