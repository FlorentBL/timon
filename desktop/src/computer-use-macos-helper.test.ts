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
import { MacHelperClient, installMacHelper, macHelperPaths } from './computer-use-mac-helper.js';
import { MacHelperError } from './computer-use-mac-port.js';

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
    // Opening: only names nobody has, so nothing is ever launched; resolving reads without launching.
    assert.equal((await client.call({ id: 20, cmd: 'open_app', args: { app: 'Timon No Such Application 7f3a' } })).error?.code, 'app_not_found');
    assert.equal((await client.call({ id: 21, cmd: 'open_app', args: { app: 'com.timon.no-such-application-7f3a' } })).error?.code, 'app_not_found');
    assert.equal((await client.call({ id: 22, cmd: 'open_app', args: { app: join(dir, 'Missing.app') } })).error?.code, 'app_not_found');
    assert.equal((await client.call({ id: 23, cmd: 'open_app', args: { app: '' } })).error?.code, 'invalid_args');
    assert.equal((await client.call({ id: 24, cmd: 'open_app', args: {} })).error?.code, 'invalid_args');
    const finder = await client.call({ id: 25, cmd: 'resolve_app', args: { app: 'com.apple.finder' } });
    assert.equal(finder.ok, true);
    assert.equal(finder.result?.bundleId, 'com.apple.finder');
    assert.equal(finder.result?.exe, 'Finder');
    assert.equal(typeof finder.result?.running, 'boolean');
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

