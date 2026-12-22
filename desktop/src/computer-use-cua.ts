/**
 * Connection to Cua Driver (github.com/trycua/cua, MIT), the engine that drives other apps' windows.
 *
 * Timon's own guard rails (allowed apps, emergency stop, journal, confirmations) stay in front of it:
 * this module only finds the driver, keeps its daemon running and relays tool calls. It never runs
 * `cua-driver connect` and never hands Cua's MCP server to an agent.
 *
 * Wire format (macOS and Linux Unix socket, Windows named pipe): one JSON line per request,
 * `{"method":"call","name":<tool>,"args":{…}}`, answered by one JSON line, `{"ok":true,"result":{content,
 * structuredContent,isError?}}` or `{"ok":false,"error":…}`. One connection serves one request.
 *
 * Sessions: a Cua session is a free label. Reading a window (`get_window_state`) and acting on it
 * (`click`, …) must carry the SAME label, otherwise its `element_token`s are refused. A session is
 * therefore bound to a mission, and `end()` runs Cua's cleanup (cursor overlay, recording) once.
 *
 * Nothing here imports Electron: every effect (probing files, spawning, the socket) is injectable.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** The oldest driver this module was written against (tool names and the session contract). */
export const MIN_CUA_VERSION = '0.73.7';

export type CuaErrorCode =
  /** No cua-driver binary on this machine. */
  | 'absent'
  /** The daemon could not be started, or its socket closed or vanished mid-call. */
  | 'daemon_lost'
  /** The daemon did not answer within the delay. */
  | 'timeout'
  /** The driver refused the call (a refusal code, possibly a `degraded_reason`). */
  | 'refused'
  /** The installed driver is older than {@link MIN_CUA_VERSION}, or its version is unreadable. */
  | 'version'
  /** The daemon answered something that is not the protocol above. */
  | 'protocol';

export class CuaError extends Error {
  constructor(
    readonly code: CuaErrorCode,
    message: string,
    readonly detail: {
      tool?: string;
      /** The driver's own refusal code, e.g. `window_target_not_found`, `session_ended`. */
      refusal?: string;
      /** Why the driver ran in a reduced mode, when it said so. */
      degradedReason?: string;
      hint?: string;
      /** `absent`: every path the binary was looked for at, so a person can see why theirs was missed. */
      searched?: string[];
    } = {},
  ) {
    super(message);
    this.name = 'CuaError';
  }
}

// ── Locating the driver ─────────────────────────────────────────────────────

export interface CuaEnvironment {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  exists: (path: string) => boolean;
}

export function realCuaEnvironment(): CuaEnvironment {
  return { platform: process.platform, home: homedir(), env: process.env, exists: existsSync };
}

/**
 * Where the official installers put the binary (install.sh and install.ps1, read on 10/12/2026), most
 * specific first. macOS keeps the app in /Applications and links ~/.local/bin/cua-driver into it; Linux
 * links ~/.local/bin/cua-driver to its versioned package; Windows uses a junction under
 * %LOCALAPPDATA%\Programs\Cua\cua-driver\bin (the pre-0.2.14 `trycua\cua-driver-rs` layout is kept as a
 * legacy candidate). `TIMON_CUA_DRIVER` is an explicit override (a development build, a non-standard install).
 * A Windows install made with `CUA_DRIVER_RS_INSTALL_DIR` puts the program straight in that folder (it replaces
 * `...\Cua\cua-driver\bin`); a `bin\` below it is read too for a hand-copied one. The installer is per-user
 * and has no machine-wide folder. Behind the junction, the package sits in `%USERPROFILE%\.cua-driver\packages\current`
 * (`CUA_DRIVER_RS_HOME` moves that root; `.cua-driver-rs` is its pre-0.2.14 name).
 */
