import {
  execFile,
  spawn as nodeSpawn,
  spawnSync,
  type ChildProcess,
  type SpawnOptions,
} from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import type { TimonConfig } from '../config/schema.js';
import { TIMON_HOME } from '../paths.js';
import type { Capability, ExecOpts, ExecResult, Host, SpawnOpts } from './types.js';
import { findExecutableBinary, resolvePinnedBinary, usableExecutable, withNpmNativeEnv, type BinarySearchOptions } from './binary-path.js';
import { hostCache } from './host-cache.js';
import { missionWritableRoots } from './mission-writable.js';
import { containersSuppression } from './containers-policy.js';
import { spawnDetachedGeneric } from './detached.js';
import { inspectListenPort } from './listen-port.js';
import { detectDesktopSession, type DesktopSession } from './desktop-session.js';
import { opensAsFolder, revealInFileManager } from './reveal.js';
import { windowsDirectLaunch, windowsShimLaunch } from './windows-shell.js';
import { chooseLaunchNode } from './launch-path.js';
import { jobRunSpawn } from './job-run.js';
import {
  fixedGitConfig, gitmodulesScanArgs, gitScanArgs, gitToplevelArgs, neutralGitCall, neutralGitEnv, parseGitConfigList,
  parseSubmoduleNames, type GitConfigEntry,
} from './git-neutral.js';

/** Where the adapter reads `host.binaries` at each resolution. */
export type BinaryPins = () => Record<string, string | null>;

function searchBin(name: string, configured: string | null | undefined, options: BinarySearchOptions): string {
  if (configured) {
    const pinned = resolvePinnedBinary(name, configured, options);
    if (pinned) return pinned;
    throw new Error(`binary "${name}" not found or not executable: ${configured}`);
  }
  const resolved = findExecutableBinary(name, options);
  if (resolved) return resolved;
  throw new Error(`binary "${name}" not found in PATH`);
}

/**
 * What each name resolved to, kept for one window of `host-cache.ts`: the
 * search checks a dozen candidates, and the daemon resolves `git` for every
 * git call and a CLI for every spawn. The key holds what the search reads
 * besides the disk and the rest of the environment: the name, its pin, PATH
 * and the live write list, so a pin, a PATH or a configuration that changes
 * is searched anew at once. A file found is checked again at each read (one
 * `stat`, and still outside the folders a mission writes): a binary removed or
 * moved is searched for again at once, never handed to a spawn. A binary
 * installed by hand is found once the window has passed, one installed from
 * the app at once (`recheckBinaries` clears the caches). A caller simulating
 * another machine (`options`) reads the disk every time.
 */
const resolvedBins = hostCache<{ file: string } | { error: string }>();

function resolveBin(pins: BinaryPins, name: string, options: BinarySearchOptions): string {
  const configured = pins()[name];
  if (Object.keys(options).length > 0) return searchBin(name, configured, options);
  const key = JSON.stringify([name, configured ?? null, process.env.PATH ?? process.env.Path ?? '', missionWritableRoots()]);
  const known = resolvedBins.get(key);
  if (known && 'error' in known) throw new Error(known.error);
  if (known && usableExecutable(known.file)) return known.file;
  try {
    const file = searchBin(name, configured, options);
    resolvedBins.set(key, { file });
    return file;
  } catch (error) {
    resolvedBins.set(key, { error: (error as Error).message });
    throw error;
  }
}

/**
 * What `spawn` starts for a binary that does not resolve: an absolute path
 * that cannot exist, so node still reports ENOENT through the `error` event.
 * The bare name would be looked up by the OS: on Windows in the child's cwd
 * BEFORE the PATH, and a daemon spawn whose cwd is a mission's worktree would
 * start the `<name>.exe` planted there; on every system through a relative
 * PATH entry. Windows: under the daemon's runtime, a regular file nothing can
 * be created under (libuv answers ENOENT for any path it does not find).
 * Elsewhere: under the root, which only root writes (a path under a file
 * would answer ENOTDIR, which callers read as "unknown" instead of "missing").
 */
