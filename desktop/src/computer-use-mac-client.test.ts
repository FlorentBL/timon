// The Node side of the macOS helper: its conditional installation, the socket client (start, reconnection,
// time limits, errors) against a fake helper, and the service routing every command through it, with the
// scripts as the fallback. Runs on every system: the fake helper is a Node socket server.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { MacHelperClient, MAC_HELPER_APP, ensureMacHelperToken, installMacHelper, macHelperPaths, macHelperSource, openCommand } from './computer-use-mac-helper.js';
import { MAC_HELPER_BUNDLE_ID, MacHelperError, MacHelperLost } from './computer-use-mac-port.js';
import { ComputerUseService, type ComputerUseDeps, type MacHelperControl } from './computer-use-service.js';
import { ComputerCommandError, parseComputerCommand } from './computer-use-protocol.js';
import type { SystemCommand } from './computer-use-input.js';

const scratch = (): string => mkdtempSync(join(tmpdir(), 'cu-mac-'));
/** A built helper bundle as build.sh lays it out, with this executable content. */
function fakeBundle(root: string, binary: string, plist = '<plist><dict><key>CFBundleIdentifier</key><string>com.timon.desktop.computer-use</string></dict></plist>'): string {
  const app = join(root, MAC_HELPER_APP);
  mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(join(app, 'Contents', 'MacOS', 'timon-computer-use'), binary, { mode: 0o755 });
  writeFileSync(join(app, 'Contents', 'Info.plist'), plist);
  return app;
}

// ── Installation ───────────────────────────────────────────────────────────

test('the helper is copied only when its executable or its Info.plist changed, and never half-copied', () => {
  const dir = scratch();
  const target = join(dir, 'home', 'computer-use', MAC_HELPER_APP);
  assert.equal(installMacHelper(join(dir, 'nowhere', MAC_HELPER_APP), target), 'absent');
  assert.equal(existsSync(target), false);

  const source = fakeBundle(join(dir, 'build'), 'v1');
  assert.equal(installMacHelper(source, target), 'installed');
  assert.equal(readFileSync(join(target, 'Contents', 'MacOS', 'timon-computer-use'), 'utf8'), 'v1');
  assert.equal(statSync(join(target, 'Contents', 'MacOS', 'timon-computer-use')).mode & 0o111, 0o111, 'still executable');

  // Untouched when equal: the same directory, and what macOS may have added inside it stays.
  const marker = join(target, 'Contents', 'granted-marker');
  writeFileSync(marker, 'x');
  const inode = statSync(target).ino;
  assert.equal(installMacHelper(source, target), 'unchanged');
  assert.equal(statSync(target).ino, inode);
  assert.ok(existsSync(marker));

  // A new Info.plist alone is a new helper.
  writeFileSync(join(source, 'Contents', 'Info.plist'), '<plist>v2</plist>');
  assert.equal(installMacHelper(source, target), 'installed');
  assert.equal(readFileSync(join(target, 'Contents', 'Info.plist'), 'utf8'), '<plist>v2</plist>');
  assert.ok(!existsSync(marker), 'replaced as a whole');
  // A new executable too, and no temporary copy is left beside it.
  writeFileSync(join(source, 'Contents', 'MacOS', 'timon-computer-use'), 'v3');
  assert.equal(installMacHelper(source, target), 'installed');
  assert.equal(readFileSync(join(target, 'Contents', 'MacOS', 'timon-computer-use'), 'utf8'), 'v3');
  assert.deepEqual(readdir(join(dir, 'home', 'computer-use')), [MAC_HELPER_APP]);
});

const readdir = (path: string): string[] => readdirSync(path).sort();

test('the source is the packaged resource, or the build folder of the sources in development', () => {
  assert.equal(macHelperSource({ packaged: true, resourcesPath: '/R', desktopRoot: '/D' }), join('/R', 'computer-use', MAC_HELPER_APP));
  assert.equal(macHelperSource({ packaged: false, resourcesPath: '/R', desktopRoot: '/D' }), join('/D', 'native', 'macos-computer-use', 'build', MAC_HELPER_APP));
});