export function cuaBinaryCandidates(e: Pick<CuaEnvironment, 'platform' | 'home' | 'env'>): string[] {
  const out: string[] = [];
  if (e.env.TIMON_CUA_DRIVER) out.push(e.env.TIMON_CUA_DRIVER);
  if (e.platform === 'darwin') {
    out.push('/Applications/CuaDriver.app/Contents/MacOS/cua-driver', join(e.home, 'Applications', 'CuaDriver.app', 'Contents', 'MacOS', 'cua-driver'), join(e.home, '.local', 'bin', 'cua-driver'));
  } else if (e.platform === 'win32') {
    const local = e.env.LOCALAPPDATA ?? join(e.home, 'AppData', 'Local');
    const custom = e.env.CUA_DRIVER_RS_INSTALL_DIR?.trim();
    if (custom) out.push(join(custom, 'cua-driver.exe'), join(custom, 'bin', 'cua-driver.exe'));
    out.push(join(local, 'Programs', 'Cua', 'cua-driver', 'bin', 'cua-driver.exe'), join(local, 'Programs', 'trycua', 'cua-driver-rs', 'bin', 'cua-driver.exe'));
    // The package the junction above points at: the same program, still there when the junction was removed or never made.
    const packages = e.env.CUA_DRIVER_RS_HOME?.trim() || join(e.env.USERPROFILE?.trim() || e.home, '.cua-driver');
    out.push(join(packages, 'packages', 'current', 'cua-driver.exe'), join(e.env.USERPROFILE?.trim() || e.home, '.cua-driver-rs', 'packages', 'current', 'cua-driver.exe'));
  } else {
    out.push(join(e.home, '.local', 'bin', 'cua-driver'), '/usr/local/bin/cua-driver', '/usr/bin/cua-driver');
  }
  return out;
}

/** The first candidate that exists, or null (the caller reports `absent` with an install hint). */
export function findCuaDriver(e: CuaEnvironment = realCuaEnvironment()): string | null {
  return cuaBinaryCandidates(e).find((p) => e.exists(p)) ?? null;
}

/** Timon's own state folder, where per-user runtime files live when the system offers no runtime directory. */
function timonHome(e: Pick<CuaEnvironment, 'home' | 'env'>): string {
  return e.env.TIMON_HOME && e.env.TIMON_HOME.length > 0 ? e.env.TIMON_HOME : join(e.home, '.timon');
}

/**
 * The daemon endpoint. On macOS Cua's own default is reused (its app owns the permissions, so the
 * daemon a person already runs is the one to talk to). Elsewhere Timon starts its own daemon on a path
 * it chooses: Cua documents no default there. On Linux that is the user's runtime directory when the
 * session has one (already private to the user), else a folder under the Timon home, never the shared
 * /tmp. On Windows the pipe name carries the user name, as pipes are machine-wide.
 */
export function cuaSocketPath(e: Pick<CuaEnvironment, 'platform' | 'home' | 'env'>): { path: string; explicit: boolean; privateDir?: string } {
  if (e.platform === 'darwin') return { path: join(e.home, 'Library', 'Caches', 'cua-driver', 'cua-driver.sock'), explicit: false };
  if (e.platform === 'win32') {
    const user = (e.env.USERNAME ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);
    return { path: `\\\\.\\pipe\\timon-cua-driver${user ? `-${user}` : ''}`, explicit: true };
  }
  const dir = e.env.XDG_RUNTIME_DIR ? e.env.XDG_RUNTIME_DIR : join(timonHome(e), 'cua');
  return { path: join(dir, 'timon-cua-driver.sock'), explicit: true, privateDir: e.env.XDG_RUNTIME_DIR ? undefined : dir };
}

/** `/Applications/CuaDriver.app/Contents/MacOS/cua-driver` → `/Applications/CuaDriver.app`; null outside an app bundle. */
export function cuaAppBundle(binary: string): string | null {
  const m = /^(.*?\.app)\/Contents\/MacOS\//.exec(binary);
  return m ? (m[1] ?? null) : null;
}

// ── Versions ────────────────────────────────────────────────────────────────

/** `cua-driver 0.73.7` → [0, 73, 7]; null when no version can be read. */
export function parseCuaVersion(output: string): number[] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(output);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function cuaVersionAtLeast(version: number[], minimum: string): boolean {
  const want = parseCuaVersion(minimum) ?? [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const have = version[i] ?? 0;
    if (have !== want[i]) return have > (want[i] ?? 0);
  }
  return true;
}