export function unresolvedBinaryPath(name: string, platform: NodeJS.Platform, runtime = process.execPath): string {
  // An absolute name is looked up nowhere: node reports what is wrong with it
  // (missing, not executable) as before.
  if (platform === 'win32' ? win32.isAbsolute(name) : posix.isAbsolute(name)) return name;
  const file = platform === 'win32' ? win32.basename(name) : posix.basename(name);
  return platform === 'win32'
    ? win32.join(runtime, 'unresolved-binary', file)
    : posix.join('/', '.timon-unresolved-binary', file);
}

/**
 * How the generic host starts a service: detached so it outlives the daemon,
 * no stdio to hold the daemon's pipes, and no console window. `detached` gives
 * a Windows child a console of its own, shown unless hidden: every service
 * start flashed a window (#230). Ignored elsewhere.
 *
 * Windows is the exception to `detached`: libuv turns it into
 * DETACHED_PROCESS, and Windows then ignores CREATE_NO_WINDOW, so the service
 * runs with NO console at all. A console program it starts itself (the grepai
 * watcher runs git on every change) has none to inherit and opens a visible
 * one each time (#291). Without `detached` the service gets the hidden console
 * CREATE_NO_WINDOW creates, which its children inherit. The price is that the
 * service dies with the daemon (libuv's job object); the supervisors relaunch
 * it at the next boot.
 */
export function serviceSpawnOptions(cwd: string, platform: NodeJS.Platform = process.platform): SpawnOptions {
  return { cwd, ...(platform === 'win32' ? {} : { detached: true }), stdio: 'ignore', windowsHide: true };
}

/**
 * Every launch of the host hides its console unless its caller asks for one.
 * On Windows a console program started without it gets a `conhost.exe` of its
 * own: each git the daemon runs cost one, hundreds a minute under a busy board,
 * each one inspected by the antivirus (#343). With inherited stdio node keeps
 * the console anyway, so a command meant for the user's terminal still reaches it.
 */
export function hiddenWindow<O extends { windowsHide?: boolean | undefined }>(opts: O): O {
  return { ...opts, windowsHide: opts.windowsHide ?? true };
}

function resultOf(r: ReturnType<typeof spawnSync>): ExecResult {
  return {
    code: r.status ?? 1,
    stdout: typeof r.stdout === 'string' ? r.stdout : r.stdout?.toString() ?? '',
    stderr: r.stderr?.toString() || r.error?.message || (r.signal ? `process killed by ${r.signal}` : ''),
  };
}

/** What `systemd-run --user` needs to find the user manager, which a narrowed environment may lack. */
const USER_BUS_KEYS = ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'] as const;
/** What systemd sets for the command it runs in a unit. */
const UNIT_SET_KEYS = ['INVOCATION_ID', 'SYSTEMD_EXEC_PID'] as const;

/**
 * Linux: starts the command inside the transient scope `unit` (`SpawnOpts.scope`). A scope runs the command
 * in place, so the pid, the pipes and the exit code stay the command's. `env` stands between the two so
 * that the command gets the environment its caller chose and nothing else: the bus variables lent to
 * `systemd-run` from the daemon's own environment are taken back, and what systemd sets for a unit is taken
 * off, or given back its caller's value. Only names and those values go on the command line, never a secret.
 */