test('the socket and the token live in a private folder of the home; the token file is 0600 and kept', () => {
  const home = scratch();
  const paths = macHelperPaths(home);
  assert.equal(paths.app, join(home, 'computer-use', MAC_HELPER_APP));
  assert.equal(statSync(dirname(paths.socket)).mode & 0o777, 0o700);
  assert.equal(dirname(paths.tokenFile), dirname(paths.socket));
  // The test scratch may itself be too deep for a socket: then the private temporary folder is used.
  const fits = Buffer.byteLength(join(home, 'computer-use', 'run', 'helper.sock')) <= 103;
  assert.equal(paths.socket.startsWith(join(home, 'computer-use', 'run')), fits);
  const token = ensureMacHelperToken(paths.tokenFile);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(statSync(paths.tokenFile).mode & 0o777, 0o600);
  assert.equal(ensureMacHelperToken(paths.tokenFile), token, 'a running helper keeps accepting it');
  chmodSync(paths.tokenFile, 0o644);
  assert.notEqual(ensureMacHelperToken(paths.tokenFile), token, 'a readable token is replaced');
  assert.equal(statSync(paths.tokenFile).mode & 0o777, 0o600);
  // A home too deep for a socket path gets a private temporary folder.
  const deep = join(home, 'x'.repeat(120));
  const far = macHelperPaths(deep);
  assert.ok(Buffer.byteLength(far.socket) <= 103);
  assert.equal(far.app, join(deep, 'computer-use', MAC_HELPER_APP));
});

test('the helper is started through LaunchServices, in the background, never as a child of Timon', () => {
  assert.deepEqual(openCommand('/h/Timon Computer Use.app', ['--socket', '/s']), { file: 'open', args: ['-g', '-n', '-a', '/h/Timon Computer Use.app', '--args', '--socket', '/s'] });
});

// ── A fake helper ──────────────────────────────────────────────────────────

type Handler = (args: Record<string, unknown>) => unknown;

/** The helper's wire protocol over a Unix socket: auth first, then one JSON line per request. */
class FakeHelper {
  readonly commands: Array<{ cmd: string; args: Record<string, unknown> }> = [];
  private server: Server | null = null;
  private sockets = new Set<Socket>();
  constructor(private readonly path: string, private readonly token: () => string, readonly handlers: Record<string, Handler> = {}) {}

  get running(): boolean { return this.server !== null; }

  async start(): Promise<void> {
    rmSync(this.path, { force: true });
    const server = createServer((socket) => this.serve(socket));
    await new Promise<void>((resolve) => server.listen(this.path, resolve));
    // A second helper takes the socket over, as `open -n` would: the first one stops serving.
    this.server?.close();
    this.server = server;
  }

  /** Dies: every connection drops and the socket file is removed, unless a newer helper already took it. */
  async kill(): Promise<void> {
    const server = this.server;
    this.server = null;
    for (const socket of this.sockets) socket.destroy();
    if (!server) return;
    server.close();
    if (this.server === null) rmSync(this.path, { force: true });
  }

  private serve(socket: Socket): void {
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => { /* a client that hung up */ });
    socket.setEncoding('utf8');
    let buffer = '';
    let authed = false;
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        const request = JSON.parse(line) as { id: unknown; cmd: string; token?: string; args?: Record<string, unknown> };
        const reply = (body: Record<string, unknown>) => socket.write(`${JSON.stringify({ id: request.id, ...body })}\n`);
        if (!authed) {
          if (request.cmd !== 'auth' || request.token !== this.token()) { reply({ ok: false, error: { code: 'unauthorized', message: 'no' } }); socket.end(); return; }
          authed = true;
          reply({ ok: true, result: { version: '0.1.14', protocol: 1, pid: 4242 } });
          continue;
        }
        this.commands.push({ cmd: request.cmd, args: request.args ?? {} });
        if (request.cmd === 'quit') { reply({ ok: true, result: { quitting: true } }); void this.kill(); return; }
        const handler = this.handlers[request.cmd];
        if (!handler) { reply({ ok: false, error: { code: 'unknown_command', message: request.cmd } }); continue; }
        const result = handler(request.args ?? {});
        if (result === 'hang') continue;
        if (result && typeof result === 'object' && 'error' in result) reply({ ok: false, error: (result as { error: unknown }).error });
        else reply({ ok: true, result });
      }
    });
  }
}