// ── Effects, injectable ─────────────────────────────────────────────────────

export interface CuaRunResult { code: number | null; stdout: string }

export interface CuaDeps {
  environment: CuaEnvironment;
  /** Runs the CLI to completion (version, telemetry, permissions). `env` is added to the process environment. */
  run: (binary: string, args: string[], timeoutMs: number, env?: NodeJS.ProcessEnv) => Promise<CuaRunResult>;
  /** Starts the daemon as a detached child of this process; it must outlive this call. The last resort on macOS. */
  startDaemon: (binary: string, args: string[]) => void;
  /**
   * macOS: opens the app bundle through LaunchServices (`open -g -a <app> --args …`), so macOS makes Cua
   * Driver its own responsible process and files its permissions under Cua Driver, not under Timon.
   * Resolves true when `open` accepted the request (the daemon may still be coming up).
   */
  launchApp: (appPath: string, args: string[]) => Promise<boolean>;
  /** Creates a folder readable by its owner only (0700), with its parents. Idempotent. */
  ensurePrivateDir: (dir: string) => void;
  /** One request/response line over the daemon endpoint. */
  request: (endpoint: string, line: string, timeoutMs: number) => Promise<string>;
  sleep: (ms: number) => Promise<void>;
}

export function realCuaDeps(): CuaDeps {
  return {
    environment: realCuaEnvironment(),
    run: (binary, args, timeoutMs, env) => new Promise((resolve) => {
      execFile(binary, args, { timeout: timeoutMs, windowsHide: true, env: env ? { ...process.env, ...env } : process.env }, (err, stdout) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0;
        resolve({ code, stdout: String(stdout ?? '') });
      });
    }),
    startDaemon: (binary, args) => {
      const child: ChildProcess = spawn(binary, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => { /* a missing binary surfaces as an unreachable socket */ });
      child.unref();
    },
    launchApp: (appPath, args) => new Promise((resolve) => {
      execFile('open', ['-g', '-a', appPath, '--args', ...args], { timeout: 10_000 }, (err) => resolve(!err)); // portability: LaunchServices is how macOS attributes permissions
    }),
    ensurePrivateDir: (dir) => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      // `mode` is ignored for a directory that already exists, and masked by the umask: tighten it.
      if (process.platform !== 'win32') chmodSync(dir, 0o700);
    },
    request: socketRequest,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

/** Writes one line and resolves with the first line read back. Rejects with a `CuaError`. */
function socketRequest(endpoint: string, line: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let buffer = '';
    const socket: Socket = connect(endpoint);
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new CuaError('timeout', `Cua Driver did not answer within ${timeoutMs} ms.`))), timeoutMs);
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(line + '\n'));
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const end = buffer.indexOf('\n');
      if (end >= 0) finish(() => resolve(buffer.slice(0, end)));
    });
    socket.on('error', (err) => finish(() => reject(new CuaError('daemon_lost', `Cua Driver is not reachable: ${err.message}`))));
    socket.on('close', () => finish(() => (buffer.trim() ? resolve(buffer.trim()) : reject(new CuaError('daemon_lost', 'Cua Driver closed the connection without answering.')))));
  });
}

// ── The client ──────────────────────────────────────────────────────────────

export interface CuaToolResult {
  /** The tool's structured payload, or null when it only returned text. */
  data: Record<string, unknown> | null;
  text: string;
  /** Image content blocks, base64 as sent by the driver. */
  images: Array<{ data: string; mimeType: string }>;
}

export interface CuaClientOptions {
  /** Delay for one call. Cua actions take ~0.5 s; a screenshot of a large window more. */
  callTimeoutMs?: number;
  /** How long to wait for a freshly started daemon to open its endpoint. */
  startTimeoutMs?: number;
  minVersion?: string;
}

const DEFAULT_CALL_TIMEOUT_MS = 20_000;
const DEFAULT_START_TIMEOUT_MS = 15_000;