export function scopedSpawn(unit: string, bin: (name: string) => string): (file: string, args: readonly string[], opts: SpawnOptions) => ChildProcess {
  // Never a throw here (see `spawn`): a name that does not resolve reaches the `error` event as ENOENT.
  const find = (name: string): string => { try { return bin(name); } catch { return name; } };
  return (file, args, opts) => {
    const chosen: NodeJS.ProcessEnv = opts.env ?? process.env;
    const env: NodeJS.ProcessEnv = { ...chosen };
    const lent = USER_BUS_KEYS.filter((key) => chosen[key] === undefined && process.env[key] !== undefined);
    for (const key of lent) env[key] = process.env[key];
    // `env [-u NAME]... -- [NAME=VALUE]... COMMAND`: the assignments come after `--`.
    const unset = [...lent, ...UNIT_SET_KEYS.filter((key) => chosen[key] === undefined)].flatMap((key) => ['-u', key]);
    const given = UNIT_SET_KEYS.filter((key) => chosen[key] !== undefined).map((key) => `${key}=${chosen[key]}`);
    return nodeSpawn(find('systemd-run'), [
      '--user', '--scope', '--quiet', '--collect', `--unit=${unit}`, '--', find('env'), ...unset, '--', ...given, file, ...args,
    ], { ...opts, env });
  };
}

/**
 * `binaryOptions` stands in for the real platform and environment in tests.
 * `pins` defaults to the config the adapter was built with; the daemon passes
 * the LIVE config instead, so a path pinned from Settings reaches the next
 * spawn without a restart (TODO #413).
 */
