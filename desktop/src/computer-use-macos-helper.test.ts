// The native macOS helper (desktop/native/macos-computer-use): compiled, started, and spoken to through its
// socket. Only reads and refusals: no mouse or keyboard action is ever sent, whatever the grants.
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const native = join(dirname(fileURLToPath(import.meta.url)), '..', 'native', 'macos-computer-use');
const hasSwiftc = (): boolean => {
  try { execFileSync('swiftc', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
};
const skip = process.platform !== 'darwin' ? 'macOS only' : !hasSwiftc() ? 'swiftc is not installed' : false;

const TOKEN = 'test-token-0123456789abcdef';

interface Reply { id: unknown; ok: boolean; result?: Record<string, unknown>; error?: { code: string; message: string } }

/** One connection: requests are sent one at a time and each resolves with the next line. */
class Client {
  private buffer = '';
  private waiting: Array<(line: string) => void> = [];
  private lines: string[] = [];
  closed: Promise<void>;
  constructor(private socket: Socket) {
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      let newline: number;
      while ((newline = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 1);
        const next = this.waiting.shift();
        if (next) next(line); else this.lines.push(line);
      }
    });
    this.closed = new Promise((resolve) => socket.on('close', () => resolve()));
  }
  static async open(path: string): Promise<Client> {
    const socket = connect(path);
    await new Promise<void>((resolve, reject) => { socket.once('connect', () => resolve()); socket.once('error', reject); });
    return new Client(socket);
  }
  async call(message: Record<string, unknown>): Promise<Reply> {
    this.socket.write(`${JSON.stringify(message)}\n`);
    const line = this.lines.shift() ?? await new Promise<string>((resolve) => this.waiting.push(resolve));
    return JSON.parse(line) as Reply;
  }
  close(): void { this.socket.destroy(); }
}

async function waitForSocket(path: string, child: ChildProcess): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`the helper exited with ${child.exitCode}`);
    try { if (statSync(path).isSocket()) return; } catch { /* not yet */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('the helper never opened its socket');
}

test('macOS helper: builds, authenticates, answers status, foreground and list_windows, refuses the rest', { skip, timeout: 240_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-'));
  let child: ChildProcess | null = null;
  try {
    const out = join(dir, 'build');
    const app = execFileSync('sh', [join(native, 'build.sh')], { env: { ...process.env, OUT_DIR: out }, encoding: 'utf8' }).trim().split('\n').pop()!;
    const socketPath = join(dir, 's');
    const tokenFile = join(dir, 'token');
    writeFileSync(tokenFile, TOKEN, { mode: 0o600 });
    child = spawn(join(app, 'Contents', 'MacOS', 'timon-computer-use'), ['--socket', socketPath, '--token-file', tokenFile, '--idle-timeout', '60'], { stdio: 'ignore' });
    await waitForSocket(socketPath, child);
    assert.equal(statSync(socketPath).mode & 0o777, 0o600, 'the socket is private to the user');

    // Nothing is answered before the token is proved, and the connection is dropped.
    const stranger = await Client.open(socketPath);
    const refused = await stranger.call({ id: 1, cmd: 'status' });
    assert.equal(refused.ok, false);
    assert.equal(refused.error?.code, 'unauthorized');
    await stranger.closed;

    const wrong = await Client.open(socketPath);
    assert.equal((await wrong.call({ id: 2, cmd: 'auth', token: 'nope' })).error?.code, 'unauthorized');
    await wrong.closed;

    const client = await Client.open(socketPath);
    const hello = await client.call({ id: 'a', cmd: 'auth', token: TOKEN });
    assert.deepEqual([hello.id, hello.ok, hello.result?.protocol], ['a', true, 1]);

    const status = await client.call({ id: 3, cmd: 'status' });
    assert.equal(status.ok, true);
    assert.equal(typeof status.result?.accessibility, 'boolean');
    assert.equal(typeof status.result?.screenRecording, 'boolean');
    assert.equal(typeof status.result?.version, 'string');
    assert.equal(status.result?.pid, child.pid);

    const foreground = await client.call({ id: 4, cmd: 'foreground' });
    assert.equal(foreground.ok, true);
    for (const key of ['bundle', 'name', 'exe', 'title']) assert.equal(typeof foreground.result?.[key], 'string', key);
    assert.ok(Number.isInteger(foreground.result?.pid));

    const listed = await client.call({ id: 5, cmd: 'list_windows' });
    assert.equal(listed.ok, true);
    const windows = listed.result?.windows as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(windows) && windows.length <= 60);
    for (const window of windows) {
      assert.match(String(window.id), /^\d+:\d+$/);
      for (const key of ['title', 'app', 'bundle']) assert.equal(typeof window[key], 'string', key);
      assert.equal(typeof window.focused, 'boolean');
      assert.ok(window.bounds === null || typeof (window.bounds as Record<string, unknown>).width === 'number');
    }
    assert.ok(windows.filter((window) => window.focused).length <= 1, 'at most one focused window');

    assert.equal((await client.call({ id: 6, cmd: 'window_at', args: { x: 5, y: 5 } })).ok, true);
    assert.equal((await client.call({ id: 7, cmd: 'window_at', args: { x: 'left' } })).error?.code, 'invalid_args');
    assert.equal((await client.call({ id: 8, cmd: 'focus_window', args: { id: 'not-an-id' } })).error?.code, 'invalid_args');
    assert.equal((await client.call({ id: 9, cmd: 'nope' })).error?.code, 'unknown_command');
    // Refused before anything is posted: an unknown key never reaches the keyboard.
    assert.equal((await client.call({ id: 10, cmd: 'input', args: { action: { kind: 'key', keys: 'cmd+bogus' } } })).error?.code, 'invalid_key');
    assert.equal((await client.call({ id: 11, cmd: 'input', args: {} })).error?.code, 'invalid_args');
    client.close();

    const quitter = await Client.open(socketPath);
    await quitter.call({ id: 12, cmd: 'auth', token: TOKEN });
    assert.equal((await quitter.call({ id: 13, cmd: 'quit' })).ok, true);
    await new Promise((resolve) => child!.once('exit', resolve));
    assert.throws(() => statSync(socketPath), 'the socket file is removed on the way out');
  } finally {
    child?.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('macOS helper: refuses a token file readable by others', { skip, timeout: 240_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-'));
  try {
    const app = execFileSync('sh', [join(native, 'build.sh')], { env: { ...process.env, OUT_DIR: join(dir, 'build') }, encoding: 'utf8' }).trim().split('\n').pop()!;
    const tokenFile = join(dir, 'token');
    writeFileSync(tokenFile, TOKEN, { mode: 0o644 });
    const exit = await new Promise<number | null>((resolve) => {
      spawn(join(app, 'Contents', 'MacOS', 'timon-computer-use'), ['--socket', join(dir, 's'), '--token-file', tokenFile], { stdio: 'ignore' }).once('exit', resolve);
    });
    assert.notEqual(exit, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
