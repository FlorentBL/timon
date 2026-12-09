/**
 * The macOS helper "Timon Computer Use.app" as the desktop runs it: installed under the Timon home,
 * started through LaunchServices, and spoken to over its Unix socket (PROTOCOL.md beside its sources).
 *
 * Why a separate app: macOS ties the Accessibility and Screen Recording grants to the code signature of
 * the app that asks. Timon's own signature changes with each update, so its grants went stale; the
 * helper changes only when its own code does, and it is copied over only then, so the grants a person
 * gave it survive Timon's updates.
 *
 * Nothing here imports Electron: the installer works on paths, and the client is given how to launch.
 */
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { MAC_HELPER_BUNDLE_ID, MacHelperError, MacHelperLost, type MacHelperPort } from './computer-use-mac-port.js';

export const MAC_HELPER_APP = 'Timon Computer Use.app';
const EXECUTABLE = 'timon-computer-use';
/** `sun_path` holds 104 bytes with its terminating zero. */
const MAX_SOCKET_PATH = 103;

// ── Installation ───────────────────────────────────────────────────────────

/**
 * Where the helper ships: in the app's resources once packaged, in the build folder of its sources in
 * development (`desktop/native/macos-computer-use/build.sh`).
 */
export function macHelperSource(options: { packaged: boolean; resourcesPath: string; desktopRoot: string }): string {
  return options.packaged
    ? join(options.resourcesPath, 'computer-use', MAC_HELPER_APP)
    : join(options.desktopRoot, 'native', 'macos-computer-use', 'build', MAC_HELPER_APP);
}

/** The files whose content makes the helper what it is: its executable (signature included) and its Info.plist. */
function fingerprint(app: string): string | null {
  try {
    const hash = createHash('sha256');
    for (const file of [join(app, 'Contents', 'MacOS', EXECUTABLE), join(app, 'Contents', 'Info.plist')]) {
      const bytes = readFileSync(file);
      hash.update(String(bytes.length)).update(':').update(bytes);
    }
    return hash.digest('hex');
  } catch { return null; }
}

export type MacHelperInstall = 'installed' | 'unchanged' | 'absent';

/**
 * Copies the helper from `source` to `target` only when its executable or its Info.plist differ:
 * an untouched copy keeps the grants macOS gave it. The new copy is written beside the target, then
 * renamed into place, so a reader never sees a half-copied bundle. `absent`: there is nothing to install
 * (a development tree where the helper was never built), and the scripts are used instead.
 */
