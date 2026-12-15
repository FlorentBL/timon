/**
 * `timon update apply`: moves an installed packaged service onto the package
 * this CLI belongs to, from a terminal, without opening the app.
 *
 * On macOS and Linux the service runs from a copy under
 * `desktop-runtime/releases/`, so installing a new .deb or .pkg leaves the
 * previous daemon running; until now only the desktop moved it, at launch
 * (`desktop/src/upgrade.ts`). A tester who updates a headless machine saw
 * `timon update status` report the old version and nothing else.
 *
 * Nothing is reimplemented here: the CLI runs the desktop's own upgrade
 * runner (`packaged-upgrade-runner.ts` → `upgradeDesktopService`) with the
 * environment the desktop gives it — stage, rewrite, restart, health probe,
 * roll back on failure. What is specific to a terminal is how the runner is
 * launched: it restarts the service, and must survive it even when the CLI
 * itself is a child of that service (a mission, the app's terminal).
 * No database import: the CLI loads this before any approval.
 */
import { execFile, spawn } from 'node:child_process';
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isBundledNode } from './bundled-node.js';
import { compareVersions } from '../data-version.js';
import { instanceId, packagedReleaseId, runtimeDir } from './packaged-service.js';

export const APPLY_COMMAND = 'timon update apply';

/** Platforms whose service runs from a staged copy, as `stagesPackagedRuntime` says. */
const STAGED = new Set<NodeJS.Platform>(['linux', 'darwin']);

export type ServiceLag = { version: string; serviceOutdated: true; command: string };

/**
 * The installed package is newer than the daemon that answers. Only a
 * packaged CLI knows a package version; Windows has no copy left behind (the
 * installer stops the daemon before replacing its files).
 */
export function serviceLag(input: {
  platform: NodeJS.Platform;
  packaged: boolean;
  cliVersion: string;
  daemonVersion: unknown;
}): ServiceLag | null {
  if (!input.packaged || !STAGED.has(input.platform) || typeof input.daemonVersion !== 'string') return null;
  if ((compareVersions(input.cliVersion, input.daemonVersion) ?? 0) <= 0) return null;
  return { version: input.cliVersion, serviceOutdated: true, command: APPLY_COMMAND };
}

export function serviceLagMessage(lag: ServiceLag, daemonVersion: string): string {
  return `Timon ${lag.version} is installed, but the background service still runs ${daemonVersion}. `
    + `Run \`${lag.command}\` to move the service to ${lag.version}, then \`timon update approve ${lag.version}\` if it asks for approval.`;
}

export type ApplyFacts = {
  platform: NodeJS.Platform;
  packaged: boolean;
  cliVersion: string;
  /** What `/api/update/status` reports; `null` when no daemon answers. */
  daemonVersion: string | null;
  activeRelease: string | null;
  /** A supervisor definition exists for this data directory. */
  serviceInstalled: boolean;
  /** `timon service install` reinstalls an older package on purpose. */
  allowOlder?: boolean;
};

export type ApplyDecision = { run: true } | { run: false; code: number; message: string };

export function applyDecision(f: ApplyFacts): ApplyDecision {
  if (f.platform === 'win32') {
    return { run: false, code: 0, message: 'On Windows the service runs from the installation folder: the installer already moved it. '
      + 'Start it with `timon service start` or by opening Timon.' };
  }
  if (!STAGED.has(f.platform)) return { run: false, code: 1, message: `There is no packaged service to update on ${f.platform}.` };
  if (!f.packaged) {
    return { run: false, code: 1, message: 'Run this with the `timon` command of the installed Timon package: '
      + 'a CLI run from the sources has no release to move the service to.' };
  }
  if (!f.serviceInstalled) {
    return { run: false, code: 1, message: 'No background service is installed for this data directory: '
      + 'install it with `timon service install`, or open Timon.' };
  }
  if (f.daemonVersion !== null && !f.allowOlder && (compareVersions(f.daemonVersion, f.cliVersion) ?? 0) > 0) {
    return { run: false, code: 1, message: `The service runs Timon ${f.daemonVersion}, newer than this package (${f.cliVersion}). `
      + 'Reinstall the newer package, or open this Timon to move the service back to it.' };
  }
  if (f.daemonVersion === f.cliVersion && f.activeRelease === packagedReleaseId(f.cliVersion)) {
    return { run: false, code: 0, message: `The service already runs Timon ${f.cliVersion}.` };
  }
  return { run: true };
}

