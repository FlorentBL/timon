/**
 * timon-job-run, the Windows launcher of `execTree` (`native/timon-job-run/`):
 * where the daemon finds it, how a launch is handed to it, and what its own
 * exit codes mean.
 *
 * The launcher starts the program suspended, puts it in a Job Object with
 * KILL_ON_JOB_CLOSE and no breakaway, then lets it run: nothing the program
 * starts can leave the job, and the job ends when the program exits, when the
 * launcher is killed, or when the daemon dies (libuv holds the launcher in its
 * own kill-on-close job). See docs/KILL-TREE.md.
 */
import { execFile, spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { statSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Exit codes of the launcher itself, each with one stderr line starting with `JOB_RUN_PREFIX`. */
export const JOB_RUN_EXIT = Object.freeze({
  /** The job could not be set up: nothing of the program ran, it may be run without the launcher. */
  setup: 125,
  /** The program could not be started. */
  startFailed: 127,
});

export const JOB_RUN_PREFIX = 'timon-job-run: ';

/** The orchestrator folder: `src/host/` in a checkout, `dist/host/` once built. */
const ORCHESTRATOR_ROOT = fileURLToPath(new URL('../..', import.meta.url));

/**
 * Where the launcher may sit, best first: inside the daemon release of a
 * package (`resources/orchestrator/native/`, covered by the signed release
 * manifest), then the build folder of a source checkout.
 */
export function jobRunCandidates(orchestratorRoot = ORCHESTRATOR_ROOT, arch: string = process.arch): string[] {
  return [
    join(orchestratorRoot, 'native', 'timon-job-run.exe'),
    join(orchestratorRoot, '..', 'native', 'timon-job-run', 'build', `win32-${arch}`, 'timon-job-run.exe'),
  ];
}

function isFile(file: string): boolean {
  try { return statSync(file).isFile(); } catch { return false; }
}

/** The launcher to use, or null: Windows only, and none may be built here. */
export function findJobRun(options: { platform?: NodeJS.Platform; orchestratorRoot?: string; arch?: string; exists?: (file: string) => boolean } = {}): string | null {
  if ((options.platform ?? process.platform) !== 'win32') return null;
  return jobRunCandidates(options.orchestratorRoot, options.arch).find(options.exists ?? isFile) ?? null;
}

/**
 * One argument as the C runtime reads it back (`CommandLineToArgvW` rules),
 * quoted only when it must be, as libuv does for a spawn: a program then
 * receives through the launcher exactly what a direct spawn would give it.
 */
export function quoteWindowsArg(arg: string): string {
  if (arg === '') return '""';
  if (!/[ \t"]/.test(arg)) return arg;
  let out = '"';
  let backslashes = 0;
  for (const ch of arg) {
    if (ch === '\\') { backslashes++; continue; }
    // Backslashes are literal unless a quote follows them: then each is doubled, and the quote escaped.
    out += ch === '"' ? `${'\\'.repeat(backslashes * 2 + 1)}"` : `${'\\'.repeat(backslashes)}${ch}`;
    backslashes = 0;
  }
  // Trailing backslashes would escape the closing quote.
  return `${out}${'\\'.repeat(backslashes * 2)}"`;
}

/**
 * The command line CreateProcess receives for `file` and `args`, built the way
 * libuv builds it: the program's own name first, each part quoted, or joined
 * as is with `windowsVerbatimArguments` (the `cmd.exe /d /s /c "…"` of an npm
 * shim, `windows-shell.ts`).
 */
export function windowsCommandLine(file: string, args: readonly string[], verbatim: boolean): string {
  const parts = [file, ...args];
  return (verbatim ? parts : parts.map(quoteWindowsArg)).join(' ');
}

/** What the launcher is given for one launch. */
export function jobRunArgs(file: string, args: readonly string[], verbatim: boolean): string[] {
  return ['--', file, windowsCommandLine(file, args, verbatim)];
}

type Start = (file: string, args: readonly string[], opts: SpawnOptions) => ChildProcess;

/**
 * A spawn that runs the program through `launcher`, with the options the
 * caller gave the program (environment, folder, pipes): the launcher passes
 * them on. A program named by a relative path is started directly: the
 * launcher never searches, and a search would start in the caller's folder.
 */
export function jobRunSpawn(launcher: string, start: Start = nodeSpawn): Start {
  return (file, args, opts) => {
    if (!win32.isAbsolute(file)) return start(file, args, opts);
    const { windowsVerbatimArguments, ...rest } = opts;
    return start(launcher, jobRunArgs(file, args, windowsVerbatimArguments === true), rest);
  };
}

/** Whether the answer of a launch is the launcher's own refusal to set up the job: then nothing of the program ran. */
export function jobRunSetupFailed(code: number | null, stderr: string): boolean {
  return code === JOB_RUN_EXIT.setup && stderr.startsWith(JOB_RUN_PREFIX);
}

/** How long the one-time check that the launcher runs here may take. */
const PROBE_MS = 5_000;

export type JobRunProbe = (launcher: string, timeoutMs: number) => Promise<string | null>;

/** Runs `--version`; null when it answers as the launcher, else why not. */
export const probeJobRun: JobRunProbe = (launcher, timeoutMs) => new Promise((resolve) => {
  execFile(launcher, ['--version'], { timeout: timeoutMs, windowsHide: true }, (error, stdout) => {
    if (error) resolve(error.message.split(/\r?\n/)[0] ?? 'failed');
    else if (!String(stdout).startsWith('timon-job-run ')) resolve(`answered ${JSON.stringify(String(stdout).trim())}`);
    else resolve(null);
  });
});

let launcherAnswer: Promise<string | null> | undefined;
let launcherFor: string | null | undefined;
let launcherOff = false;
let warnedMissing = false;
let probeForTest: JobRunProbe | null = null;
let findForTest: (() => string | null) | null = null;

/** Test-only: replaces the launcher search and its probe; `null` for both goes back to the machine. */
export function setJobRunForTest(find: (() => string | null) | null, probe: JobRunProbe | null = null): void {
  findForTest = find;
  probeForTest = probe;
  launcherAnswer = undefined;
  launcherFor = undefined;
  launcherOff = false;
  warnedMissing = false;
}

/**
 * Stops using the launcher for the rest of this process: it refused to set up
 * a job, which no later launch would change (a job policy of the machine).
 */
export function disableJobRun(reason: string): void {
  if (launcherOff) return;
  launcherOff = true;
  console.warn(`[host] timon-job-run could not hold a launch in a job (${reason}): programs run without it, their leftovers are swept`);
}

/** How much of a launch's stderr is kept to read the launcher's own refusal: its line is first and short. */
const REFUSAL_KEEP = 512;

/**
 * For a long-lived launch through the launcher (a mission's CLI): the launcher
 * refusing to set up its job (code 125 and its own stderr line) is the one
 * answer `execTree` retries without it, but a mission is not retried here. The
 * launch that hit it fails, and the launcher is dropped for the next ones, as
 * `execTree` does, instead of failing every mission of the daemon until it
 * restarts.
 */
export function watchJobRunLaunch(proc: Pick<ChildProcess, 'stderr' | 'once'>): void {
  let seen = '';
  proc.stderr?.on('data', (chunk: Buffer | string) => {
    if (seen.length < REFUSAL_KEEP) seen += chunk.toString().slice(0, REFUSAL_KEEP - seen.length);
  });
  proc.once('exit', (code) => {
    if (jobRunSetupFailed(code, seen)) disableJobRun(seen.trim().slice(JOB_RUN_PREFIX.length).split(/\r?\n/)[0] ?? 'refused');
  });
}

/**
 * The launcher Windows programs run through (`execTree`, a mission's CLI), or null, checked once per process
 * and given at most half of what is left of the caller's deadline. Each way of
 * going without it says so once in the log.
 */
export async function usableJobRun(deadline: number): Promise<string | null> {
  if (launcherOff) return null;
  if (launcherFor === undefined) launcherFor = (findForTest ?? findJobRun)();
  const launcher = launcherFor;
  if (!launcher) {
    if (!warnedMissing) {
      warnedMissing = true;
      console.warn('[host] timon-job-run.exe not found: what a program leaves running is ended by taskkill /T at its limit and by a sweep, not by a job');
    }
    return null;
  }
  launcherAnswer ??= (probeForTest ?? probeJobRun)(launcher, PROBE_MS).then((problem) => {
    if (problem) console.warn(`[host] timon-job-run at ${launcher} does not run (${problem}): programs run without it, their leftovers are swept`);
    return problem;
  });
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<string>((resolve) => { timer = setTimeout(() => resolve('late'), Math.max(1, Math.floor((deadline - Date.now()) / 2))); });
  try {
    return (await Promise.race([launcherAnswer, late])) === null ? launcher : null;
  } finally { clearTimeout(timer); }
}