export function installMacHelper(source: string, target: string): MacHelperInstall {
  const wanted = fingerprint(source);
  if (wanted === null) return 'absent';
  if (fingerprint(target) === wanted) return 'unchanged';
  const parent = dirname(target);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const tag = randomBytes(6).toString('hex');
  const fresh = join(parent, `.${basename(target)}.${tag}.new`);
  const old = join(parent, `.${basename(target)}.${tag}.old`);
  try {
    cpSync(source, fresh, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    // A directory cannot be renamed over a non-empty one: the old copy steps aside for an instant.
    const had = existsSync(target);
    if (had) renameSync(target, old);
    try { renameSync(fresh, target); } catch (error) {
      if (had) renameSync(old, target);
      throw error;
    }
  } finally {
    rmSync(fresh, { recursive: true, force: true });
    rmSync(old, { recursive: true, force: true });
  }
  return 'installed';
}

// ── Where it listens ───────────────────────────────────────────────────────

export interface MacHelperPaths {
  /** The installed bundle. */
  app: string;
  socket: string;
  tokenFile: string;
}

/** A folder only this user can enter, created when absent and tightened when it was not. */
function privateDir(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
}

/**
 * The helper's bundle, socket and token under `<home>/computer-use`. The socket lives in a `0700`
 * folder; a home whose path is too long for a socket gets a private temporary folder instead.
 */
export function macHelperPaths(home: string): MacHelperPaths {
  const root = join(home, 'computer-use');
  let run = join(root, 'run');
  if (Buffer.byteLength(join(run, 'helper.sock')) > MAX_SOCKET_PATH) run = mkdtempSync(join(tmpdir(), 'timon-cu-'));
  privateDir(run);
  return { app: join(root, MAC_HELPER_APP), socket: join(run, 'helper.sock'), tokenFile: join(run, 'token') };
}

/**
 * The token the helper checks, in a `0600` file it reads itself (never on a command line). An existing
 * one is kept, so a helper still running from the previous session keeps accepting this one.
 */
export function ensureMacHelperToken(file: string): string {
  try {
    const stat = lstatSync(file);
    const token = readFileSync(file, 'utf8').trim();
    const own = typeof process.getuid !== 'function' || stat.uid === process.getuid();
    if (stat.isFile() && own && (stat.mode & 0o077) === 0 && /^[0-9a-f]{32,}$/.test(token)) return token;
  } catch { /* none yet */ }
  rmSync(file, { force: true });
  const token = randomBytes(32).toString('hex');
  writeFileSync(file, token, { mode: 0o600, flag: 'wx' });
  return token;
}

// ── The client ─────────────────────────────────────────────────────────────

export interface MacHelperClientOptions extends MacHelperPaths {
  /** Starts the helper with these arguments, through LaunchServices so the grants are its own. */
  launch: (app: string, args: string[]) => Promise<void>;
  /** How long a fresh helper may take to open its socket. */
  startTimeoutMs?: number;
  /** The default wait for an answer; a call may pass its own. */
  requestTimeoutMs?: number;
  /** After a failed start, the scripts are used for this long before the helper is tried again. */
  retryAfterMs?: number;
  /** Seconds without a request before the helper quits by itself (it is started again at the next one). */
  idleTimeoutS?: number;
  now?: () => number;
}

interface Pending { id: number; socket: Socket; resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }

/** What the helper said about itself when the connection was proved. */
export interface MacHelperInfo { version: string; protocol: number; pid: number }

/**
 * One persistent connection to the helper, one request at a time. The helper is started when nothing
 * answers on the socket, started again when it went away, and given up on for a while when it cannot
 * start: `call` then resolves null and the caller runs its script.
 */
export class MacHelperClient implements MacHelperPort {
  private socket: Socket | null = null;
  private pending: Pending | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private nextId = 1;
  private downUntil = 0;
  private closed = false;
  private token: string;
  info: MacHelperInfo | null = null;

  constructor(private readonly options: MacHelperClientOptions) {
    this.token = ensureMacHelperToken(options.tokenFile);
  }

  readonly bundleId = MAC_HELPER_BUNDLE_ID;
  private now(): number { return (this.options.now ?? Date.now)(); }

  /** Whether a connection is open right now. */
  get connected(): boolean { return this.socket !== null; }

  call(cmd: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown> | null> {
    return this.serial(async () => {
      if (!(await this.ensure())) return null;
      return this.send({ cmd, ...(args ? { args } : {}) }, timeoutMs ?? this.options.requestTimeoutMs ?? 20_000);
    });
  }

  /**
   * Quits the helper and starts a new one: Screen Recording only applies to a process started after the
   * grant, and a reset grant is asked again by a fresh process. Resolves whether the new one answers.
   */
  restart(): Promise<boolean> {
    return this.serial(async () => {
      await this.quit();
      this.downUntil = 0;
      return this.ensure();
    });
  }

  /** Quits the helper when Timon closes. Later calls resolve null. */
  close(): Promise<void> {
    this.closed = true;
    return this.serial(() => this.quit());
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(work);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async quit(): Promise<void> {
    const socket = this.socket;
    if (!socket) return;
    const gone = new Promise<void>((resolve) => { if (socket.destroyed) resolve(); else socket.once('close', () => resolve()); });
    try { await this.send({ cmd: 'quit' }, 2000); } catch { /* it may be gone already */ }
    const timer = setTimeout(() => socket.destroy(), 2000);
    await gone;
    clearTimeout(timer);
  }

  /** A proved connection, starting the helper when none answers. False: use the scripts. */
  private async ensure(): Promise<boolean> {
    if (this.socket) return true;
    if (this.closed || this.now() < this.downUntil) return false;
    if (await this.open()) return true;
    const { app, socket, tokenFile } = this.options;
    try {
      await this.options.launch(app, ['--socket', socket, '--token-file', tokenFile, '--idle-timeout', String(this.options.idleTimeoutS ?? 600)]);
    } catch (error) {
      return this.giveUp(`it could not be started (${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'})`);
    }
    const deadline = this.now() + (this.options.startTimeoutMs ?? 5000);
    while (this.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (await this.open()) return true;
    }
    return this.giveUp('it did not open its socket in time');
  }

  private giveUp(why: string): false {
    this.downUntil = this.now() + (this.options.retryAfterMs ?? 30_000);
    console.warn(`[computer-use] The Timon Computer Use helper is not available (${why}); using the scripts for now.`);
    return false;
  }

  /** Connects and proves the token. False when nothing listens, or something that refuses the token. */
  private async open(): Promise<boolean> {
    const socket = await new Promise<Socket | null>((resolve) => {
      const candidate = connect(this.options.socket);
      candidate.once('connect', () => { candidate.removeAllListeners('error'); resolve(candidate); });
      candidate.once('error', () => { candidate.destroy(); resolve(null); });
    });
    if (!socket) return false;
    this.attach(socket);
    try {
      const result = await this.send({ cmd: 'auth', token: this.token }, 3000);
      const version = typeof result.version === 'string' ? result.version : '';
      const protocol = typeof result.protocol === 'number' ? result.protocol : 0;
      const pid = typeof result.pid === 'number' ? result.pid : 0;
      this.info = { version, protocol, pid };
      return true;
    } catch {
      if (this.socket === socket) this.socket = null;
      socket.destroy();
      return false;
    }
  }

  private attach(socket: Socket): void {
    this.socket = socket;
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        this.deliver(socket, line);
        newline = buffer.indexOf('\n');
      }
    });
    socket.on('error', () => { /* the close event follows */ });
    socket.on('close', () => {
      if (this.socket === socket) { this.socket = null; this.info = null; }
      // Only the request of this connection: a connection dropped after a timeout must not fail the next one's.
      const pending = this.pending;
      if (pending?.socket === socket) { this.pending = null; clearTimeout(pending.timer); pending.reject(new MacHelperLost('ECONNRESET')); }
    });
  }

  private deliver(socket: Socket, line: string): void {
    const pending = this.pending;
    if (!pending || pending.socket !== socket) return;
    let reply: { id?: unknown; ok?: unknown; result?: unknown; error?: unknown };
    try { reply = JSON.parse(line) as typeof reply; } catch { return; }
    if (reply.id !== pending.id) return;
    this.pending = null;
    clearTimeout(pending.timer);
    if (reply.ok === true) {
      pending.resolve(reply.result && typeof reply.result === 'object' ? reply.result as Record<string, unknown> : {});
      return;
    }
    const error = reply.error && typeof reply.error === 'object' ? reply.error as Record<string, unknown> : {};
    const { code, message, ...details } = error;
    pending.reject(new MacHelperError(typeof code === 'string' ? code : 'internal', typeof message === 'string' ? message : 'The helper refused.', details));
  }

  private send(message: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    const socket = this.socket;
    if (!socket || socket.destroyed) return Promise.reject(new MacHelperLost('ECONNRESET'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      // A late answer would be read as the next request's: a request that times out ends the connection,
      // at once, so the next request opens a fresh one.
      const timer = setTimeout(() => {
        this.pending = null;
        if (this.socket === socket) { this.socket = null; this.info = null; }
        socket.destroy();
        reject(new MacHelperLost('ETIMEDOUT'));
      }, timeoutMs);
      this.pending = { id, socket, resolve, reject, timer };
      socket.write(`${JSON.stringify({ id, ...message })}\n`);
    });
  }
}

/**
 * The LaunchServices start: `open -g -n -a <app> --args …`. `-g` keeps Timon in front, `-n` starts a
 * new instance even if an old one lingers without a socket. A child spawned by Timon would be attributed
 * to Timon by macOS, grants included, which is the very thing the helper is for.
 */
export function openCommand(app: string, args: string[]): { file: string; args: string[] } {
  // portability: macOS only, LaunchServices' own launcher
  return { file: 'open', args: ['-g', '-n', '-a', app, '--args', ...args] };
}