export type RunnerInput = {
  platform: NodeJS.Platform;
  home: string;
  cliVersion: string;
  /** The package's runtime the CLI runs on: the Node it ships, or Electron as Node. */
  execPath: string;
  /** The orchestrator of this package (`config.daemon.installDir`). */
  installDir: string;
  daemonPort: number;
  appEnabled: boolean;
  appPort: number;
  path: string | undefined;
  now: number;
  /** The CLI's environment; `process.env` by default. */
  env?: NodeJS.ProcessEnv;
  /** The CLI's user; `process.getuid()` by default. */
  uid?: number | null;
};

export type RunnerLaunch = {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  logFile: string;
  detached: boolean;
  /** Linux: the transient unit the runner runs in, followed until it ends. */
  unit?: string;
};

/** Where the runner writes what it did: a pipe back to the CLI would break when a restart kills it. */
export function applyLogFile(home: string): string {
  return join(runtimeDir(home), 'update-apply.log');
}

/** Same variables as `upgradePackagedService` (desktop) and `handbackCommand`. */
export function runnerEnvironment(input: RunnerInput): Record<string, string> {
  return {
    // Only Electron needs it; the Node the package ships would pass it on.
    ...(isBundledNode(input.execPath, input.platform) ? {} : { ELECTRON_RUN_AS_NODE: '1' }),
    TIMON_HOME: input.home,
    TIMON_DESKTOP_EMBEDDED: '1',
    TIMON_DESKTOP_SERVICE: '0',
    TIMON_DESKTOP_UPGRADE: '1',
    TIMON_DESKTOP_VERSION: input.cliVersion,
    TIMON_INSTALL_DIR: input.installDir,
    TIMON_APP_ENABLED: input.appEnabled ? '1' : '0',
    TIMON_APP_PORT: String(input.appPort),
    PORT: String(input.daemonPort),
    ...(input.path ? { PATH: input.path } : {}),
  };
}

/**
 * What `systemd-run --user` and `systemctl --user` need to find the user
 * manager. An SSH session without a full PAM login, or a shell reached through
 * `su`, may lack `XDG_RUNTIME_DIR`: both then fail although the manager runs.
 */
export function userManagerEnvironment(env: NodeJS.ProcessEnv, uid: number | null): NodeJS.ProcessEnv {
  if (env.XDG_RUNTIME_DIR || uid === null) return env;
  return { ...env, XDG_RUNTIME_DIR: `/run/user/${uid}` }; // portability: Linux only, the user manager's runtime directory
}

/**
 * Linux: `KillMode=control-group` empties the service's cgroup on restart,
 * and a CLI started by a mission lives there: the runner gets a transient
 * unit of its own, as the handback does. No `--wait`: with it `systemd-run`
 * insists on the D-Bus user bus, which a machine may not have yet (Debian
 * installs `dbus-user-session` with the package, after the user manager
 * started, so `$XDG_RUNTIME_DIR/bus` only appears at the next login), while
 * without it `systemd-run` reaches the manager through its private socket,
 * as `systemctl --user` does for `timon service install`. The CLI follows the
 * unit with `systemctl --user show` instead (`waitForUnit`). macOS: launchd
 * kills the job's process group; a new session is out of its reach
 * (`detached.ts`).
 */