function harness(handlers: Record<string, Handler> = {}, options: { launchFails?: boolean; startTimeoutMs?: number } = {}) {
  const home = scratch();
  const paths = macHelperPaths(home);
  let token = '';
  const helper = new FakeHelper(paths.socket, () => token, handlers);
  const launches: string[][] = [];
  let now = 0;
  const client = new MacHelperClient({
    ...paths,
    launch: async (app, args) => {
      launches.push([app, ...args]);
      if (options.launchFails) throw new Error('LaunchServices said no');
      await helper.start();
    },
    startTimeoutMs: options.startTimeoutMs ?? 2000,
    requestTimeoutMs: 300,
    retryAfterMs: 30_000,
    now: () => now + Date.now(),
  });
  token = readFileSync(paths.tokenFile, 'utf8');
  return { client, helper, launches, paths, advance: (ms: number) => { now += ms; } };
}

// ── The client ─────────────────────────────────────────────────────────────

test('the first request starts the helper with its socket and token file, then reuses the connection', async (t) => {
  const { client, helper, launches, paths } = harness({ status: () => ({ accessibility: true, screenRecording: false }) });
  t.after(() => helper.kill());
  assert.deepEqual(await client.call('status'), { accessibility: true, screenRecording: false });
  assert.deepEqual(launches, [[paths.app, '--socket', paths.socket, '--token-file', paths.tokenFile, '--idle-timeout', '600']]);
  assert.deepEqual(client.info, { version: '0.1.14', protocol: 1, pid: 4242 });
  await client.call('status');
  assert.equal(launches.length, 1);
  await client.close();
  assert.equal(helper.commands.at(-1)?.cmd, 'quit', 'Timon closing quits the helper');
  assert.equal(await client.call('status'), null, 'a closed client answers nothing');
});

test('a helper already running is used as it is; one that went away is started again', async (t) => {
  const { client, helper, launches } = harness({ foreground: () => ({ name: 'Safari' }) });
  t.after(() => helper.kill());
  await helper.start();
  assert.deepEqual(await client.call('foreground'), { name: 'Safari' });
  assert.equal(launches.length, 0);
  await helper.kill();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(await client.call('foreground'), { name: 'Safari' });
  assert.equal(launches.length, 1);
});

test('requests go one at a time, in order', async (t) => {
  let n = 0;
  const { client, helper } = harness({ list_windows: () => ({ n: ++n }) });
  t.after(() => helper.kill());
  const answers = await Promise.all([client.call('list_windows'), client.call('list_windows'), client.call('list_windows')]);
  assert.deepEqual(answers, [{ n: 1 }, { n: 2 }, { n: 3 }]);
});

test('an error answer keeps its code and extra fields; an unanswered request is lost, then the helper reconnects', async (t) => {
  const { client, helper, launches } = harness({
    a11y_action: () => ({ error: { code: 'a11y_action_unsupported', message: 'no', actions: ['press'] } }),
    input: () => 'hang',
    status: () => ({ accessibility: true }),
  });
  t.after(() => helper.kill());
  await assert.rejects(client.call('a11y_action', { id: '1:2#0', action: 'focus' }),
    (e: unknown) => e instanceof MacHelperError && e.code === 'a11y_action_unsupported' && (e.details.actions as string[])[0] === 'press');
  await assert.rejects(client.call('input', { action: { kind: 'move', x: 1, y: 1 } }), (e: unknown) => e instanceof MacHelperLost && e.code === 'ETIMEDOUT' && e.killed);
  assert.deepEqual(await client.call('status'), { accessibility: true }, 'the next request opens a fresh connection');
  assert.equal(launches.length, 1, 'to the same helper: a timed-out connection does not fail the next one');
});

