// Cua Driver connection, against a fake Cua: a scripted CLI and a scripted daemon. No real driver runs.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CuaClient, CuaError, cuaBinaryCandidates, cuaSessionLabel, cuaSocketPath, cuaVersionAtLeast, findCuaDriver,
  parseCuaVersion, parseReply, parseCuaPermissions, cuaAppBundle, realCuaDeps, type CuaDeps,
} from './computer-use-cua.js';

const BIN = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
const ok = (structuredContent: unknown, text = 'ok') => JSON.stringify({ ok: true, result: { content: [{ type: 'text', text }], structuredContent } });

/** A scripted Cua: records every CLI run, daemon start and tool call; `alive` is whether the socket answers. */
function fakeCua(options: { version?: string; telemetry?: 'disabled' | 'enabled'; alive?: boolean; startsDaemon?: boolean; platform?: NodeJS.Platform; installed?: boolean; tool?: (name: string, args: Record<string, unknown>) => string | Error; launches?: boolean; owner?: string } = {}) {
  const state = { alive: options.alive ?? true, telemetry: options.telemetry ?? 'disabled', runs: [] as string[], starts: [] as string[][], launches: [] as string[][], dirs: [] as string[], calls: [] as Array<{ name: string; args: Record<string, unknown> }> };
  const deps: CuaDeps = {
    environment: { platform: options.platform ?? 'darwin', home: '/Users/x', env: {}, exists: (p) => (options.installed ?? true) && p === BIN },
    run: async (_bin, args) => {
      state.runs.push(args.join(' '));
      if (args[0] === '--version') return { code: 0, stdout: `cua-driver ${options.version ?? '0.73.7'}\n` };
      if (args[0] === 'telemetry' && args[1] === 'disable') { state.telemetry = 'disabled'; return { code: 0, stdout: '' }; }
      if (args[0] === 'permissions') return { code: 0, stdout: JSON.stringify({ accessibility: true, screen_recording: true, daemon_running: true, source: { responsible_bundle_id: options.owner ?? 'com.trycua.driver' } }) };
      if (args[0] === 'telemetry') return { code: 0, stdout: `Telemetry: ${state.telemetry} (source: persisted)` };
      return { code: 0, stdout: '' };
    },
    startDaemon: (_bin, args) => { state.starts.push(args); if (options.startsDaemon ?? true) state.alive = true; },
    launchApp: async (app, args) => { state.launches.push([app, ...args]); if ((options.launches ?? true) && (options.startsDaemon ?? true)) state.alive = true; return options.launches ?? true; },
    ensurePrivateDir: (dir) => { state.dirs.push(dir); },
    request: async (_endpoint, line) => {
      const { name, args } = JSON.parse(line) as { name: string; args: Record<string, unknown> };
      if (!state.alive) throw new CuaError('daemon_lost', 'Cua Driver is not reachable: connect ECONNREFUSED');
      state.calls.push({ name, args });
      const out = options.tool?.(name, args) ?? ok({ width: 1728, height: 1117 });
      if (out instanceof Error) throw out;
      return out;
    },
    sleep: async () => {},
  };
  return { deps, state };
}