export function runnerLaunch(input: RunnerInput): RunnerLaunch {
  const runner = join(input.installDir, 'dist', 'host', 'packaged-upgrade-runner.js');
  const env = runnerEnvironment(input);
  const logFile = applyLogFile(input.home);
  const own = input.env ?? process.env;
  if (input.platform === 'linux') {
    const unit = `timon-update-${instanceId(input.home)}-${input.now}`;
    const uid = input.uid !== undefined ? input.uid : (typeof process.getuid === 'function' ? process.getuid() : null);
    return {
      command: 'systemd-run',
      args: [
        // No `--collect`: a failed unit stays loaded until its exit status is read, then is reset.
        '--user', '--quiet',
        `--unit=${unit}`,
        `--property=StandardOutput=append:${logFile}`,
        `--property=StandardError=append:${logFile}`,
        ...Object.entries(env).map(([key, value]) => `--setenv=${key}=${value}`),
        input.execPath,
        runner,
      ],
      env: userManagerEnvironment(own, uid),
      logFile,
      detached: false,
      unit: `${unit}.service`,
    };
  }
  return { command: input.execPath, args: [runner], env: { ...own, ...env }, logFile, detached: true };
}

/** What `systemctl --user show` says of the runner's unit. */
export type UnitState = { load: string; active: string; result: string; status: number };

export const UNIT_PROPERTIES = ['LoadState', 'ActiveState', 'Result', 'ExecMainStatus'] as const;

export function parseUnitState(text: string): UnitState {
  const values = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf('=');
    if (at > 0) values.set(line.slice(0, at), line.slice(at + 1).trim());
  }
  const status = Number.parseInt(values.get('ExecMainStatus') ?? '', 10);
  return {
    load: values.get('LoadState') ?? '',
    active: values.get('ActiveState') ?? '',
    result: values.get('Result') ?? '',
    status: Number.isFinite(status) ? status : 0,
  };
}

/**
 * `null` while the runner works. A unit that ended well is unloaded at once
 * (`not-found`); one that failed stays `failed` with its exit status.
 */
export function unitExitCode(state: UnitState): number | null {
  if (['active', 'activating', 'deactivating', 'reloading', 'refreshing'].includes(state.active)) return null;
  if (state.load === 'not-found') return 0;
  if (state.active === 'failed' || state.result !== 'success') return state.status || 1;
  return 0;
}

export type UnitWatch = {
  /** `systemctl --user <args>`. */
  systemctl: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  sleep: (ms: number) => Promise<void>;
  /** Between two looks at the unit. */
  everyMs?: number;
  /** Failed looks in a row before giving up on following the unit. */
  maxMisses?: number;
};

const UNIT_POLL_MS = 1000;
const UNIT_MAX_MISSES = 30;

/** Waits for the runner's unit to end, however long it takes: stopping it mid-way would skip the rollback. */
export async function waitForUnit(unit: string, watch: UnitWatch): Promise<{ code: number; error: string }> {
  const every = watch.everyMs ?? UNIT_POLL_MS;
  const maxMisses = watch.maxMisses ?? UNIT_MAX_MISSES;
  let misses = 0;
  let lastError = '';
  for (;;) {
    const shown = await watch.systemctl(['show', unit, ...UNIT_PROPERTIES.map((name) => `--property=${name}`)]);
    if (shown.code === 0) {
      misses = 0;
      const code = unitExitCode(parseUnitState(shown.stdout));
      if (code !== null) {
        // A failed unit stays listed until reset: leave nothing behind.
        if (code !== 0) await watch.systemctl(['reset-failed', unit]);
        return { code, error: '' };
      }
    } else {
      misses += 1;
      lastError = (shown.stderr || shown.stdout).trim() || `systemctl exited with code ${shown.code}`;
      if (misses >= maxMisses) {
        return { code: 1, error: `The update runner (${unit}) could not be followed: ${lastError}. It may still be running: see \`systemctl --user status ${unit}\`.\n` };
      }
    }
    await watch.sleep(every);
  }
}

function systemctlUser(env: NodeJS.ProcessEnv): UnitWatch['systemctl'] {
  return (args) => new Promise((resolve) => {
    execFile('systemctl', ['--user', ...args], { env, encoding: 'utf8', timeout: 30_000 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (error && code !== 0 && !stdout ? error.message : '') });
    });
  });
}

