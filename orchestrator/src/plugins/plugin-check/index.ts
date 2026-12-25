// Generated from packages/plugin-check/src/index.ts by packages/plugin-check/scripts/gen-daemon-copy.mjs: do not edit.
/**
 * `@timon-ai/plugin-check`: the checks a Timon plugin package goes through
 * before it is shared. `checkPlugin` is the stable entry point: a folder in,
 * a flat list of findings out. `checkPluginFolder` gives the full report
 * `timon plugin check` prints (install sheet, shipped files, justifications).
 */
import { checkPluginFolder, type CheckOptions, type CheckReport } from './check.js';

export {
  checkExitCode,
  checkPluginFolder,
  createNpmPackLister,
  formatCheckReport,
  npmCouldNotStart,
} from './check.js';
export type {
  CheckFinding,
  CheckLevel,
  CheckOptions,
  CheckReport,
  EngineJudge,
  InstallSheet,
  JustifiedFinding,
  ManifestFacts,
  ManifestReader,
  ManifestVerdict,
  PackExec,
  PackExecResult,
  PackLister,
  PackSource,
  SignatureVerifier,
} from './check.js';

export type FindingLevel = 'error' | 'warning' | 'info';

export type Finding = {
  level: FindingLevel;
  /** The rule that fired (`machine-path`, `packed-env`…), stable across versions. */
  code: string;
  message: string;
  /** Relative to the plugin folder, `/`-separated; absent for a finding about the whole package. */
  file?: string;
  /** 1-based, when the finding points at a line. */
  line?: number;
};

export type PluginCheckResult = {
  /** No finding of level `error`. */
  ok: boolean;
  findings: Finding[];
};

/**
 * Checks the plugin package in `dir`: a working folder, or an unpacked archive
 * (`{ archive: true }`, the `package/` folder of a `.tgz`). Errors first, then
 * warnings, then what the check left to a person or saw justified (`info`).
 */
export async function checkPlugin(dir: string, opts: CheckOptions = {}): Promise<PluginCheckResult> {
  return findingsOf(await checkPluginFolder(dir, opts));
}

/** The flat list of a full report. */
export function findingsOf(report: CheckReport): PluginCheckResult {
  const findings: Finding[] = report.findings.map((f) => ({
    level: f.level === 'warn' ? 'warning' : f.level,
    code: f.rule,
    message: f.message,
    file: f.file,
    ...(f.line > 0 ? { line: f.line } : {}),
  }));
  for (const f of report.justified) {
    findings.push({ level: 'info', code: f.rule, message: `${f.message} (justified: ${f.reason})`, file: f.file, ...(f.line > 0 ? { line: f.line } : {}) });
  }
  for (const item of report.manual) findings.push({ level: 'info', code: 'manual', message: item });
  return { ok: report.ok, findings };
}