export class CuaClient {
  private readonly deps: CuaDeps;
  private readonly callTimeoutMs: number;
  private readonly startTimeoutMs: number;
  private readonly minVersion: string;
  private binary: string | null = null;
  private prepared: Promise<string> | null = null;

  constructor(deps: CuaDeps = realCuaDeps(), options: CuaClientOptions = {}) {
    this.deps = deps;
    this.callTimeoutMs = options.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
    this.startTimeoutMs = options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
    this.minVersion = options.minVersion ?? MIN_CUA_VERSION;
  }

  private get endpoint(): { path: string; explicit: boolean; privateDir?: string } { return cuaSocketPath(this.deps.environment); }

  /**
   * Finds the binary, checks its version, forces telemetry off and makes sure a daemon answers.
   * Memoised: concurrent missions share one preparation. A failure is not cached, so installing the
   * driver while Timon runs is picked up by the next call.
   */
  ready(): Promise<string> {
    if (!this.prepared) {
      this.prepared = this.prepare().catch((err) => { this.prepared = null; throw err; });
    }
    return this.prepared;
  }

  private async prepare(): Promise<string> {
    const binary = findCuaDriver(this.deps.environment);
    if (!binary) {
      throw new CuaError('absent', 'Cua Driver is not installed (no cua-driver binary found).', {
        hint: 'Install it with "Install Cua Driver" on the Computer use setup card of the Timon desktop app, or set TIMON_CUA_DRIVER to the binary.',
        searched: cuaBinaryCandidates(this.deps.environment),
      });
    }
    const version = await this.deps.run(binary, ['--version'], 10_000);
    const parsed = parseCuaVersion(version.stdout);
    if (!parsed || !cuaVersionAtLeast(parsed, this.minVersion)) {
      throw new CuaError('version', `Cua Driver ${parsed ? parsed.join('.') : '(unreadable version)'} is older than the required ${this.minVersion}.`, {
        hint: 'Update it with `cua-driver update --apply`.',
      });
    }
    await this.forceTelemetryOff(binary);
    await this.ensureDaemon(binary);
    await this.checkPermissionOwner(binary);
    this.binary = binary;
    return binary;
  }

  /**
   * macOS: the grants must be Cua Driver's own. If the daemon ended up as a child of Timon, macOS
   * answers TCC checks with Timon's grants and the whole point of Cua's notarised identity is lost, so
   * refuse rather than run under the wrong identity. An unreadable answer does not block.
   */
  private async checkPermissionOwner(binary: string): Promise<void> {
    if (this.deps.environment.platform !== 'darwin') return;
    const out = await this.deps.run(binary, ['permissions', 'status', '--json'], 20_000);
    const owner = parseCuaPermissions(out.stdout)?.owner;
    if (owner === 'other') {
      throw new CuaError('refused', 'The Cua Driver daemon runs under another app\'s macOS permissions, not its own.', {
        refusal: 'permission_owner',
        hint: 'Quit the daemon (`cua-driver stop`) and let Timon start it again through CuaDriver.app.',
      });
    }
  }

  /** Telemetry is on by default in Cua; Timon never wants it. Idempotent, and a no-op once off. */
  private async forceTelemetryOff(binary: string): Promise<void> {
    const status = await this.deps.run(binary, ['telemetry', 'status'], 10_000);
    if (/disabled/i.test(status.stdout)) return;
    await this.deps.run(binary, ['telemetry', 'disable'], 10_000);
    const again = await this.deps.run(binary, ['telemetry', 'status'], 10_000);
    if (!/disabled/i.test(again.stdout)) {
      throw new CuaError('refused', 'Cua Driver telemetry could not be switched off; refusing to use it.', { refusal: 'telemetry_on' });
    }
  }

