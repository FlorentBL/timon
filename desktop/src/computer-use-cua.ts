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
import { existsSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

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
 * Where the official installers put the binary, most specific first. `TIMON_CUA_DRIVER` is an explicit
 * override (a development build, a non-standard install).
 */
export function cuaBinaryCandidates(e: Pick<CuaEnvironment, 'platform' | 'home' | 'env'>): string[] {
  const out: string[] = [];
  if (e.env.TIMON_CUA_DRIVER) out.push(e.env.TIMON_CUA_DRIVER);
  if (e.platform === 'darwin') {
    out.push('/Applications/CuaDriver.app/Contents/MacOS/cua-driver', join(e.home, 'Applications', 'CuaDriver.app', 'Contents', 'MacOS', 'cua-driver'), join(e.home, '.local', 'bin', 'cua-driver'));
  } else if (e.platform === 'win32') {
    const local = e.env.LOCALAPPDATA ?? join(e.home, 'AppData', 'Local');
    out.push(join(local, 'Programs', 'cua-driver', 'cua-driver.exe'), join(local, 'cua-driver', 'cua-driver.exe'), join(e.home, '.local', 'bin', 'cua-driver.exe'));
  } else {
    out.push(join(e.home, '.local', 'bin', 'cua-driver'), '/usr/local/bin/cua-driver', '/usr/bin/cua-driver');
  }
  return out;
}

/** The first candidate that exists, or null (the caller reports `absent` with an install hint). */
export function findCuaDriver(e: CuaEnvironment = realCuaEnvironment()): string | null {
  return cuaBinaryCandidates(e).find((p) => e.exists(p)) ?? null;
}

/**
 * The daemon endpoint. On macOS Cua's own default is reused (its app owns the permissions, so the
 * daemon a person already runs is the one to talk to). Elsewhere Timon starts its own daemon on a path
 * it chooses, because the default location is not part of the contract there.
 */
export function cuaSocketPath(e: Pick<CuaEnvironment, 'platform' | 'home' | 'env'>): { path: string; explicit: boolean } {
  if (e.platform === 'darwin') return { path: join(e.home, 'Library', 'Caches', 'cua-driver', 'cua-driver.sock'), explicit: false };
  if (e.platform === 'win32') return { path: '\\\\.\\pipe\\timon-cua-driver', explicit: true };
  return { path: join(e.env.XDG_RUNTIME_DIR ?? tmpdir(), 'timon-cua-driver.sock'), explicit: true };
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
  /** Runs the CLI to completion (version, telemetry). */
  run: (binary: string, args: string[], timeoutMs: number) => Promise<CuaRunResult>;
  /** Starts the daemon detached; it must outlive this call. */
  startDaemon: (binary: string, args: string[]) => void;
  /** One request/response line over the daemon endpoint. */
  request: (endpoint: string, line: string, timeoutMs: number) => Promise<string>;
  sleep: (ms: number) => Promise<void>;
}

export function realCuaDeps(): CuaDeps {
  return {
    environment: realCuaEnvironment(),
    run: (binary, args, timeoutMs) => new Promise((resolve) => {
      execFile(binary, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0;
        resolve({ code, stdout: String(stdout ?? '') });
      });
    }),
    startDaemon: (binary, args) => {
      const child: ChildProcess = spawn(binary, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => { /* a missing binary surfaces as an unreachable socket */ });
      child.unref();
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

  private get endpoint(): { path: string; explicit: boolean } { return cuaSocketPath(this.deps.environment); }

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
        hint: 'Install it from github.com/trycua/cua, or set TIMON_CUA_DRIVER to the binary.',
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
    this.binary = binary;
    return binary;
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

  /** Reuses a running daemon, else starts `cua-driver serve` and waits for its endpoint. */
  private async ensureDaemon(binary: string): Promise<void> {
    if (await this.ping()) return;
    const { path, explicit } = this.endpoint;
    this.deps.startDaemon(binary, explicit ? ['serve', '--socket', path] : ['serve']);
    const deadline = Date.now() + this.startTimeoutMs;
    while (Date.now() < deadline) {
      await this.deps.sleep(250);
      if (await this.ping()) return;
    }
    throw new CuaError('daemon_lost', 'Cua Driver daemon did not start.', { hint: 'Run `cua-driver doctor`.' });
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

  /** One session per mission: the label is derived from the mission id and reused for every call. */
  session(missionId: string, agentName?: string): CuaSession {
    return new CuaSession(this, cuaSessionLabel(missionId, agentName));
  }
}

/** Cua wants "a short public label"; the same label must be used to read and to act. */
export function cuaSessionLabel(missionId: string, agentName?: string): string {
  const clean = missionId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 12);
  // The label is the text drawn under the agent's cursor: with a name it reads "<agent>-<4 chars>",
  // the suffix keeping two missions of one agent apart (they must not end each other's session).
  const name = (agentName ?? '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 20);
  if (name) return `${name}-${clean.slice(0, 4) || 'm'}`;
  return `timon-${clean || 'mission'}`;
}

export class CuaSession {
  private ended = false;

  constructor(private readonly client: CuaClient, readonly label: string) {}

  /** Every call carries the session label, unless the caller set one on purpose. */
  call(tool: string, args: Record<string, unknown> = {}, timeoutMs?: number): Promise<CuaToolResult> {
    if (this.ended) return Promise.reject(new CuaError('refused', `Cua session ${this.label} has ended.`, { tool, refusal: 'session_ended' }));
    return this.client.call(tool, { session: this.label, ...args }, timeoutMs);
  }

  /** Ends the session on the driver (cursor overlay, recording). Idempotent; never throws. */
  async end(): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    try { await this.client.call('end_session', { session: this.label }, 5_000); } catch { /* the daemon is gone: nothing left to clean */ }
  }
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