test('finds the driver where each official installer puts it', () => {
  const env = { home: '/Users/x', env: {} as NodeJS.ProcessEnv };
  assert.deepEqual(cuaBinaryCandidates({ platform: 'darwin', ...env }).slice(0, 1), [BIN]);
  assert.ok(cuaBinaryCandidates({ platform: 'darwin', ...env }).includes('/Users/x/.local/bin/cua-driver'));
  assert.equal(cuaBinaryCandidates({ platform: 'win32', home: 'C:\\Users\\x', env: { LOCALAPPDATA: 'C:\\L' } })[0], join('C:\\L', 'Programs', 'Cua', 'cua-driver', 'bin', 'cua-driver.exe'));
  const win = cuaBinaryCandidates({ platform: 'win32', home: 'C:\\Users\\x', env: { LOCALAPPDATA: 'C:\\L', CUA_DRIVER_RS_INSTALL_DIR: 'C:\\Tools\\cua' } });
  assert.ok(win.includes(join('C:\\Tools\\cua', 'bin', 'cua-driver.exe')) && win.includes(join('C:\\Tools\\cua', 'cua-driver.exe')), 'a custom install folder is searched');
  assert.ok(win.includes(join('C:\\L', 'Programs', 'trycua', 'cua-driver-rs', 'bin', 'cua-driver.exe')), 'the legacy layout is kept');
  assert.equal(win[0], join('C:\\Tools\\cua', 'cua-driver.exe'), 'the installer puts the program straight in the folder it is given');
  const blank = cuaBinaryCandidates({ platform: 'win32', home: 'C:\\Users\\x', env: { LOCALAPPDATA: 'C:\\L', CUA_DRIVER_RS_INSTALL_DIR: '  ' } });
  assert.deepEqual(blank, cuaBinaryCandidates({ platform: 'win32', home: 'C:\\Users\\x', env: { LOCALAPPDATA: 'C:\\L' } }), 'a blank folder adds nothing');
  // Behind the junction: the package folder of the per-user install, at its default and where CUA_DRIVER_RS_HOME moves it.
  assert.ok(blank.includes(join('C:\\Users\\x', '.cua-driver', 'packages', 'current', 'cua-driver.exe')), 'the package the junction points at');
  assert.ok(blank.includes(join('C:\\Users\\x', '.cua-driver-rs', 'packages', 'current', 'cua-driver.exe')), 'the pre-0.2.14 package folder');
  assert.ok(cuaBinaryCandidates({ platform: 'win32', home: 'C:\\Users\\x', env: { LOCALAPPDATA: 'C:\\L', CUA_DRIVER_RS_HOME: 'D:\\cua' } }).includes(join('D:\\cua', 'packages', 'current', 'cua-driver.exe')));
  assert.ok(cuaBinaryCandidates({ platform: 'win32', home: 'C:\\Users\\x', env: { USERPROFILE: 'D:\\Profiles\\x' } }).includes(join('D:\\Profiles\\x', '.cua-driver', 'packages', 'current', 'cua-driver.exe')), 'USERPROFILE wins over the home Node reports');
  assert.ok(cuaBinaryCandidates({ platform: 'win32', home: 'C:\\Users\\x', env: {} }).includes(join('C:\\Users\\x', 'AppData', 'Local', 'Programs', 'Cua', 'cua-driver', 'bin', 'cua-driver.exe')), 'no LOCALAPPDATA: the default under the home');
  assert.ok(cuaBinaryCandidates({ platform: 'linux', ...env }).includes('/Users/x/.local/bin/cua-driver'));
  assert.equal(cuaBinaryCandidates({ platform: 'linux', home: '/h', env: { TIMON_CUA_DRIVER: '/opt/cua' } })[0], '/opt/cua');
  assert.equal(findCuaDriver(fakeCua({ installed: false }).deps.environment), null);
  assert.equal(findCuaDriver(fakeCua().deps.environment), BIN);
});

test('reuses the macOS default socket, picks its own elsewhere', () => {
  assert.deepEqual(cuaSocketPath({ platform: 'darwin', home: '/Users/x', env: {} }), { path: '/Users/x/Library/Caches/cua-driver/cua-driver.sock', explicit: false });
  assert.equal(cuaSocketPath({ platform: 'win32', home: 'C:\\', env: {} }).explicit, true);
  assert.equal(cuaSocketPath({ platform: 'linux', home: '/h', env: { XDG_RUNTIME_DIR: '/run/user/1' } }).path, '/run/user/1/timon-cua-driver.sock');
  // No runtime directory: a private folder under the Timon home, never the shared /tmp.
  const bare = cuaSocketPath({ platform: 'linux', home: '/h', env: {} });
  assert.equal(bare.path, '/h/.timon/cua/timon-cua-driver.sock');
  assert.equal(bare.privateDir, '/h/.timon/cua');
  assert.equal(cuaSocketPath({ platform: 'linux', home: '/h', env: { TIMON_HOME: '/t' } }).privateDir, '/t/cua');
  assert.equal(cuaSocketPath({ platform: 'win32', home: 'C:\\', env: { USERNAME: 'a b' } }).path, '\\\\.\\pipe\\timon-cua-driver-ab');
});

