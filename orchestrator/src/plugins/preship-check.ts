/**
 * `timon plugin check <dir>`: what a plugin author runs before sending a
 * package to someone else (TODO #643). The rules live in the MIT package
 * `@timon-ai/plugin-check` (`packages/plugin-check/`), which the marketplace
 * verifier runs too; the daemon compiles its copy (`plugins/plugin-check/`,
 * generated) and hands it the judges only Timon holds.
 *
 * Read-only and local on purpose: no daemon route, no MCP tool (a folder
 * reader reachable from the network is a file reader), and the plugin's code
 * is never run — npm lists the files of a copy stripped of its `scripts`
 * (`npmPackLister`). Checks that need the code to run (`inject`) stay with
 * admission, at install time.
 *
 * The manifest, models-pack, team-document and signature verdicts are the ones
 * the install sheet (`PluginInstallSources.preview`) and admission give,
 * through the same functions: what passes here is what the recipient sees.
 */
import { getHost } from '../host/index.js';
import { dictationModelsProblem, hasHostHalf, isPureTeamPack, standaloneIconProblem, teamDocumentProblem } from './loader.js';
import { currentNodeRuntime, nodeEngineProblem, nodeEngineRange, nodeRangeSatisfied, type NodeRuntimeFacts } from './node-engine.js';
import { dictationEgressLines, manifestField, readManifest, SENSITIVE_PLUGIN_PERMISSIONS, type PluginManifest } from './manifest.js';
import {
  checkPluginFolder as runChecks,
  createNpmPackLister,
  type CheckReport,
  type EngineJudge,
  type ManifestFacts,
  type ManifestReader,
  type PackLister,
  type SignatureVerifier,
} from './plugin-check/check.js';
import { PLUGIN_PUBLIC_KEYS, type PluginPublicKey } from './pubkey.js';
import { verifyPluginDirectory } from './signature.js';

export { checkExitCode, formatCheckReport, npmCouldNotStart } from './plugin-check/check.js';
export type { CheckFinding, CheckLevel, CheckReport, InstallSheet, JustifiedFinding, PackLister, PackSource } from './plugin-check/check.js';

export type CheckOptions = {
  strict?: boolean;
  /** The author's own words (name, handle, domain, project): each hit is an error. */
  deny?: readonly string[];
  keys?: readonly PluginPublicKey[];
  pack?: PackLister;
  /**
   * The Node `engines.node` is read against: the daemon's, which the CLI asks
   * for, otherwise this process's own (an estimate the message admits).
   */
  runtime?: NodeRuntimeFacts;
};

export async function checkPluginFolder(dir: string, opts: CheckOptions = {}): Promise<CheckReport> {
  return runChecks(dir, {
    strict: opts.strict,
    deny: opts.deny,
    pack: opts.pack ?? npmPackLister,
    manifest: daemonManifestReader,
    signature: signatureVerifier(opts.keys ?? PLUGIN_PUBLIC_KEYS),
    engine: engineJudge(opts.runtime),
  });
}

/** `npm pack --dry-run`, started through the host adapter (it finds npm off the PATH too). */
export const npmPackLister: PackLister = createNpmPackLister((command, args, opts) => getHost().execAsync(command, args, opts));

/** The very reader admission and the install sheet use, the models pack and team document included. */
const daemonManifestReader: ManifestReader = (json, dir) => {
  const res = readManifest(json);
  if (!res.ok) return { ok: false, rule: 'manifest', key: manifestField(json) === undefined ? null : 'timon', message: res.message };
  const models = dictationModelsProblem(dir, res.manifest);
  if (models) return { ok: false, rule: 'manifest', key: 'models', message: models };
  // The team document is checked by the reader admission uses, pack rules included.
  const team = teamDocumentProblem(dir, res.manifest);
  if (team) return { ok: false, rule: 'team', key: 'team', message: team };
  const icon = standaloneIconProblem(dir, res.manifest);
  if (icon) return { ok: false, rule: 'manifest', key: 'standalone', message: icon };
  return { ok: true, manifest: factsOf(res.manifest, hasHostHalf(dir, json, res.manifest)) };
};

function factsOf(manifest: PluginManifest, hostHalf: boolean): ManifestFacts {
  return {
    id: manifest.id,
    label: manifest.label ?? null,
    kind: manifest.kind,
    permissions: manifest.permissions,
    sensitive: SENSITIVE_PLUGIN_PERMISSIONS,
    secrets: (manifest.secrets ?? []).map((s) => ({ name: s.name, mode: s.mode })),
    hosts: (manifest.http?.hosts ?? []).map((h) => h.host),
    binaries: (manifest.provider?.binaries ?? []).map((b) => b.name),
    assets: [manifest.icon, manifest.cover, ...manifest.screenshots].filter((a): a is string => Boolean(a)),
    team: manifest.team?.manifest ?? null,
    dictation: dictationEgressLines(manifest),
    licenseRequired: manifest.license.required,
    pureTeamPack: isPureTeamPack(manifest),
    hostHalf,
  };
}

/**
 * Absent is the author's state before the distributor signs; present and
 * wrong is what the recipient's Timon refuses outright. It covers what npm
 * ships (`timon plugin sign`), so a working folder is read through that list.
 */
function signatureVerifier(keys: readonly PluginPublicKey[]): SignatureVerifier {
  return (dir, signedFiles) => {
    const verdict = verifyPluginDirectory(dir, keys, new Date(), signedFiles);
    return verdict.ok ? { ok: true } : { ok: false, message: verdict.message };
  };
}

/** engines.node: what the daemon refuses at install, and at load (TODO #763). */
function engineJudge(runtimeArg: NodeRuntimeFacts | undefined): EngineJudge {
  return (json, manifest) => {
    const range = nodeEngineRange(json);
    if (!range) return null;
    const runtime = runtimeArg ?? currentNodeRuntime('local');
    const fits = nodeRangeSatisfied(range, runtime.node);
    if (fits === null) {
      return { level: 'warn', message: `engines.node \`${range}\` is not a range Timon can read: it is not checked at install, so a daemon whose Node is too old loads the plugin anyway` };
    }
    if (!fits) return { level: 'error', message: nodeEngineProblem(json, manifest.id, runtime) ?? `engines.node \`${range}\` excludes Node ${runtime.node}` };
    return null;
  };
}