test('a helper that cannot start falls back to the scripts, and is not tried again for a while', async () => {
  const { client, launches, advance } = harness({}, { launchFails: true });
  assert.equal(await client.call('status'), null);
  assert.equal(await client.call('status'), null);
  assert.equal(launches.length, 1);
  advance(31_000);
  assert.equal(await client.call('status'), null);
  assert.equal(launches.length, 2);
});

test('restart quits the helper and starts a new one', async (t) => {
  const { client, helper, launches } = harness({ status: () => ({}) });
  t.after(() => helper.kill());
  await client.call('status');
  assert.equal(await client.restart(), true);
  assert.equal(launches.length, 2);
  assert.ok(helper.commands.some((c) => c.cmd === 'quit'));
});

// ── The service through the helper ─────────────────────────────────────────

const display = { width: 1440, height: 900, scaleFactor: 2 };
const FRONT = { bundle: 'com.apple.TextEdit', name: 'TextEdit', exe: 'TextEdit', title: 'Untitled', pid: 321 };
const WINDOWS = [{ id: '321:7', title: 'Untitled', app: 'TextEdit', bundle: 'com.apple.TextEdit', focused: true, bounds: { x: 100, y: 100, width: 600, height: 400 }, pid: 321 }];

/** A helper port that records each request; `answers` may return null (helper absent) or throw. */
function fakePort(answers: Record<string, Handler | null>, grants = { accessibility: true, screenRecording: true }) {
  const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
  let restarts = 0;
  const defaults: Record<string, Handler> = {
    status: () => ({ ...grants, version: '0.1.14', protocol: 1, pid: 4242 }),
    a11y_probe: () => ({ check: grants.accessibility ? 'ok' : 'missing' }),
    foreground: () => FRONT,
    window_at: () => ({ title: '' }),
    list_windows: () => ({ windows: WINDOWS }),
    request_permissions: () => ({ ...grants }),
  };
  const port: MacHelperControl & { calls: typeof calls; restarts: () => number } = {
    bundleId: MAC_HELPER_BUNDLE_ID,
    calls,
    restarts: () => restarts,
    async call(cmd, args) {
      calls.push({ cmd, args: args ?? {} });
      const handler = cmd in answers ? answers[cmd] : defaults[cmd];
      if (handler === null) return null;
      if (!handler) throw new Error(`unexpected ${cmd}`);
      return handler(args ?? {}) as Record<string, unknown>;
    },
    async restart() { restarts++; return true; },
  };
  return port;
}

function service(port: MacHelperControl, overrides: Partial<ComputerUseDeps> = {}) {
  const scripts: SystemCommand[] = [];
  const svc = new ComputerUseService({
    platform: 'darwin', env: {},
    display: () => display,
    cursor: () => ({ x: 0, y: 0 }),
    capture: async () => { scripts.push({ file: 'electron-capture', args: [] }); return Buffer.from([0x89, 0x50]); },
    screenPermission: () => 'granted',
    sleep: async () => {},
    activeMs: 30,
    ownPids: () => [111, 112],
    overlayWindows: () => [9001],
    macHelper: port,
    ...overrides,
    exec: async (command) => { scripts.push(command); return (overrides.exec ?? (async () => ({ stdout: 'true' })))(command); },
  });
  const run = (command: string, args?: unknown, actor: 'agent' | 'human' = 'agent') => svc.handle(actor, parseComputerCommand(command, args), ['TextEdit']);
  return { svc, run, scripts };
}

const osascript = (commands: SystemCommand[]): SystemCommand[] => commands.filter((c) => c.file === 'osascript');

test('status reads the helper\'s grants and names it; no script runs', async () => {
  const port = fakePort({});
  const { run, scripts } = service(port);
  const status = await run('status') as Record<string, unknown>;
  assert.equal(status.available, true);
  assert.deepEqual(status.checks, { desktop: 'ok', inputTool: 'ok', accessibility: 'ok', screen: 'ok', a11y: 'ok' });
  assert.deepEqual(status.helper, { name: 'Timon Computer Use', version: '0.1.14' });
  assert.equal(status.needsRestart, false);
  assert.deepEqual(osascript(scripts), []);
  const missing = service(fakePort({}, { accessibility: false, screenRecording: false }));
  const refused = await missing.run('status') as { reason: string; checks: Record<string, string> };
  assert.equal(refused.reason, 'permission-screen');
  assert.equal(refused.checks.accessibility, 'missing');
});