test('compares versions', () => {
  assert.deepEqual(parseCuaVersion('cua-driver 0.73.7\n'), [0, 73, 7]);
  assert.equal(parseCuaVersion('nothing'), null);
  assert.equal(cuaVersionAtLeast([0, 73, 7], '0.73.7'), true);
  assert.equal(cuaVersionAtLeast([0, 74, 0], '0.73.7'), true);
  assert.equal(cuaVersionAtLeast([0, 72, 99], '0.73.7'), false);
  assert.equal(cuaVersionAtLeast([1, 0, 0], '0.73.7'), true);
});

test('absent driver is a typed error with an install hint', async () => {
  const client = new CuaClient(fakeCua({ installed: false }).deps);
  await assert.rejects(client.call('list_apps'), (e: CuaError) => e.code === 'absent' && /Install/.test(e.detail.hint ?? ''));
});

test('absent driver names every path searched and the setup card, never a repository to install from', async () => {
  const { deps } = fakeCua({ installed: false });
  await assert.rejects(new CuaClient(deps).call('list_apps'), (e: CuaError) => {
    assert.deepEqual(e.detail.searched, cuaBinaryCandidates(deps.environment));
    assert.match(e.detail.hint ?? '', /"Install Cua Driver" on the Computer use setup card/);
    assert.doesNotMatch(e.detail.hint ?? '', /github\.com/);
    return true;
  });
});

test('too old a driver is refused before any tool runs', async () => {
  const { deps, state } = fakeCua({ version: '0.70.0' });
  await assert.rejects(new CuaClient(deps).call('list_apps'), (e: CuaError) => e.code === 'version');
  assert.equal(state.calls.length, 0);
});

test('forces telemetry off when it is on, and leaves it alone when already off', async () => {
  const on = fakeCua({ telemetry: 'enabled' });
  await new CuaClient(on.deps).call('get_screen_size');
  assert.ok(on.state.runs.includes('telemetry disable'));
  const off = fakeCua({ telemetry: 'disabled' });
  await new CuaClient(off.deps).call('get_screen_size');
  assert.ok(!off.state.runs.includes('telemetry disable'));
});

test('a telemetry that stays on makes the driver unusable', async () => {
  const { deps } = fakeCua({ telemetry: 'enabled' });
  const run = deps.run;
  deps.run = async (b, a, t) => (a[0] === 'telemetry' && a[1] === 'disable' ? { code: 0, stdout: '' } : run(b, a, t));
  await assert.rejects(new CuaClient(deps).call('list_apps'), (e: CuaError) => e.code === 'refused' && e.detail.refusal === 'telemetry_on');
});

test('reuses a running daemon and starts one when none answers', async () => {
  const running = fakeCua({ alive: true });
  await new CuaClient(running.deps).call('list_apps');
  assert.equal(running.state.starts.length, 0);

  // macOS: through LaunchServices (the app), not as Timon's child, so the grants stay Cua Driver's.
  const cold = fakeCua({ alive: false });
  await new CuaClient(cold.deps).call('list_apps');
  assert.deepEqual(cold.state.launches, [['/Applications/CuaDriver.app', 'serve']]);
  assert.equal(cold.state.starts.length, 0);

  // Last resort: `open` refused, so the binary is started directly.
  const refused = fakeCua({ alive: false, launches: false });
  await new CuaClient(refused.deps).call('list_apps');
  assert.deepEqual(refused.state.starts, [['serve']]);

  const linux = fakeCua({ alive: false, platform: 'linux' });
  linux.deps.environment.exists = (p) => p === '/Users/x/.local/bin/cua-driver';
  await new CuaClient(linux.deps).call('list_apps');
  assert.equal(linux.state.starts[0][0], 'serve');
  assert.equal(linux.state.starts[0][1], '--socket');
  assert.equal(linux.state.launches.length, 0, 'LaunchServices is macOS only');
  assert.deepEqual(linux.state.dirs, ['/Users/x/.timon/cua'], 'the socket folder is created private');
});

test('a daemon that never comes up is daemon_lost', async () => {
  const { deps } = fakeCua({ alive: false, startsDaemon: false });
  await assert.rejects(new CuaClient(deps, { startTimeoutMs: 20 }).call('list_apps'), (e: CuaError) => e.code === 'daemon_lost');
});