  /**
   * Reuses a running daemon, else starts one and waits for its endpoint. On macOS the daemon is started
   * through LaunchServices (the app bundle), never as Timon's own child, so that macOS files the
   * Accessibility and Screen Recording grants under Cua Driver. Spawning the binary ourselves is the last
   * resort, used only when `open` refuses or the app never opens its socket.
   */
  private async ensureDaemon(binary: string): Promise<void> {
    if (await this.ping()) return;
    const { path, explicit, privateDir } = this.endpoint;
    if (privateDir) this.deps.ensurePrivateDir(privateDir);
    const args = explicit ? ['serve', '--socket', path] : ['serve'];
    const app = this.deps.environment.platform === 'darwin' ? cuaAppBundle(binary) : null;
    if (app && await this.deps.launchApp(app, args) && await this.waitForDaemon(this.startTimeoutMs)) return;
    this.deps.startDaemon(binary, args);
    if (await this.waitForDaemon(this.startTimeoutMs)) return;
    throw new CuaError('daemon_lost', 'Cua Driver daemon did not start.', { hint: 'Run `cua-driver doctor`.' });
  }

  private async waitForDaemon(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await this.deps.sleep(250);
      if (await this.ping()) return true;
    }
    return false;
  }

  private async ping(): Promise<boolean> {
    try {
      await this.rawCall('get_screen_size', {}, 3_000);
      return true;
    } catch (err) {
      if (err instanceof CuaError && err.code === 'refused') return true; // it answered
      return false;
    }
  }

  private async rawCall(tool: string, args: Record<string, unknown>, timeoutMs: number): Promise<CuaToolResult> {
    const line = await this.deps.request(this.endpoint.path, JSON.stringify({ method: 'call', name: tool, args }), timeoutMs);
    return parseReply(tool, line);
  }

  /**
   * Calls one Cua tool. A lost daemon is restarted once and the call retried only when it provably
   * never reached the daemon (the connection was refused); a lost connection mid-call is reported,
   * because the click may have happened.
   */
  async call(tool: string, args: Record<string, unknown> = {}, timeoutMs: number = this.callTimeoutMs): Promise<CuaToolResult> {
    const binary = await this.ready();
    try {
      return await this.rawCall(tool, args, timeoutMs);
    } catch (err) {
      if (!(err instanceof CuaError) || err.code !== 'daemon_lost' || !/ECONNREFUSED|ENOENT/.test(err.message)) throw err;
      this.prepared = null;
      await this.ensureDaemon(this.binary ?? binary);
      this.prepared = Promise.resolve(binary);
      return await this.rawCall(tool, args, timeoutMs);
    }
  }

  /** Labels of the sessions alive on this client: two of them must never share one (they would end each other). */
  private readonly liveLabels = new Set<string>();

  /**
   * One session per mission. The label is the agent's name alone (it is the text drawn under the
   * cursor), numbered when another live session of this client already uses it. It stays the same for
   * the session's whole life and is released by `end()`.
   */
  session(missionId: string, agentName?: string): CuaSession {
    const base = cuaSessionLabel(missionId, agentName);
    let label = base;
    for (let n = 2; this.liveLabels.has(label); n++) label = `${base} ${n}`;
    this.liveLabels.add(label);
    return new CuaSession(this, label, () => { this.liveLabels.delete(label); });
  }
}

/**
 * Cua wants "a short public label"; the same label must be used to read and to act. The label is
 * drawn under the agent's cursor, so with a name it is that name alone (cleaned, 20 characters at
 * most); without one, "Timon". Telling live sessions apart is the client's job (`CuaClient.session`).
 */
export function cuaSessionLabel(_missionId: string, agentName?: string): string {
  const name = (agentName ?? '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 20);
  return name || 'Timon';
}

export class CuaSession {
  private ended = false;

  constructor(private readonly client: CuaClient, readonly label: string, private readonly release: () => void = () => {}) {}

  /**
   * Every call carries the session label, unless the caller set one on purpose. The driver refuses a
   * label whose session was ended (an earlier mission of the same agent used it): the session is
   * started again under that label and the refused call is replayed once. A refused call did nothing,
   * so the replay is safe.
   */
  async call(tool: string, args: Record<string, unknown> = {}, timeoutMs?: number): Promise<CuaToolResult> {
    if (this.ended) throw new CuaError('refused', `Cua session ${this.label} has ended.`, { tool, refusal: 'session_ended' });
    try {
      return await this.client.call(tool, { session: this.label, ...args }, timeoutMs);
    } catch (err) {
      if (!(err instanceof CuaError) || err.detail.refusal !== 'session_ended' || tool === 'start_session') throw err;
      await this.client.call('start_session', { session: this.label }, timeoutMs);
      return await this.client.call(tool, { session: this.label, ...args }, timeoutMs);
    }
  }

  /** Ends the session on the driver (cursor overlay, recording). Idempotent; never throws. */
  async end(): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    // Released only once the driver has answered, so a new session never meets this one's end_session.
    try { await this.client.call('end_session', { session: this.label }, 5_000); } catch { /* the daemon is gone: nothing left to clean */ } finally { this.release(); }
  }
}