test('every agent command goes through the helper, with the allowed applications and the Timon guards as before', async () => {
  const port = fakePort({
    screenshot: () => ({ mimeType: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 1]).toString('base64'), width: 720, height: 450 }),
    input: () => ({ steps: 3 }),
    focus_window: () => ({ state: 'raised' }),
    a11y_tree: () => ({ windowId: '321:7', truncated: false, nodes: [
      { id: '321:7#0', path: '0', role: 'AXWindow', sub: 'AXStandardWindow', name: 'Untitled', value: '', enabled: true, actions: [] },
      { id: '321:7#0.0', path: '0.0', role: 'AXButton', sub: 'AXCloseButton', name: 'Close', value: '', enabled: true, actions: ['press'], bounds: { x: 110, y: 110, width: 10, height: 10 } },
    ] }),
    a11y_action: () => ({}),
  });
  const { run, scripts } = service(port);
  const shot = await run('screenshot', { maxWidth: 720 }) as { mimeType: string; width: number };
  assert.deepEqual([shot.mimeType, shot.width], ['image/jpeg', 720]);
  const capture = port.calls.find((c) => c.cmd === 'screenshot')!;
  assert.equal(capture.args.maxWidth, 720);
  assert.deepEqual([...(capture.args.excludePids as number[])].sort(), [111, 112, process.pid].sort(), 'Timon\'s own processes are left out of the picture');
  assert.deepEqual(capture.args.excludeWindows, [9001], 'and its overlay windows by number');
  await run('screenshot', { windowId: 'front' });
  assert.equal(port.calls.filter((c) => c.cmd === 'screenshot').at(-1)!.args.windowId, '321:7');

  port.calls.length = 0;
  await run('click', { x: 360, y: 225 });
  assert.deepEqual(port.calls.map((c) => c.cmd).filter((cmd) => cmd !== 'status' && cmd !== 'a11y_probe' && cmd !== 'keep_awake'), ['foreground', 'window_at', 'input']);
  const input = port.calls.find((c) => c.cmd === 'input')!.args as { action: Record<string, unknown> };
  assert.equal(input.action.kind, 'click');
  assert.equal(input.action.button, 'left');
  await run('type', { text: 'secret' });
  assert.deepEqual(port.calls.filter((c) => c.cmd === 'input').at(-1)!.args, { action: { kind: 'type', text: 'secret' } });
  await run('key', { keys: 'cmd+a' });
  await assert.rejects(run('key', { keys: 'cmd+nope' }), (e: ComputerCommandError) => e.code === 'invalid_command', 'a bad key keeps its own refusal');

  assert.deepEqual(await run('list_windows'), [{ id: '321:7', title: 'Untitled', app: 'TextEdit', focused: true }]);
  assert.deepEqual(await run('focus_window', { id: '321:7' }), { focused: true });
  const tree = await run('a11y_tree', {}) as { nodes: Array<{ role: string }> };
  assert.deepEqual(tree.nodes.map((n) => n.role), ['window', 'button'], 'the raw AX roles are mapped on the Node side');
  assert.deepEqual(await run('a11y_action', { id: '321:7#0.0', action: 'press' }), { ok: true });
  assert.deepEqual(port.calls.filter((c) => c.cmd === 'a11y_action').at(-1)!.args, { id: '321:7#0.0', action: 'press' });

  assert.deepEqual(osascript(scripts), [], 'no osascript while the helper answers');
  assert.ok(!scripts.some((c) => c.file === 'electron-capture'), 'nor Electron\'s capture');
});