test('restarts the daemon once when the connection is refused, but not on a lost connection', async () => {
  const f = fakeCua();
  const client = new CuaClient(f.deps);
  await client.call('list_apps');
  f.state.alive = false; // the daemon died between two calls
  await client.call('list_apps');
  assert.equal(f.state.starts.length + f.state.launches.length, 1);

  const lost = fakeCua({ tool: (name) => (name === 'click' ? new CuaError('daemon_lost', 'Cua Driver closed the connection without answering.') : ok({})) });
  await assert.rejects(new CuaClient(lost.deps).call('click', { pid: 1 }), (e: CuaError) => e.code === 'daemon_lost');
  assert.equal(lost.state.calls.filter((c) => c.name === 'click').length, 1, 'a click that may have happened is not replayed');
});

test('a timeout is reported as such', async () => {
  const { deps } = fakeCua({ tool: (name) => (name === 'click' ? new CuaError('timeout', 'slow') : ok({})) });
  await assert.rejects(new CuaClient(deps).call('click', {}), (e: CuaError) => e.code === 'timeout');
});

test('refusals carry the driver code, the hint and the degraded reason', () => {
  const refused = JSON.stringify({ ok: true, result: { content: [{ type: 'text', text: 'no window' }], isError: true, structuredContent: { status: 'refused', refusal: { code: 'session_ended', message: 'gone' } } } });
  assert.throws(() => parseReply('click', refused), (e: CuaError) => e.code === 'refused' && e.detail.refusal === 'session_ended' && e.message === 'gone');
  const degraded = JSON.stringify({ ok: true, result: { content: [], isError: true, structuredContent: { effect: 'refused', code: 'delivery_degraded', degraded_reason: 'screen_locked', hint: 'Unlock it.' } } });
  assert.throws(() => parseReply('click', degraded), (e: CuaError) => e.detail.refusal === 'delivery_degraded' && e.detail.degradedReason === 'screen_locked' && e.detail.hint === 'Unlock it.');
  assert.throws(() => parseReply('x', 'not json'), (e: CuaError) => e.code === 'protocol');
  assert.throws(() => parseReply('x', JSON.stringify({ ok: false, error: 'Unknown method: x' })), (e: CuaError) => e.code === 'protocol' && /Unknown method/.test(e.message));
});

test('reads text, structured data and images from a reply', () => {
  const line = JSON.stringify({ ok: true, result: { content: [{ type: 'text', text: 'hi' }, { type: 'image', data: 'AAAA', mimeType: 'image/png' }], structuredContent: { snapshot_id: 's1' } } });
  const r = parseReply('get_window_state', line);
  assert.equal(r.text, 'hi');
  assert.equal(r.data?.snapshot_id, 's1');
  assert.deepEqual(r.images, [{ data: 'AAAA', mimeType: 'image/png' }]);
});

test('a mission uses ONE session label for reading and acting, and ends it once', async () => {
  const f = fakeCua();
  const session = new CuaClient(f.deps).session('mission/42 abc');
  assert.equal(session.label, 'Timon');
  await session.call('get_window_state', { pid: 1, window_id: 2 });
  await session.call('click', { pid: 1, window_id: 2, element_token: 't' });
  const labels = f.state.calls.filter((c) => c.name !== 'get_screen_size').map((c) => c.args.session);
  assert.deepEqual(labels, [session.label, session.label]);
  await session.end();
  await session.end();
  assert.equal(f.state.calls.filter((c) => c.name === 'end_session').length, 1);
  await assert.rejects(session.call('click', {}), (e: CuaError) => e.detail.refusal === 'session_ended');
});

test('live sessions of one agent are numbered, and a label is freed when its session ends', async () => {
  const client = new CuaClient(fakeCua().deps);
  const a = client.session('m1', 'timon-src.coder');
  const b = client.session('m2', 'timon-src.coder');
  const c = client.session('m3', 'timon-src.coder');
  assert.deepEqual([a.label, b.label, c.label], ['timon-src.coder', 'timon-src.coder 2', 'timon-src.coder 3']);
  await b.end();
  assert.equal(client.session('m4', 'timon-src.coder').label, 'timon-src.coder 2');
  await a.end();
  assert.equal(client.session('m5', 'timon-src.coder').label, 'timon-src.coder');
});