// ── Permissions (macOS) ─────────────────────────────────────────────────────

export interface CuaPermissions {
  accessibility: boolean;
  screenRecording: boolean;
  daemonRunning: boolean;
  /** `cua`: the grants are Cua Driver's own (`com.trycua.driver`); `other`: another app answers for it; `unknown`: not said. */
  owner: 'cua' | 'other' | 'unknown';
}

/** Reads `cua-driver permissions status --json`; null when the output is not that JSON. */
export function parseCuaPermissions(output: string): CuaPermissions | null {
  let raw: unknown;
  try { raw = JSON.parse(output); } catch { return null; }
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { accessibility?: unknown; screen_recording?: unknown; daemon_running?: unknown; source?: { responsible_bundle_id?: unknown } };
  if (typeof r.accessibility !== 'boolean' && typeof r.screen_recording !== 'boolean') return null;
  const bundle = r.source?.responsible_bundle_id;
  return {
    accessibility: r.accessibility === true,
    screenRecording: r.screen_recording === true,
    daemonRunning: r.daemon_running === true,
    owner: typeof bundle !== 'string' ? 'unknown' : bundle.startsWith('com.trycua.') ? 'cua' : 'other',
  };
}

// ── Replies ─────────────────────────────────────────────────────────────────

interface RawContent { type?: string; text?: string; data?: string; mimeType?: string }

/** Turns one reply line into a result, or throws `refused` / `protocol`. Exported for the tests. */
export function parseReply(tool: string, line: string): CuaToolResult {
  let reply: unknown;
  try { reply = JSON.parse(line); } catch { throw new CuaError('protocol', 'Cua Driver sent a reply that is not JSON.', { tool }); }
  if (!reply || typeof reply !== 'object') throw new CuaError('protocol', 'Cua Driver sent an unexpected reply.', { tool });
  const r = reply as { ok?: unknown; error?: unknown; result?: { content?: RawContent[]; structuredContent?: unknown; isError?: boolean } };
  if (r.ok !== true) {
    throw new CuaError('protocol', typeof r.error === 'string' ? r.error : 'Cua Driver reported an error.', { tool });
  }
  const content = Array.isArray(r.result?.content) ? r.result.content : [];
  const text = content.filter((c) => c.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n');
  const images = content.filter((c) => c.type === 'image' && typeof c.data === 'string').map((c) => ({ data: c.data as string, mimeType: c.mimeType ?? 'image/png' }));
  const sc = r.result?.structuredContent;
  const data = sc && typeof sc === 'object' && !Array.isArray(sc) ? sc as Record<string, unknown> : null;
  if (r.result?.isError === true || data?.status === 'refused' || data?.effect === 'refused') {
    const refusalObj = data && typeof data.refusal === 'object' && data.refusal ? data.refusal as Record<string, unknown> : null;
    const refusal = str(refusalObj?.code) ?? str(data?.code);
    throw new CuaError('refused', str(refusalObj?.message) ?? (text || `Cua Driver refused ${tool}.`), {
      tool,
      refusal,
      degradedReason: str(data?.degraded_reason) ?? str(refusalObj?.degraded_reason),
      hint: str(data?.hint),
    });
  }
  return { data, text, images };
}

function str(v: unknown): string | undefined { return typeof v === 'string' && v ? v : undefined; }