test('the helper\'s refusals keep the service\'s error codes', async () => {
  const port = fakePort({
    foreground: () => ({ ...FRONT, name: 'Timon', bundle: 'com.timon.desktop', title: 'Timon beta - Agentic Workstation', pid: 111 }),
  });
  const { run } = service(port);
  await assert.rejects(run('click', { x: 1, y: 1 }), (e: ComputerCommandError) => e.code === 'computer_timon_page');

  const stale = fakePort({ a11y_tree: () => { throw new MacHelperError('a11y_element_stale', 'gone'); } });
  await assert.rejects(service(stale).run('a11y_tree', {}), (e: ComputerCommandError) => e.code === 'a11y_element_stale');
  const big = fakePort({ a11y_tree: () => { throw new MacHelperError('a11y_tree_too_large', 'big'); } });
  await assert.rejects(service(big).run('a11y_tree', {}), (e: ComputerCommandError) => e.code === 'a11y_tree_too_large');
  const unsupported = fakePort({ a11y_action: () => { throw new MacHelperError('a11y_action_unsupported', 'no', { actions: ['press'] }); } });
  await assert.rejects(service(unsupported).run('a11y_action', { id: '321:7#0.0', action: 'expand' }),
    (e: ComputerCommandError) => e.code === 'a11y_action_unsupported' && /press/.test(e.message));
  const dropped = fakePort({ input: () => { throw new MacHelperError('accessibility_denied', 'no'); } });
  await assert.rejects(service(dropped).run('move', { x: 1, y: 1 }), (e: ComputerCommandError) => e.code === 'input_failed');
  const blind = fakePort({ screenshot: () => { throw new MacHelperError('screen_recording_denied', 'no'); } });
  await assert.rejects(service(blind).run('screenshot', {}), (e: ComputerCommandError) => e.code === 'computer_unavailable' && /permission-screen/.test(e.message));
  const gone = fakePort({ focus_window: () => { throw new MacHelperError('window_not_found', 'no'); } });
  assert.deepEqual(await service(gone).run('focus_window', { id: '321:7' }), { focused: false });
});

test('without the helper the scripts run, exactly as before', async () => {
  const absent = fakePort({ status: null, a11y_probe: null, foreground: null, window_at: null, list_windows: null, input: null, screenshot: null });
  const { run, scripts } = service(absent, {
    exec: async (command) => {
      const script = command.args[3] ?? '';
      if (script.includes('frontmostApplication') && !script.includes('CGWindowList')) return { stdout: JSON.stringify(FRONT) };
      if (script.includes('kCGWindowAlpha')) return { stdout: JSON.stringify({ title: '' }) };
      return { stdout: 'true' };
    },
  });
  const status = await run('status') as Record<string, unknown>;
  assert.equal(status.helper, undefined);
  await run('screenshot', {});
  await run('click', { x: 1, y: 1 });
  const ran = osascript(scripts).length;
  assert.ok(ran >= 4, `the trust check, the front window, the window under the point and the input ran as scripts (${ran})`);
  assert.ok(scripts.some((c) => c.file === 'electron-capture'));
});

test('request_permissions asks the helper first, then opens Settings; a grant still missing restarts the helper and reads as stale', async () => {
  const opened: string[] = [];
  let clock = 1_000_000;
  const port = fakePort({}, { accessibility: false, screenRecording: true });
  const { run } = service(port, { now: () => clock, openSettings: async (reason) => { opened.push(reason); } });
  await assert.rejects(run('request_permissions'), (e: ComputerCommandError) => e.code === 'forbidden');
  const first = await run('request_permissions', undefined, 'human') as { requested: string[]; staleGrant: boolean };
  assert.deepEqual(first.requested, ['permission-accessibility']);
  assert.equal(port.calls.filter((c) => c.cmd === 'request_permissions').length, 1);
  assert.deepEqual(opened, []);
  assert.equal(first.staleGrant, false);
  await run('request_permissions', undefined, 'human');
  assert.deepEqual(opened, ['permission-accessibility'], 'macOS prompts once: the second ask opens the pane');
  // Later, still missing: the helper is started again, and the card offers the repair.
  clock += 25_000;
  const later = await run('status', undefined, 'human') as { staleGrant: boolean };
  assert.equal(port.restarts(), 1);
  assert.equal(later.staleGrant, true);
});