/** Starts a helper on a fresh socket and runs `body` with an authenticated client; always cleans up. */
async function withHelper(body: (client: Client, status: Record<string, unknown>) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'cu-'));
  let child: ChildProcess | null = null;
  try {
    const app = execFileSync('sh', [join(native, 'build.sh')], { env: { ...process.env, OUT_DIR: join(dir, 'build') }, encoding: 'utf8' }).trim().split('\n').pop()!;
    const socketPath = join(dir, 's');
    const tokenFile = join(dir, 'token');
    writeFileSync(tokenFile, TOKEN, { mode: 0o600 });
    child = spawn(join(app, 'Contents', 'MacOS', 'timon-computer-use'), ['--socket', socketPath, '--token-file', tokenFile, '--idle-timeout', '120'], { stdio: 'ignore' });
    await waitForSocket(socketPath, child);
    const client = await Client.open(socketPath);
    assert.equal((await client.call({ id: 0, cmd: 'auth', token: TOKEN })).ok, true);
    const status = await client.call({ id: 1, cmd: 'status' });
    try { await body(client, status.result ?? {}); } finally { client.close(); }
  } finally {
    child?.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The size a JPEG declares, read from its start-of-frame marker. */
function jpegSize(bytes: Buffer): { width: number; height: number } {
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1], 0xd8, 'a JPEG starts with FFD8');
  let at = 2;
  while (at + 9 < bytes.length) {
    assert.equal(bytes[at], 0xff, 'a marker');
    const marker = bytes[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  throw new Error('no start-of-frame marker');
}

test('macOS helper: a number out of range is refused with bad_request and never stops the helper', { skip, timeout: 240_000 }, async () => {
  await withHelper(async (client) => {
    // Every one of these is refused while the arguments are read, before anything could be posted.
    const refused: Array<Record<string, unknown>> = [
      { steps: [{ t: 'sleep', ms: 1e300 }] },
      { steps: [{ t: 'sleep', ms: -1e300 }] },
      { steps: [{ t: 'wheel', dx: 1e300, dy: 0 }] },
      { steps: [{ t: 'wheel', dx: 0, dy: -1e30 }] },
      { steps: [{ t: 'down', b: 'left', n: 1e20 }] },
      { steps: [{ t: 'up', b: 'left', n: -1e20 }] },
      { action: { kind: 'click', x: 1, y: 1, count: 1e300 } },
    ];
    let id = 100;
    for (const args of refused) {
      const reply = await client.call({ id: id++, cmd: 'input', args });
      assert.equal(reply.ok, false, JSON.stringify(args));
      assert.equal(reply.error?.code, 'bad_request', JSON.stringify(args));
      const alive = await client.call({ id: id++, cmd: 'status' });
      assert.equal(alive.ok, true, 'the helper still answers');
    }
    // Other conversions: a window id no process can have, a limit far beyond its range.
    assert.equal((await client.call({ id: id++, cmd: 'focus_window', args: { id: '99999999999:1' } })).error?.code, 'invalid_args');
    assert.equal((await client.call({ id: id++, cmd: 'a11y_tree', args: { windowId: '4294967296:1' } })).ok, false);
    assert.equal((await client.call({ id: id++, cmd: 'status' })).ok, true);
  });
});

test('macOS helper: screenshot answers a JPEG whose size matches its declaration', { skip, timeout: 240_000 }, async () => {
  await withHelper(async (client, status) => {
    // Marks are read before the capture: a bad one is refused whatever the grants, while the screen can be used.
    const screen = status.screen as { locked?: boolean; asleep?: boolean; onConsole?: boolean } | undefined;
    if (screen && !screen.locked && !screen.asleep && screen.onConsole !== false) {
      for (const marks of [[{ n: 0, x: 1, y: 1, w: 5, h: 5 }], [{ n: 1, x: 1, y: 1, w: 0, h: 5 }], 'all', Array.from({ length: 201 }, (_, i) => ({ n: i + 1, x: 1, y: 1, w: 5, h: 5 }))]) {
        assert.equal((await client.call({ id: 20, cmd: 'screenshot', args: { marks } })).error?.code, 'invalid_args', JSON.stringify(marks).slice(0, 60));
      }
    }
    if (status.screenRecording !== true) {
      const reply = await client.call({ id: 2, cmd: 'screenshot', args: {} });
      // A screen that cannot be used is refused first, whatever the grant (a locked session, a run without a console).
      assert.ok(['screen_recording_denied', 'screen_locked'].includes(reply.error?.code ?? ''), reply.error?.code);
      return;
    }
    const full = await client.call({ id: 3, cmd: 'screenshot', args: { maxWidth: 400 } });
    assert.equal(full.ok, true, JSON.stringify(full.error));
    assert.equal(full.result?.mimeType, 'image/jpeg');
    const width = full.result?.width as number, height = full.result?.height as number;
    assert.ok(width >= 1 && width <= 400 && height >= 1);
    assert.deepEqual(jpegSize(Buffer.from(full.result?.data as string, 'base64')), { width, height });
    // An annotated capture: the same size, and the helper says it drew every mark.
    const annotated = await client.call({ id: 8, cmd: 'screenshot', args: { maxWidth: 400, marks: [{ n: 1, x: 10, y: 10, w: 80, h: 30 }, { n: 12, x: 200, y: 100, w: 40, h: 40 }] } });
    assert.equal(annotated.ok, true, JSON.stringify(annotated.error));
    assert.equal(annotated.result?.marksDrawn, 2);
    assert.deepEqual(jpegSize(Buffer.from(annotated.result?.data as string, 'base64')), { width, height });

    // A window: its part of the main display, or the refusal when it has none there.
    const windows = (await client.call({ id: 4, cmd: 'list_windows' })).result?.windows as Array<{ id: string; bounds: { width: number } | null }>;
    const first = windows.find((window) => window.bounds && window.bounds.width > 50);
    if (first) {
      const one = await client.call({ id: 5, cmd: 'screenshot', args: { maxWidth: 300, windowId: first.id } });
      if (one.ok) {
        const region = one.result?.region as { x: number; y: number; width: number; height: number };
        assert.ok(region.width >= 8 && region.height >= 8 && region.x >= 0 && region.y >= 0);
        assert.deepEqual(jpegSize(Buffer.from(one.result?.data as string, 'base64')), { width: one.result?.width, height: one.result?.height });
        assert.equal((one.result?.window as { id: string }).id, first.id);
      } else {
        assert.equal(one.error?.code, 'window_not_visible');
      }
    }
    assert.equal((await client.call({ id: 6, cmd: 'screenshot', args: { windowId: '1:4000000000' } })).error?.code, 'window_not_found');
    assert.equal((await client.call({ id: 7, cmd: 'screenshot', args: { windowId: 'nope' } })).error?.code, 'invalid_args');
  });
});

test('macOS helper: a11y_tree reads an open window; nothing is acted on', { skip, timeout: 240_000 }, async () => {
  await withHelper(async (client, status) => {
    assert.equal((await client.call({ id: 2, cmd: 'trust' })).result?.trusted, status.accessibility);
    assert.equal((await client.call({ id: 3, cmd: 'a11y_probe' })).result?.check, status.accessibility === true ? 'ok' : 'missing');
    // Arguments are judged before the grant is looked at.
    assert.equal((await client.call({ id: 4, cmd: 'a11y_action', args: { id: 'nope', action: 'press' } })).error?.code, 'invalid_args');
    assert.equal((await client.call({ id: 5, cmd: 'a11y_action', args: { id: '1:2#0.1', action: 'explode' } })).error?.code, 'invalid_args');
    assert.equal((await client.call({ id: 6, cmd: 'a11y_action', args: { id: '1:2#0.1', action: 'set_value' } })).error?.code, 'invalid_args');
    if (status.accessibility !== true) {
      assert.equal((await client.call({ id: 7, cmd: 'a11y_tree', args: { windowId: '1:2' } })).error?.code, 'accessibility_denied');
      assert.equal((await client.call({ id: 8, cmd: 'a11y_action', args: { id: '1:2#0.1', action: 'press' } })).error?.code, 'accessibility_denied');
      return;
    }
    assert.equal((await client.call({ id: 9, cmd: 'a11y_tree', args: { windowId: '1:2' } })).error?.code, 'a11y_element_stale');
    assert.equal((await client.call({ id: 10, cmd: 'a11y_action', args: { id: '1:2#0.1', action: 'press' } })).error?.code, 'a11y_element_stale');

    const windows = (await client.call({ id: 11, cmd: 'list_windows' })).result?.windows as Array<{ id: string; app: string }>;
    // Finder always has its desktop; any ordinary window of any application will do.
    for (const window of windows.slice(0, 5)) {
      const tree = await client.call({ id: 12, cmd: 'a11y_tree', args: { windowId: window.id, maxDepth: 4, maxNodes: 60 } });
      if (!tree.ok) { assert.ok(['a11y_element_stale', 'a11y_tree_too_large'].includes(tree.error?.code ?? ''), tree.error?.code); continue; }
      const nodes = tree.result?.nodes as Array<Record<string, unknown>>;
      assert.ok(nodes.length >= 1 && nodes.length <= 60);
      assert.equal(nodes[0]!.path, '0');
      assert.equal(nodes[0]!.id, `${window.id}#0`);
      const paths = new Set<string>();
      for (const node of nodes) {
        assert.match(String(node.path), /^0(\.\d+){0,3}$/, 'maxDepth 4 keeps paths short');
        assert.equal(typeof node.role, 'string');
        assert.equal(typeof node.enabled, 'boolean');
        assert.ok(Array.isArray(node.actions));
        const path = String(node.path);
        if (path.includes('.')) assert.ok(paths.has(path.slice(0, path.lastIndexOf('.'))), 'parents come first');
        paths.add(path);
      }
      // A query keeps the hits and their ancestors only.
      const asked = await client.call({ id: 13, cmd: 'a11y_tree', args: { windowId: window.id, maxDepth: 4, maxNodes: 60, query: 'axwindow' } });
      assert.equal(asked.ok, true);
      assert.ok((asked.result?.nodes as unknown[]).length >= 1);
      return;
    }
  });
});

test('macOS helper: installed under a home and driven by the desktop client; reads only', { skip, timeout: 240_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cu-'));
  const children: ChildProcess[] = [];
  try {
    const built = execFileSync('sh', [join(native, 'build.sh')], { env: { ...process.env, OUT_DIR: join(dir, 'build') }, encoding: 'utf8' }).trim().split('\n').pop()!;
    const paths = macHelperPaths(join(dir, 'h'));
    assert.equal(installMacHelper(built, paths.app), 'installed');
    assert.equal(installMacHelper(built, paths.app), 'unchanged', 'a second start leaves the installed copy, and its grants, alone');
    // The executable itself: a test has no grant to keep, and LaunchServices would register a throwaway bundle.
    const client = new MacHelperClient({
      ...paths,
      launch: async (app, args) => { children.push(spawn(join(app, 'Contents', 'MacOS', 'timon-computer-use'), args, { stdio: 'ignore' })); },
      startTimeoutMs: 10_000,
    });
    const status = await client.call('status');
    assert.equal(typeof status?.accessibility, 'boolean');
    assert.equal(client.info?.protocol, 1);
    assert.ok(Array.isArray((await client.call('list_windows'))?.windows));
    await assert.rejects(client.call('focus_window', { id: 'not-an-id' }), (e: unknown) => e instanceof MacHelperError && e.code === 'invalid_args');
    assert.equal(await client.restart(), true);
    assert.equal(children.length, 2);
    assert.equal(typeof (await client.call('foreground'))?.name, 'string');
    await client.close();
    await new Promise((resolve) => (children[1]!.exitCode !== null ? resolve(null) : children[1]!.once('exit', resolve)));
    assert.throws(() => statSync(paths.socket), 'the helper quit with the client and removed its socket');
  } finally {
    for (const child of children) child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('macOS helper: wait_for answers once, met or not, for windows and the foreground; nothing is launched', { skip, timeout: 240_000 }, async () => {
  await withHelper(async (client, status) => {
    const nobody = 'Timon No Such Window 7f3a';
    // A condition already true answers at once; one that never is answers met:false at the timeout, not an error.
    const missing = await client.call({ id: 2, cmd: 'wait_for', args: { kind: 'window', match: nobody, timeoutMs: 250 } });
    assert.equal(missing.ok, true, JSON.stringify(missing.error));
    assert.equal(missing.result?.met, false);
    assert.ok((missing.result?.waitedMs as number) >= 200 && (missing.result?.waitedMs as number) < 5000);
    const gone = await client.call({ id: 3, cmd: 'wait_for', args: { kind: 'window', match: nobody, gone: true, timeoutMs: 5000 } });
    assert.equal(gone.result?.met, true);
    assert.ok((gone.result?.waitedMs as number) < 2000, 'a window that is not there is gone at once');

    const windows = (await client.call({ id: 4, cmd: 'list_windows' })).result?.windows as Array<{ id: string; app: string }>;
    if (windows[0]) {
      const found = await client.call({ id: 5, cmd: 'wait_for', args: { kind: 'window', match: windows[0].app, timeoutMs: 2000 } });
      assert.equal(found.result?.met, true);
      assert.match(String(found.result?.windowId), /^\d+:\d+$/);
      const stays = await client.call({ id: 6, cmd: 'wait_for', args: { kind: 'window', match: windows[0].app, gone: true, timeoutMs: 200 } });
      assert.equal(stays.result?.met, false);
    }

    const front = await client.call({ id: 7, cmd: 'foreground' });
    if (front.ok) {
      const there = await client.call({ id: 8, cmd: 'wait_for', args: { kind: 'foreground', app: front.result?.name, timeoutMs: 2000 } });
      assert.equal(there.result?.met, true);
      assert.equal(there.result?.pid, front.result?.pid);
    }
    assert.equal((await client.call({ id: 9, cmd: 'wait_for', args: { kind: 'foreground', app: nobody, timeoutMs: 150 } })).result?.met, false);
    // The timeout is brought back into range, and 0 is a single check.
    assert.equal((await client.call({ id: 10, cmd: 'wait_for', args: { kind: 'window', match: nobody, timeoutMs: 0 } })).result?.met, false);

    for (const [id, args] of [
      [11, { kind: 'sleep' }], [12, {}], [13, { kind: 'window', match: '' }], [14, { kind: 'window' }], [15, { kind: 'foreground', app: '' }],
      [16, { kind: 'element', windowId: 'nope', query: 'x' }], [17, { kind: 'element', windowId: '1:2', query: '  ' }], [18, { kind: 'stable', timeoutMs: 'soon' }],
    ] as Array<[number, Record<string, unknown>]>) {
      assert.equal((await client.call({ id, cmd: 'wait_for', args })).error?.code, 'invalid_args', JSON.stringify(args));
    }
    assert.equal((await client.call({ id: 19, cmd: 'wait_for', args: { kind: 'stable', windowId: 'nope' } })).ok, false);
    // `stable` and `element` depend on the grants this machine has; when they are missing the refusal is the helper's own.
    if (status.screenRecording !== true) assert.equal((await client.call({ id: 20, cmd: 'wait_for', args: { kind: 'stable', timeoutMs: 200 } })).error?.code, 'screen_recording_denied');
    else {
      const still = await client.call({ id: 21, cmd: 'wait_for', args: { kind: 'stable', quietMs: 100, timeoutMs: 6000 } });
      assert.equal(still.ok, true, JSON.stringify(still.error));
      assert.equal(typeof still.result?.met, 'boolean');
    }
    if (status.accessibility !== true) assert.equal((await client.call({ id: 22, cmd: 'wait_for', args: { kind: 'element', windowId: '1:2', query: 'ok', timeoutMs: 200 } })).error?.code, 'accessibility_denied');
    else assert.equal((await client.call({ id: 23, cmd: 'wait_for', args: { kind: 'element', windowId: '1:2', query: 'ok', timeoutMs: 300 } })).result?.met, false);
    assert.equal((await client.call({ id: 24, cmd: 'status' })).ok, true, 'the helper still answers');
  });
});

test('macOS helper: status reports the state of the screen, and keep_awake takes then releases the assertion', { skip, timeout: 240_000 }, async () => {
  await withHelper(async (client, status) => {
    const screen = status.screen as Record<string, unknown>;
    assert.deepEqual(Object.keys(screen).sort(), ['asleep', 'locked', 'onConsole']);
    for (const value of Object.values(screen)) assert.equal(typeof value, 'boolean');
    assert.equal((await client.call({ id: 2, cmd: 'keep_awake', args: { on: true, ttlSeconds: 5 } })).result?.held, true);
    // Renewed, then released: the answer says whether the assertion is still held.
    assert.equal((await client.call({ id: 3, cmd: 'keep_awake', args: { on: true } })).result?.held, true);
    assert.equal((await client.call({ id: 4, cmd: 'keep_awake', args: { on: false } })).result?.held, false);
    assert.equal((await client.call({ id: 5, cmd: 'keep_awake', args: { on: false } })).result?.held, false, 'releasing twice is harmless');
    assert.equal((await client.call({ id: 6, cmd: 'keep_awake', args: { on: 'yes' } })).error?.code, 'invalid_args');
    assert.equal((await client.call({ id: 7, cmd: 'keep_awake', args: {} })).error?.code, 'invalid_args');
  });
});