const defaultWatch = (env: NodeJS.ProcessEnv): UnitWatch => ({
  systemctl: systemctlUser(env),
  sleep: (ms) => new Promise((done) => { setTimeout(done, ms); }),
});

export type RunnerOutcome = { code: number; output: string };

/**
 * Waits for the runner, however long the new daemon takes to boot: killing it
 * mid-way would skip the rollback. Whatever stops it before or around the
 * runner (the launcher's refusal, a unit that cannot be followed) is written
 * to the log file too, which is the detail the CLI points to.
 */
export async function runUpgradeRunner(launch: RunnerLaunch, watch: UnitWatch = defaultWatch(launch.env)): Promise<RunnerOutcome> {
  mkdirSync(dirname(launch.logFile), { recursive: true });
  writeFileSync(launch.logFile, '', { mode: 0o600 });
  const read = () => { try { return readFileSync(launch.logFile, 'utf8'); } catch { return ''; } };
  const note = (text: string) => {
    if (!text) return;
    try { appendFileSync(launch.logFile, text.endsWith('\n') ? text : `${text}\n`); } catch { /* the outcome still carries it */ }
  };
  const started = await startRunner(launch);
  note(started.error);
  if (started.code === 0 && launch.unit) {
    const ended = await waitForUnit(launch.unit, watch);
    note(ended.error);
    return { code: ended.code, output: read() };
  }
  const output = read();
  // The file could not take the note: the reader still gets it.
  return { code: started.code, output: output.includes(started.error) ? output : `${output}${started.error}` };
}

/** Linux: `systemd-run`, which returns once the unit started. macOS: the runner itself. */
function startRunner(launch: RunnerLaunch): Promise<{ code: number; error: string }> {
  return new Promise((resolve) => {
    let fd: number | null = null;
    // What `systemd-run` itself says when it refuses (an old systemd, no user manager).
    let launcherError = '';
    const finish = (code: number, extra = '') => {
      if (fd !== null) closeSync(fd);
      fd = null;
      resolve({ code, error: `${launcherError}${extra}` });
    };
    try {
      fd = launch.detached ? openSync(launch.logFile, 'a') : null;
      const child = spawn(launch.command, launch.args, {
        env: launch.env,
        detached: launch.detached,
        stdio: fd === null ? ['ignore', 'ignore', 'pipe'] : ['ignore', fd, fd],
      });
      child.stderr?.on('data', (chunk: Buffer) => { launcherError += chunk.toString(); });
      child.once('error', (error) => finish(127, `${error.message}\n`));
      child.once('close', (code, signal) => finish(code ?? (signal ? 1 : 0)));
    } catch (error) {
      finish(127, `${(error as Error).message}\n`);
    }
  });
}

/** `[desktop-runtime]` warnings and Node's stack noise stay in the log file; the reader gets the verdict. */
function meaningfulLines(output: string): string[] {
  return output.split(/\r?\n/).map((line) => line.trimEnd()).filter((line) => line && !/^\s+at\s/.test(line));
}

export type ApplyResult = { code: number; lines: string[] };

export async function applyServiceUpdate(
  facts: ApplyFacts,
  input: RunnerInput,
  run: (launch: RunnerLaunch) => Promise<RunnerOutcome> = runUpgradeRunner,
): Promise<ApplyResult> {
  const decision = applyDecision(facts);
  if (!decision.run) return { code: decision.code, lines: [decision.message] };
  const launch = runnerLaunch(input);
  const outcome = await run(launch);
  const lines = meaningfulLines(outcome.output);
  if (outcome.code !== 0) {
    return { code: 1, lines: [
      ...lines,
      `The service could not be moved to Timon ${input.cliVersion}; your data in ${input.home} were not modified.`,
      `Details: ${launch.logFile}`,
    ] };
  }
  return { code: 0, lines: [
    ...lines,
    `The service now runs Timon ${input.cliVersion}.`,
    `Next: \`timon update status\`; if it shows "pending", approve with \`timon update approve ${input.cliVersion}\`.`,
  ] };
}