test('repair_permissions is a person\'s: it resets both grants of the helper, restarts it and asks again', async () => {
  const port = fakePort({}, { accessibility: false, screenRecording: false });
  const { run, scripts } = service(port);
  await assert.rejects(run('repair_permissions'), (e: ComputerCommandError) => e.code === 'forbidden' && e.statusCode === 403);
  assert.equal(scripts.filter((c) => c.file === 'tccutil').length, 0, 'an agent runs nothing');
  const answer = await run('repair_permissions', undefined, 'human') as { repaired: boolean };
  assert.equal(answer.repaired, true);
  assert.deepEqual(scripts.filter((c) => c.file === 'tccutil').map((c) => c.args), [
    ['reset', 'Accessibility', MAC_HELPER_BUNDLE_ID],
    ['reset', 'ScreenCapture', MAC_HELPER_BUNDLE_ID],
  ]);
  assert.equal(port.restarts(), 1);
  assert.ok(port.calls.some((c) => c.cmd === 'request_permissions'));
  // reset_permission now clears the helper's entry, not Timon's.
  await run('reset_permission', { kind: 'screen' }, 'human');
  assert.deepEqual(scripts.filter((c) => c.file === 'tccutil').at(-1)!.args, ['reset', 'ScreenCapture', MAC_HELPER_BUNDLE_ID]);
});

test('repair_permissions without the helper resets this app\'s own entries; elsewhere it is refused; a failing tccutil says so', async () => {
  const absent = fakePort({ status: null, a11y_probe: null });
  const asked: string[] = [];
  const { run, scripts } = service(absent, { bundleId: () => 'com.timon.desktop', requestPermission: async (reason) => { asked.push(reason); } });
  await run('repair_permissions', undefined, 'human');
  assert.deepEqual(scripts.filter((c) => c.file === 'tccutil').map((c) => c.args[2]), ['com.timon.desktop', 'com.timon.desktop']);
  assert.deepEqual(asked, ['permission-accessibility', 'permission-screen']);
  const linux = new ComputerUseService({
    platform: 'linux', env: { DISPLAY: ':0' }, exec: async () => ({ stdout: '' }), display: () => display, cursor: () => ({ x: 0, y: 0 }),
    capture: async () => null, screenPermission: () => 'granted',
  });
  await assert.rejects(linux.handle('human', parseComputerCommand('repair_permissions', undefined)), (e: ComputerCommandError) => e.statusCode === 501);
  const failing = service(fakePort({}), { exec: async (command) => { if (command.file === 'tccutil') throw new Error('denied'); return { stdout: 'true' }; } });
  await assert.rejects(failing.run('repair_permissions', undefined, 'human'), (e: ComputerCommandError) => e.code === 'reset_failed');
});

test('end to end: the service, the real client and a fake helper socket', async (t) => {
  const { client, helper, launches } = harness({
    status: () => ({ accessibility: true, screenRecording: true, version: '0.1.14' }),
    a11y_probe: () => ({ check: 'ok' }),
    foreground: () => FRONT,
    window_at: () => ({ title: '' }),
    input: () => ({ steps: 1 }),
  });
  t.after(() => helper.kill());
  const scripts: SystemCommand[] = [];
  const svc = new ComputerUseService({
    platform: 'darwin', env: {}, display: () => display, cursor: () => ({ x: 0, y: 0 }), capture: async () => null, screenPermission: () => 'denied',
    sleep: async () => {}, activeMs: 30, macHelper: client, exec: async (command) => { scripts.push(command); return { stdout: '' }; },
  });
  await svc.handle('agent', parseComputerCommand('move', { x: 5, y: 5 }), ['TextEdit']);
  assert.equal(launches.length, 1);
  assert.deepEqual(helper.commands.map((c) => c.cmd), ['status', 'a11y_probe', 'status', 'keep_awake', 'foreground', 'window_at', 'input']);
  assert.deepEqual(scripts, []);
  await client.close();
});