export function createGenericHost(
  config: TimonConfig,
  binaryOptions: BinarySearchOptions = {},
  pins: BinaryPins = () => config.host.binaries,
): Host {
  const bin = (name: string) => resolveBin(pins, name, binaryOptions);
  // A test simulating another machine (`env`, `platform`) never gets this host's runtime.
  const ownRuntime = binaryOptions.env === undefined && (binaryOptions.platform ?? process.platform) === process.platform;
  const findRuntime = (name: 'node' | 'bun') => {
    // An npm `.cmd` shim runs on the machine's `node`, else the daemon's own once checked,
    // however the search reached it (#1102).
    if (name === 'node' && ownRuntime) {
      return chooseLaunchNode({ platform: process.platform, findNode: () => bin(name), selfExecutable: process.versions.electron ? process.execPath : undefined });
    }
    try { return bin(name); } catch { return null; }
  };
  // An npm shim (`.cmd`) cannot be spawned directly on Windows: EINVAL before
  // any process exists (TIM-0009). What it runs is started in its place, so the
  // CLI dies with the daemon (TODO #603); a shim we cannot read that way goes
  // through `cmd.exe`. Real binaries are passed through untouched.
  const launch = (file: string, args: string[]) => {
    const direct = windowsDirectLaunch(file, args, { findRuntime, platform: binaryOptions.platform });
    if (direct) return { file: direct.file, args: direct.args, extra: {} };
    const shim = windowsShimLaunch(file, args);
    return shim
      ? { file: shim.file, args: shim.args, extra: { windowsVerbatimArguments: true as const } }
      : { file, args, extra: {} };
  };
  const execFileResult = (file: string, args: string[], opts: ExecOpts) => new Promise<ExecResult>((resolve) => {
    execFile(file, args, opts, (error, stdout, stderr) => resolve({
      code: typeof error?.code === 'number' ? error.code : error ? 1 : 0,
      stdout: stdout?.toString() ?? '',
      stderr: stderr?.toString() ?? error?.message ?? '',
      // `killed` is also set when the output overran `maxBuffer`: the command
      // did answer then, too much.
      ...(error?.killed && error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? { timedOut: true } : {}),
    }));
  });

  // Every git the daemon runs goes through `git-neutral.ts`: a mission writes
  // the repositories it runs in, and git executes what their configuration
  // names (GHSA-f58g). The configuration scan fails closed: a call whose
  // scan did not answer does not run.
  type GitCall = { args: string[]; opts: ExecOpts } | { failed: ExecResult };
  const scanOptions = (opts: ExecOpts): ExecOpts => ({
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
    ...(opts.timeout ? { timeout: opts.timeout } : {}),
    env: neutralGitEnv(opts.env ?? process.env),
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  const finishGitCall = (args: string[], opts: ExecOpts, entries: GitConfigEntry[] | null, submodules: string[] = []): GitCall => {
    const call = neutralGitCall(args, entries, opts.env ?? process.env, { submodules, ...(typeof opts.cwd === 'string' ? { cwd: opts.cwd } : {}) });
    if ('refused' in call) return { failed: { code: 1, stdout: '', stderr: call.refused } };
    return { args: call.args, opts: { ...opts, env: call.env } };
  };
  const gitCallSync = (file: string, args: string[], opts: ExecOpts): GitCall => {
    const scan = gitScanArgs(args);
    if (!scan) return finishGitCall(args, opts, null);
    const run = (scanArgs: string[]): ExecResult => {
      const l = launch(file, scanArgs);
      const r = spawnSync(l.file, l.args, { ...scanOptions(opts), ...l.extra, encoding: 'utf8' });
      return { ...resultOf(r), ...((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' ? { timedOut: true } : {}) };
    };
    let scoped = true;
    let r = run(scan.scoped);
    if (r.code !== 0 && !r.timedOut) { scoped = false; r = run(scan.plain); }
    if (r.code !== 0) return { failed: r };
    const toplevel = gitToplevelArgs(args);
    if (!toplevel) return finishGitCall(args, opts, parseGitConfigList(r.stdout, scoped));
    const top = run(toplevel);
    if (top.code !== 0) return { failed: top };
    const names = parseSubmoduleNames(gitmodulesScanArgs(args, top.stdout.trim()).map((a) => run(a).stdout));
    return finishGitCall(args, opts, parseGitConfigList(r.stdout, scoped), names);
  };
  type GitConfigScan = { entries: GitConfigEntry[] } | { failed: ExecResult };
  const queuedScans = new Map<string, Promise<GitConfigScan>>();

  function asyncConfigScan(
    file: string,
    scan: NonNullable<ReturnType<typeof gitScanArgs>>,
    opts: ExecOpts,
    run: (args: string[]) => Promise<ExecResult>,
  ): Promise<GitConfigScan> {
    const read = async (): Promise<GitConfigScan> => {
      let r = await run(scan.scoped);
      if (r.code === 0) return { entries: parseGitConfigList(r.stdout, true) };
      if (r.timedOut) return { failed: r };
      r = await run(scan.plain);
      return r.code === 0 ? { entries: parseGitConfigList(r.stdout, false) } : { failed: r };
    };
    if (opts.env || (opts.cwd && typeof opts.cwd !== 'string')) return read();
    const location = scan.scoped.slice(0, -5);
    const simpleCwd = location.length === 2 && location[0] === '-C' && !opts.cwd;
    const key = JSON.stringify([file, simpleCwd ? location[1] : opts.cwd, simpleCwd ? [] : location, opts.timeout]);
    const queued = queuedScans.get(key);
    if (queued) return queued;
    // Close admission before Git starts reading. A later call needs its own
    // scan: local config, includes and conditional includes can change outside Timon.
    const result = Promise.resolve().then(() => {
      queuedScans.delete(key);
      return read();
    });
    queuedScans.set(key, result);
    return result;
  }

  const gitCallAsync = async (file: string, args: string[], opts: ExecOpts): Promise<GitCall> => {
    const scan = gitScanArgs(args);
    if (!scan) return finishGitCall(args, opts, null);
    const run = (scanArgs: string[]) => {
      const l = launch(file, scanArgs);
      return execFileResult(l.file, l.args, { ...scanOptions(opts), ...l.extra });
    };
    const config = await asyncConfigScan(file, scan, opts, run);
    if ('failed' in config) return config;
    const toplevel = gitToplevelArgs(args);
    if (!toplevel) return finishGitCall(args, opts, config.entries);
    const top = await run(toplevel);
    if (top.code !== 0) return { failed: top };
    const outputs = await Promise.all(gitmodulesScanArgs(args, top.stdout.trim()).map(async (a) => (await run(a)).stdout));
    return finishGitCall(args, opts, config.entries, parseSubmoduleNames(outputs));
  };

  // The native build behind an npm launcher (C1 `npmNative`) gets what the launcher would have given it.
  const nativeOpts = <O extends { env?: NodeJS.ProcessEnv | undefined }>(file: string, opts: O): O => {
    const env = withNpmNativeEnv(opts.env, file, binaryOptions);
    return env === opts.env ? opts : { ...opts, env };
  };
  const exec = (name: string, args: string[], opts: ExecOpts = {}) => {
    const file = bin(name);
    const call = name === 'git' ? gitCallSync(file, args, opts) : { args, opts: nativeOpts(file, opts) };
    if ('failed' in call) return call.failed;
    const l = launch(file, call.args);
    return resultOf(spawnSync(l.file, l.args, { ...hiddenWindow(call.opts), ...l.extra, encoding: 'utf8' }));
  };
  const execAsync = async (name: string, args: string[], opts: ExecOpts = {}): Promise<ExecResult> => {
    const file = bin(name);
    const call = name === 'git' ? await gitCallAsync(file, args, opts) : { args, opts: nativeOpts(file, opts) };
    if ('failed' in call) return call.failed;
    const l = launch(file, call.args);
    return execFileResult(l.file, l.args, { ...hiddenWindow(call.opts), ...l.extra });
  };
  // A spawn must NEVER fail with a synchronous exception: the callers
  // (agent.ts first of all) rely on the child's `error` event to
  // finalise cleanly. Unresolved binary → a path that cannot exist is passed
  // and node reports the ENOENT through that channel.
  const spawn = (name: string, args: string[], spawnOpts: SpawnOpts = {}): ChildProcess => {
    const { scope, jobRun, jobJoin, ...rest } = spawnOpts;
    const opts = hiddenWindow(rest);
    const start = scope && process.platform === 'linux' ? scopedSpawn(scope, bin)
      : jobRun && process.platform === 'win32' ? jobRunSpawn(jobRun, nodeSpawn, jobJoin)
        : nodeSpawn;
    let resolved: string | null = null;
    try { resolved = bin(name); } catch { /* ENOENT through the `error` event */ }
    if (resolved === null) {
      return nodeSpawn(unresolvedBinaryPath(name, binaryOptions.platform ?? process.platform), args, opts.env ? { ...opts, env: opts.env } : opts);
    }
    // `opts.env` set = COMPLETE environment, passed verbatim. Merging it
    // with `process.env` would void the allowlist of `missionEnv`
    // (SECRETS-VAULT.md §6.1): the daemon's secrets would come back this way,
    // and the absence tests would pass for the wrong reasons. Without
    // `opts.env`, inheritance stays node's default.
    if (name === 'git') {
      const { stdio: _stdio, detached: _detached, ...scanOpts } = opts;
      const call = gitCallSync(resolved, args, scanOpts as ExecOpts);
      if ('failed' in call) {
        // Still a process, never a throw: one that fails without running
        // anything configurable, its reason in the daemon's log.
        console.error(`[git] refused: ${call.failed.stderr.trim()}`);
        const refusal = ['--no-pager', ...fixedGitConfig().flatMap((pair) => ['-c', pair]), 'rev-parse', '--verify', 'refs/timon/git-refused'];
        const l = launch(resolved, refusal);
        return start(l.file, l.args, { ...opts, env: neutralGitEnv(opts.env ?? process.env), ...l.extra });
      }
      const l = launch(resolved, call.args);
      return start(l.file, l.args, { ...opts, env: call.opts.env, ...l.extra });
    }
    const l = launch(resolved, args);
    const native = nativeOpts(resolved, opts);
    return start(l.file, l.args, { ...(native.env ? { ...native, env: native.env } : native), ...l.extra });
  };

  const unitsDir = join(TIMON_HOME, 'tmp', 'units');
  const pidFile = (unit: string) => join(unitsDir, `${unit}.pid`);
  const readPid = (unit: string): number | null => {
    try {
      const pid = Number(readFileSync(pidFile(unit), 'utf8').trim());
      return Number.isInteger(pid) && pid > 0 ? pid : null;
    } catch { return null; }
  };
  const alive = (pid: number): boolean => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  };

  const docker = (() => {
    if (config.host.docker === 'disabled') return undefined;
    // Before any probe: a witness daemon does not even ask Docker (#1169).
    // Silent: the CLI builds this host too, and its stdout may be JSON.
    if (containersSuppression({ env: process.env, home: TIMON_HOME })) return undefined;
    try {
      bin('docker');
      if (exec('docker', ['info'], { timeout: 5_000 }).code !== 0) return undefined;
      return { cli: (args: string[], timeoutMs = 120_000) => exec('docker', args, { timeout: timeoutMs }) };
    } catch { return undefined; }
  })();

  // `gui` is always carried on Windows and macOS (unless `host.gui: 'disabled'`):
  // the file-manager route must stay mounted. Whether this daemon can actually
  // put a window on a desktop is a separate, per-request answer — the service
  // runs in session 0 (S4U) or the `system` launchd domain, where nothing it
  // launches is visible. Only the file manager is wired — no `openTerminal`.
  const nativePlatform = binaryOptions.platform ?? process.platform;
  const nativeGui = (nativePlatform === 'win32' || nativePlatform === 'darwin')
    && config.host.gui !== 'disabled';
  let session: Promise<DesktopSession> | undefined;
  const gui: Host['gui'] = nativeGui ? {
    reveal: (path) => revealInFileManager(
      nativePlatform as 'win32' | 'darwin',
      path,
      opensAsFolder(nativePlatform as 'win32' | 'darwin', path),
    ),
    // A process never changes session: one probe per daemon lifetime.
    desktopSession: () => (session ??= detectDesktopSession(nativePlatform)),
  } : undefined;

  const capabilities = (): Capability[] => {
    const out: Capability[] = [];
    if (docker) out.push('containers');
    if (gui) out.push('gui');
    for (const capability of ['git', 'grepai', 'uvx'] as const) {
      try { bin(capability); out.push(capability); } catch { /* capability missing */ }
    }
    return out;
  };

  return {
    platform: process.platform as Host['platform'],
    inspectPort: (address, port) => inspectListenPort({ platform: process.platform as Host['platform'], execAsync }, address, port),
    capabilities,
    bin,
    exec,
    execAsync,
    spawn,
    confine: (cmd, args) => ({ cmd, args }),
    services: {
      start(unit, cmd, args, cwd) {
        // Refused before any process: a missing binary is a plain answer
        // to the caller, which logs it and counts the attempt (#230).
        bin(cmd);
        mkdirSync(unitsDir, { recursive: true });
        const child = spawn(cmd, args, serviceSpawnOptions(cwd));
        // Without a listener, a spawn failure (ENOENT, EACCES) node reports
        // through `error` is an uncaught exception that ends the daemon. The
        // caller already hears of it through the throw below.
        child.on('error', (err) => console.warn(`[services] unit "${unit}" failed to start: ${err.message}`));
        if (!child.pid) throw new Error(`cannot start unit "${unit}"`);
        writeFileSync(pidFile(unit), String(child.pid));
        child.unref();
      },
      stop(unit) {
        const pid = readPid(unit);
        if (pid !== null && alive(pid)) process.kill(pid, 'SIGTERM');
        rmSync(pidFile(unit), { force: true });
      },
      status(unit) {
        const pid = readPid(unit);
        return pid !== null && alive(pid) ? 'running' : 'stopped';
      },
      pid(unit) {
        const pid = readPid(unit);
        return pid !== null && alive(pid) ? pid : null;
      },
      self: () => ({ status: 'running' }),
      selfRestart: () => {},
    },
    containers: docker,
    gui,
    spawnDetached: (spec) => spawnDetachedGeneric(spec),
  };
}