test('a label ended by an earlier mission is started again, and the refused call replayed once', async () => {
  const ended = new Set<string>();
  const f = fakeCua({
    tool: (name, args) => {
      const label = String(args.session);
      if (name === 'end_session') { ended.add(label); return ok({}); }
      if (name === 'start_session') { ended.delete(label); return ok({}); }
      if (ended.has(label)) return JSON.stringify({ ok: true, result: { content: [{ type: 'text', text: `session '${label}' has ended` }], isError: true, structuredContent: { status: 'refused', refusal: { code: 'session_ended', message: `session '${label}' has ended` } } } });
      return ok({ done: name });
    },
  });
  const client = new CuaClient(f.deps);
  const first = client.session('m1', 'bot');
  await first.call('click', { pid: 1 });
  await first.end();

  const second = client.session('m2', 'bot');
  assert.equal(second.label, first.label);
  const r = await second.call('click', { pid: 1 });
  assert.equal(r.data?.done, 'click');
  const names = f.state.calls.filter((c) => c.name !== 'get_screen_size').map((c) => c.name);
  assert.deepEqual(names, ['click', 'end_session', 'click', 'start_session', 'click']);
  await second.call('click', { pid: 1 });
  assert.equal(f.state.calls.filter((c) => c.name === 'start_session').length, 1, 'reopened only once');
});

test('end() never throws when the daemon is gone', async () => {
  const f = fakeCua();
  const session = new CuaClient(f.deps).session('m1');
  await session.call('list_apps');
  f.deps.request = async () => { throw new CuaError('daemon_lost', 'gone'); };
  await session.end();
});

test('the real socket transport speaks one JSON line per request, and times out', { skip: process.platform === 'win32' }, async () => {
  // The runner's per-file scratch can exceed sun_path once the socket name is appended.
  const dir = mkdtempSync(join(process.env.TIMON_TEST_REAL_TMPDIR ?? tmpdir(), 'cu-'));
  const path = join(dir, 'cua.sock');
  const server = createServer((c) => {
    c.setEncoding('utf8');
    c.on('data', (d: string) => {
      const req = JSON.parse(d.trim()) as { name: string };
      if (req.name === 'slow') return; // never answers
      c.write(ok({ echoed: req.name }) + '\n');
    });
  });
  await new Promise<void>((r) => server.listen(path, r));
  try {
    const { request } = realCuaDeps();
    const reply = parseReply('ping', await request(path, JSON.stringify({ method: 'call', name: 'ping', args: {} }), 2000));
    assert.equal(reply.data?.echoed, 'ping');
    await assert.rejects(request(path, JSON.stringify({ method: 'call', name: 'slow', args: {} }), 100), (e: CuaError) => e.code === 'timeout');
    await assert.rejects(request(join(dir, 'missing.sock'), '{}', 500), (e: CuaError) => e.code === 'daemon_lost' && /ENOENT|ECONNREFUSED/.test(e.message));
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses a daemon whose macOS grants belong to another app', async () => {
  await assert.rejects(new CuaClient(fakeCua({ owner: 'com.timon.app' }).deps).call('list_apps'), (e: CuaError) => e.code === 'refused' && e.detail.refusal === 'permission_owner');
  await new CuaClient(fakeCua({ owner: 'com.trycua.driver' }).deps).call('list_apps');
});

test('reads the permissions status', () => {
  const ok = parseCuaPermissions(JSON.stringify({ accessibility: true, screen_recording: false, daemon_running: true, source: { responsible_bundle_id: 'com.trycua.driver' } }));
  assert.deepEqual(ok, { accessibility: true, screenRecording: false, daemonRunning: true, owner: 'cua' });
  assert.equal(parseCuaPermissions(JSON.stringify({ accessibility: true, source: { responsible_bundle_id: 'com.apple.Terminal' } }))?.owner, 'other');
  assert.equal(parseCuaPermissions('nope'), null);
  assert.equal(cuaAppBundle('/Applications/CuaDriver.app/Contents/MacOS/cua-driver'), '/Applications/CuaDriver.app');
  assert.equal(cuaAppBundle('/Users/x/.local/bin/cua-driver'), null);
});
