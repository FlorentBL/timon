/**
 * Autonomous agents in Chrome: every refusal first (anonymous, wrong credential, mode off, pause), then the
 * paths that must pass (routing to the profile, the remembered choice, no silent fallback, the deadline).
 * Witness server on 127.0.0.1:0, never :3000.
 */
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const HOME = mkdtempSync(join(tmpdir(), 'timon-chrome-auto-'));
process.env.TIMON_HOME = HOME;
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
writeFileSync(join(HOME, 'timon.config.json'), JSON.stringify({ version: 1, authThrottle: { maxAttempts: 50, windowMs: 60_000, lockoutMs: 150, maxLockoutMs: 300 } }));

await import('../../../tests/helpers/paid-license.js');
const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { registerChromeExtensionRoutes } = await import('./routes.js');
const { registerAutonomousRoutes } = await import('./autonomous-routes.js');
const { registerPairingRoutes } = await import('./pairing-routes.js');
const auto = await import('../../chrome-extension/autonomous.js');
const { dbApi, db } = await import('../../db.js');
const { hashSessionToken, SESSION_COOKIE } = await import('../../users/session.js');

const TOKEN = 'witness-daemon-token';
const PASSWORD = 'super-secret';
const EXT = 'a'.repeat(32);
const OTHER_EXT = 'b'.repeat(32);
const EXT_ORIGIN = `chrome-extension://${EXT}`;

const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerChromeExtensionRoutes(app, { synthesize: null });
registerAutonomousRoutes(app);
// The inventory routes read the browsers of this machine: a fake home, never the real one.
registerPairingRoutes(app, {
  ctx: { platform: 'darwin', home: '/fake', env: {} },
  io: { detected: () => false, readFile: () => null, writeFile: () => {}, removeFile: () => {}, regGet: async () => null, regSet: async () => {}, regDelete: async () => {} },
});
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address() as AddressInfo;
assert.notEqual(port, 3000, 'the witness must not take the production port');
const base = `http://127.0.0.1:${port}`;
test.after(() => { server.close(); });

async function call(method: string, path: string, opts: { body?: unknown; cookie?: string; bearer?: string; origin?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = `${SESSION_COOKIE}=${encodeURIComponent(opts.cookie)}`;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  if (opts.origin) headers.origin = opts.origin;
  const res = await fetch(`${base}${path}`, { method, headers, ...(opts.body === undefined || method === 'GET' ? {} : { body: JSON.stringify(opts.body) }) });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) as Record<string, unknown> : {}, res };
}

const setup = await call('POST', '/api/auth/setup', { body: { email: 'robin@example.com', name: 'Robin', password: PASSWORD } });
assert.equal(setup.status, 201);
const login = await call('POST', '/api/auth/login', { body: { email: 'robin@example.com', password: PASSWORD } });
let robin = '';
for (const line of login.res.headers.getSetCookie()) {
  const m = new RegExp(`^${SESSION_COOKIE}=([^;]+)`).exec(line);
  if (m?.[1]) robin = decodeURIComponent(m[1]);
}
const user = dbApi.getActiveSuperadmin()!;

async function authorize(extensionId = EXT): Promise<{ id: string; token: string }> {
  const res = await call('POST', '/api/chrome-extension/authorize', { cookie: robin, body: { extension_id: extensionId } });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return { id: String(res.json.id), token: String(res.json.token) };
}

const MISSION = '66666666-6666-4666-8666-666666666666';
dbApi.createMission(MISSION, 'auto-agent', 'hello', undefined, user.id);
const agentToken = 'mission-token-autonomous';
dbApi.createApiToken({ tokenHash: hashSessionToken(agentToken), userId: user.id, scope: 'mission', label: 'test', missionId: MISSION });

const presence = (token: string, over: Record<string, unknown> = {}) => call('POST', '/api/chrome-extension/autonomous/presence', {
  bearer: token, origin: EXT_ORIGIN,
  body: { label: 'Work', account: 'robin@work.test', enabled: true, paused: false, javascript: true, agents: [], ...over },
});
const agentCall = (tool: string, args: object = {}, bearer = agentToken) => call('POST', '/api/chrome-agent/call', { bearer, body: { tool, args } });

/** A fake open stream: the commands it receives, and a helper that answers the next one. */
function openStream(tokenId: string) {
  const got: Array<{ id: string; agent: string; tool: string; args: Record<string, unknown> }> = [];
  const off = auto.subscribeConnection(tokenId, (c) => got.push(c));
  const next = async () => { for (let i = 0; i < 200 && got.length === 0; i++) await new Promise((r) => setTimeout(r, 10)); return got.shift(); };
  return { got, off, next };
}

test('autonomous: anonymous callers and the wrong credentials are refused on every route', async () => {
  const { token } = await authorize();
  for (const [method, path] of [['GET', '/api/chrome-extension/autonomous/stream'], ['POST', '/api/chrome-extension/autonomous/presence'], ['POST', '/api/chrome-extension/autonomous/result']] as const) {
    assert.equal((await call(method, path, { body: {} })).status, 401, `${path} anonymous`);
    assert.equal((await call(method, path, { bearer: TOKEN, body: {} })).status, 401, `${path} with the daemon token`);
    assert.equal((await call(method, path, { cookie: robin, body: {} })).status, 401, `${path} with a session`);
    assert.equal((await call(method, path, { bearer: agentToken, body: {} })).status, 401, `${path} with a mission token`);
  }
  // The agent's door: nobody anonymous, and the extension's token, the daemon token or a session are not the agent.
  assert.equal((await call('POST', '/api/chrome-agent/call', { body: { tool: 'tabs_context' } })).status, 401);
  assert.equal((await call('POST', '/api/chrome-agent/call', { bearer: token, body: { tool: 'tabs_context' } })).status, 401);
  assert.equal((await call('POST', '/api/chrome-agent/call', { cookie: robin, body: { tool: 'tabs_context' } })).status, 403);
  // A wrong origin is refused even with the right token.
  assert.equal((await call('POST', '/api/chrome-extension/autonomous/presence', { bearer: token, origin: `chrome-extension://${OTHER_EXT}`, body: {} })).status, 403);
});

test('autonomous: nothing is sent while the mode is off or Timon is paused, and the error says who decides', async () => {
  auto.resetAutonomous();
  const { id, token } = await authorize();
  const stream = openStream(id);
  assert.equal((await presence(token, { enabled: false })).status, 200);
  const off = await agentCall('tabs_context');
  assert.equal(off.status, 409);
  assert.equal(off.json.code, 'autonomous_off');
  assert.equal(stream.got.length, 0, 'a refused command is never pushed');

  assert.equal((await presence(token, { enabled: true, paused: true })).status, 200);
  const paused = await agentCall('tabs_context');
  assert.equal(paused.status, 409);
  assert.equal(paused.json.code, 'paused');

  assert.equal((await presence(token, { javascript: false })).status, 200);
  const js = await agentCall('javascript_exec', { code: '1' });
  assert.equal(js.status, 409);
  assert.equal(js.json.code, 'javascript_off');
  assert.equal(stream.got.length, 0);
  stream.off();
});

test('autonomous: a command reaches the profile, only its token answers, and the agent reads the content', async () => {
  auto.resetAutonomous();
  const { id, token } = await authorize();
  const stream = openStream(id);
  assert.equal((await presence(token)).status, 200);

  const acting = agentCall('navigate', { url: 'https://example.com/', tabId: 3 });
  const command = await stream.next();
  assert.equal(command?.tool, 'navigate');
  assert.equal(command?.agent, 'auto-agent', 'the agent is the mission\'s, never what the call claims');
  assert.deepEqual(command?.args, { url: 'https://example.com/', tabId: 3 });
  // Another extension token cannot answer for this one.
  const intruder = await authorize(OTHER_EXT);
  assert.equal((await call('POST', '/api/chrome-extension/autonomous/result', { bearer: intruder.token, body: { command_id: command!.id, ok: true } })).status, 404);
  assert.equal((await call('POST', '/api/chrome-extension/autonomous/result', {
    bearer: token, origin: EXT_ORIGIN, body: { command_id: command!.id, ok: true, data: { content: [{ type: 'text', text: 'Loaded' }] } },
  })).status, 200);
  const done = await acting;
  assert.equal(done.status, 200);
  assert.deepEqual(done.json, { content: [{ type: 'text', text: 'Loaded' }] });

  // The extension's refusal (a blocked site) is shown to the agent as it is.
  const blocked = agentCall('tabs_create', { url: 'https://blocked.test/' });
  const second = await stream.next();
  await call('POST', '/api/chrome-extension/autonomous/result', { bearer: token, body: { command_id: second!.id, ok: false, error: 'The user blocked blocked.test. Do not retry.' } });
  const refused = await blocked;
  assert.equal(refused.status, 422);
  assert.match(String(refused.json.error), /blocked blocked\.test/);
  stream.off();
});

test('autonomous: input is validated, and an unknown tool is refused before anything is sent', async () => {
  auto.resetAutonomous();
  const { id, token } = await authorize();
  const stream = openStream(id);
  await presence(token);
  assert.equal((await agentCall('rm_rf')).status, 400);
  assert.equal((await agentCall('navigate', { url: 5 })).status, 400);
  assert.equal((await agentCall('computer', { action: 'explode' })).status, 400);
  assert.equal((await agentCall('computer', { action: 'left_click', coordinate: [1] })).status, 400);
  assert.equal((await call('POST', '/api/chrome-agent/call', { bearer: agentToken, body: { tool: 'tabs_context', extra: 1 } })).status, 400);
  assert.equal((await call('POST', '/api/chrome-extension/autonomous/presence', { bearer: token, body: { label: 'x' } })).status, 400);
  assert.equal(stream.got.length, 0);
  stream.off();
});

test('autonomous: handle_dialog and left_click_drag are validated, forwarded as sent, and refused to anonymous callers', async () => {
  auto.resetAutonomous();
  const { id, token } = await authorize();
  const stream = openStream(id);
  await presence(token);
  assert.equal((await agentCall('handle_dialog', {})).status, 400);
  assert.equal((await agentCall('handle_dialog', { action: 'ignore' })).status, 400);
  assert.equal((await agentCall('handle_dialog', { action: 'accept', prompt_text: 5 })).status, 400);
  assert.equal((await agentCall('computer', { action: 'left_click_drag', start_coordinate: [1] })).status, 400);
  assert.equal((await agentCall('upload_file', { ref: 'ref_1', paths: ['/x'], method: 'teleport' })).status, 400);
  assert.equal(stream.got.length, 0, 'nothing refused reaches Chrome');
  assert.equal((await call('POST', '/api/chrome-agent/call', { body: { tool: 'handle_dialog', args: { action: 'accept' } } })).status, 401);

  const answering = agentCall('handle_dialog', { action: 'accept', prompt_text: 'Ada' });
  const answer = await stream.next();
  assert.equal(answer?.tool, 'handle_dialog');
  assert.deepEqual(answer?.args, { action: 'accept', prompt_text: 'Ada' });
  await call('POST', '/api/chrome-extension/autonomous/result', { bearer: token, origin: EXT_ORIGIN, body: { command_id: answer!.id, ok: true, data: { content: [{ type: 'text', text: 'Accepted' }] } } });
  assert.equal((await answering).status, 200);

  const dragging = agentCall('computer', { action: 'left_click_drag', start_coordinate: [1, 2], coordinate: [3, 4] });
  const drag = await stream.next();
  assert.deepEqual(drag?.args, { action: 'left_click_drag', start_coordinate: [1, 2], coordinate: [3, 4] });
  await call('POST', '/api/chrome-extension/autonomous/result', { bearer: token, origin: EXT_ORIGIN, body: { command_id: drag!.id, ok: true, data: { content: [{ type: 'text', text: 'Dragged' }] } } });
  assert.equal((await dragging).status, 200);
  stream.off();
});

test('autonomous: wait_for needs something to wait for, caps its delay at 60 s, forwards a frame ref as sent, and is refused to anonymous callers', async () => {
  auto.resetAutonomous();
  const { id, token } = await authorize();
  const stream = openStream(id);
  await presence(token);
  assert.equal((await agentCall('wait_for', {})).status, 400);
  assert.equal((await agentCall('wait_for', { state: 'visible' })).status, 400);
  assert.equal((await agentCall('wait_for', { text: 'Done', state: 'gone' })).status, 400);
  assert.equal((await agentCall('wait_for', { text: 'Done', timeout_s: 61 })).status, 400);
  assert.equal((await agentCall('wait_for', { text: 'Done', timeout_s: -1 })).status, 400);
  assert.equal((await agentCall('wait_for', { selector: 5 })).status, 400);
  assert.equal(stream.got.length, 0, 'nothing refused reaches Chrome');
  assert.equal((await call('POST', '/api/chrome-agent/call', { body: { tool: 'wait_for', args: { text: 'Done' } } })).status, 401);

  const waiting = agentCall('wait_for', { ref: 'ref_f2_15', state: 'hidden', timeout_s: 60 });
  const sent = await stream.next();
  assert.equal(sent?.tool, 'wait_for');
  assert.deepEqual(sent?.args, { ref: 'ref_f2_15', state: 'hidden', timeout_s: 60 });
  await call('POST', '/api/chrome-extension/autonomous/result', { bearer: token, origin: EXT_ORIGIN, body: { command_id: sent!.id, ok: true, data: { content: [{ type: 'text', text: 'Gone' }] } } });
  assert.equal((await waiting).status, 200);

  // A frame ref goes to the other tools unchanged too: the extension, not the daemon, knows the frames.
  const clicking = agentCall('computer', { action: 'left_click', ref: 'ref_f2_15' });
  const click = await stream.next();
  assert.deepEqual(click?.args, { action: 'left_click', ref: 'ref_f2_15' });
  await call('POST', '/api/chrome-extension/autonomous/result', { bearer: token, origin: EXT_ORIGIN, body: { command_id: click!.id, ok: true, data: { content: [{ type: 'text', text: 'Clicked' }] } } });
  assert.equal((await clicking).status, 200);
  stream.off();
});

test('autonomous: console_messages, network_requests and network_request are validated, and anonymous callers are refused', async () => {
  auto.resetAutonomous();
  const { id, token } = await authorize();
  const stream = openStream(id);
  await presence(token);
  assert.equal((await agentCall('console_messages', { level: 'loud' })).status, 400);
  assert.equal((await agentCall('console_messages', { max: 0 })).status, 400);
  assert.equal((await agentCall('console_messages', { max: 301 })).status, 400);
  assert.equal((await agentCall('console_messages', { clear: 'yes' })).status, 400);
  assert.equal((await agentCall('network_requests', { max: 501 })).status, 400);
  assert.equal((await agentCall('network_requests', { filter: '' })).status, 400);
  assert.equal((await agentCall('network_requests', { type: 'xhr; drop' })).status, 400);
  assert.equal((await agentCall('network_requests', { failed_only: 'true' })).status, 400);
  assert.equal((await agentCall('network_request', {})).status, 400, 'the id is required');
  assert.equal((await agentCall('network_request', { id: '12' })).status, 400, 'an id is what the list gave: r12');
  assert.equal((await agentCall('network_request', { id: 'r1; x' })).status, 400);
  assert.equal((await agentCall('network_request', { id: 'r1', body: 'yes' })).status, 400);
  assert.equal(stream.got.length, 0, 'nothing refused reaches Chrome');
  for (const tool of ['console_messages', 'network_requests', 'network_request']) {
    assert.equal((await call('POST', '/api/chrome-agent/call', { body: { tool, args: { id: 'r1' } } })).status, 401, tool);
  }

  for (const [tool, args] of [
    ['console_messages', { tabId: 3, level: 'error', clear: true, max: 300 }],
    ['console_messages', {}],
    ['network_requests', { filter: '/api/', type: 'xhr', failed_only: true, max: 500 }],
    ['network_requests', {}],
    ['network_request', { id: 'r12', body: true, tabId: 3 }],
  ] as const) {
    const running = agentCall(tool, args);
    const sent = await stream.next();
    assert.equal(sent?.tool, tool);
    assert.deepEqual(sent?.args, args);
    await call('POST', '/api/chrome-extension/autonomous/result', { bearer: token, origin: EXT_ORIGIN, body: { command_id: sent!.id, ok: true, data: { content: [{ type: 'text', text: 'ok' }] } } });
    assert.equal((await running).status, 200, tool);
  }
  stream.off();
});

test('autonomous: download_file takes one http(s) address or one ref, downloads_list and max_items are validated, and anonymous callers are refused', async () => {
  auto.resetAutonomous();
  const { id, token } = await authorize();
  const stream = openStream(id);
  await presence(token);
  assert.equal((await agentCall('download_file', {})).status, 400);
  assert.equal((await agentCall('download_file', { url: 'https://a.test/x', ref: 'ref_1' })).status, 400, 'url or ref, not both');
  assert.equal((await agentCall('download_file', { url: 'blob:https://a.test/3f2a' })).status, 400);
  assert.equal((await agentCall('download_file', { url: 'data:text/plain;base64,aGk=' })).status, 400);
  assert.equal((await agentCall('download_file', { url: ' file:///etc/passwd' })).status, 400);
  assert.equal((await agentCall('download_file', { url: 'ftp://a.test/x' })).status, 400);
  assert.equal((await agentCall('download_file', { url: 'JavaScript:alert(1)' })).status, 400);
  assert.equal((await agentCall('download_file', { url: 'https://a.test/x', timeout_s: 91 })).status, 400);
  assert.equal((await agentCall('download_file', { url: 'https://a.test/x', timeout_s: -1 })).status, 400);
  assert.equal((await agentCall('download_file', { ref: 5 })).status, 400);
  assert.equal((await agentCall('get_page_text', { max_items: 0 })).status, 400);
  assert.equal((await agentCall('get_page_text', { max_items: 501 })).status, 400);
  assert.equal((await agentCall('get_page_text', { max_items: 1.5 })).status, 400);
  assert.equal((await agentCall('downloads_list', { tabId: -1 })).status, 400);
  assert.equal(stream.got.length, 0, 'nothing refused reaches Chrome');
  for (const tool of ['download_file', 'downloads_list']) {
    assert.equal((await call('POST', '/api/chrome-agent/call', { body: { tool, args: { url: 'https://a.test/x' } } })).status, 401, tool);
  }

  for (const [tool, args] of [
    ['download_file', { url: 'https://a.test/report.pdf', timeout_s: 90 }],
    ['download_file', { url: '/export.csv' }],
    ['download_file', { ref: 'ref_f2_15', tabId: 3 }],
    ['downloads_list', { tabId: 3 }],
    ['get_page_text', { max_items: 20, max_chars: 5000 }],
  ] as const) {
    const running = agentCall(tool, args);
    const sent = await stream.next();
    assert.equal(sent?.tool, tool);
    assert.deepEqual(sent?.args, args);
    await call('POST', '/api/chrome-extension/autonomous/result', { bearer: token, origin: EXT_ORIGIN, body: { command_id: sent!.id, ok: true, data: { content: [{ type: 'text', text: 'ok' }] } } });
    assert.equal((await running).status, 200, tool);
  }
  stream.off();
});

test('autonomous: upload_file refuses bad paths before Chrome is asked, and sends real paths otherwise', async () => {
  auto.resetAutonomous();
  const { id, token } = await authorize();
  const stream = openStream(id);
  await presence(token);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'timon-upload-route-')));
  const file = join(dir, 'clip.mp4');
  writeFileSync(file, 'video');
  for (const paths of [['relative.png'], [join(dir, 'missing.png')], [dir], [join(HOME, 'timon.config.json')]]) {
    const r = await agentCall('upload_file', { paths });
    assert.equal(r.status, 422);
    assert.equal(r.json.code, 'chrome_upload_refused');
  }
  assert.equal((await agentCall('upload_file', { paths: [] })).status, 400);
  assert.equal((await agentCall('upload_file', { paths: Array.from({ length: 11 }, () => file) })).status, 400);
  assert.equal((await agentCall('upload_file', { ref: 'ref_3' })).status, 400);
  assert.equal((await agentCall('upload_file', { ref: 'ref_3', selector: '#drop', paths: [file] })).status, 400, 'ref and selector exclude each other');
  assert.equal((await agentCall('upload_file', { selector: '#drop', coordinate: [1, 2], paths: [file] })).status, 400, 'selector and coordinate exclude each other');
  assert.equal((await agentCall('upload_file', { ref: 'ref_3', coordinate: [1, 2], paths: [file] })).status, 400, 'ref and coordinate exclude each other');
  assert.equal((await agentCall('upload_file', { coordinate: [1], paths: [file] })).status, 400);
  assert.equal((await agentCall('upload_file', { selector: '', paths: [file] })).status, 400);
  assert.equal(stream.got.length, 0, 'nothing refused reaches Chrome');
  assert.equal((await call('POST', '/api/chrome-agent/call', { body: { tool: 'upload_file', args: { paths: [file] } } })).status, 401, 'an anonymous request is refused');

  const acting = agentCall('upload_file', { ref: 'ref_3', paths: [file] });
  const command = await stream.next();
  assert.equal(command?.tool, 'upload_file');
  assert.deepEqual(command?.args, { ref: 'ref_3', paths: [file], sizes: [5] });
  await call('POST', '/api/chrome-extension/autonomous/result', { bearer: token, origin: EXT_ORIGIN, body: { command_id: command!.id, ok: true, data: { content: [{ type: 'text', text: 'Attached' }] } } });
  assert.deepEqual((await acting).json, { content: [{ type: 'text', text: 'Attached' }] });

  // A drop zone with no ref is aimed at by selector or by point; the paths are checked all the same.
  assert.equal((await agentCall('upload_file', { selector: '#drag-drop-upload', paths: ['relative.png'] })).status, 422);
  for (const aim of [{ selector: '#drag-drop-upload' }, { coordinate: [120, 80] }]) {
    const aiming = agentCall('upload_file', { ...aim, paths: [file], method: 'drop' });
    const sent = await stream.next();
    assert.deepEqual(sent?.args, { ...aim, paths: [file], method: 'drop', sizes: [5] });
    await call('POST', '/api/chrome-extension/autonomous/result', { bearer: token, origin: EXT_ORIGIN, body: { command_id: sent!.id, ok: true, data: { content: [{ type: 'text', text: 'Dropped' }] } } });
    assert.equal((await aiming).status, 200);
  }
  stream.off();
});

test('autonomous: the chosen profile is remembered per agent, and never replaced by another one', async () => {
  auto.resetAutonomous();
  const work = await authorize();
  const home = await authorize(OTHER_EXT);
  const workStream = openStream(work.id);
  const homeStream = openStream(home.id);
  await presence(work.token, { label: 'Work', account: 'robin@work.test' });
  await call('POST', '/api/chrome-extension/autonomous/presence', { bearer: home.token, body: { label: 'Home', account: 'robin@home.test', enabled: true, paused: false, javascript: true, agents: [] } });

  const listing = await agentCall('list_profiles');
  assert.equal(listing.status, 200);
  const shown = JSON.stringify(listing.json);
  assert.match(shown, /Work/);
  assert.match(shown, /Home/);

  assert.equal((await agentCall('switch_profile', { profile: 'robin@home.test' })).status, 200);
  assert.equal(auto.chosenProfile(user.id, 'auto-agent'), home.id);
  const acting = agentCall('tabs_context');
  const command = await homeStream.next();
  assert.equal(command?.tool, 'tabs_context');
  assert.equal(workStream.got.length, 0, 'the other profile saw nothing');
  await call('POST', '/api/chrome-extension/autonomous/result', { bearer: home.token, body: { command_id: command!.id, ok: true, data: { content: [] } } });
  assert.equal((await acting).status, 200);

  // The chosen profile goes away: an error, not the other profile.
  homeStream.off();
  const lost = await agentCall('tabs_context');
  assert.equal(lost.status, 502);
  assert.equal(lost.json.code, 'profile_not_connected');
  assert.match(String(lost.json.error), /does not fall back/);
  assert.equal(workStream.got.length, 0);

  assert.equal((await agentCall('switch_profile', { profile: 'nobody' })).status, 404);
  workStream.off();
});

test('autonomous: no connection, no profile named: not_connected', async () => {
  auto.resetAutonomous();
  const res = await agentCall('tabs_context');
  assert.equal(res.status, 502);
});

test('autonomous: a command that nobody answers ends at its deadline, and a disconnect fails it at once', async () => {
  auto.resetAutonomous();
  const { id, token } = await authorize();
  const stream = openStream(id);
  await presence(token);
  const userId = user.id;
  const slow = auto.dispatchAgentCommand(userId, 'fresh-agent', 'find', { query: 'x' }, { timeoutMs: 40 });
  await assert.rejects(slow, (e: Error & { code?: string }) => e.code === 'timeout');
  const dropped = auto.dispatchAgentCommand(userId, 'fresh-agent', 'find', { query: 'x' }, { timeoutMs: 5_000 });
  await new Promise((r) => setImmediate(r)); // the command is on its way once the connection is chosen
  stream.off();
  await assert.rejects(dropped, (e: Error & { code?: string }) => e.code === 'disconnected');
});

test('autonomous: a connection whose presence expired is not connected', async () => {
  auto.resetAutonomous();
  const { id, token } = await authorize();
  const stream = openStream(id);
  await presence(token);
  const later = Date.now() + auto.AUTONOMOUS_TTL_MS + 1_000;
  await assert.rejects(auto.dispatchAgentCommand(user.id, 'fresh-agent', 'find', { query: 'x' }, { now: later }), (e: Error & { code?: string }) => e.code === 'not_connected');
  stream.off();
});

test('autonomous: revoking the extension token ends its connection', async () => {
  auto.resetAutonomous();
  const { id, token } = await authorize();
  const stream = openStream(id);
  await presence(token);
  assert.equal(auto.liveConnections(user.id).length, 1);
  assert.equal((await call('DELETE', `/api/chrome-extension/tokens/${id}`, { cookie: robin })).status, 200);
  assert.equal(auto.liveConnections(user.id).length, 0);
  assert.equal((await presence(token)).status, 401);
  stream.off();
});

test('autonomous: the running agents the extension reports are listed for the control room', async () => {
  auto.resetAutonomous();
  const { id, token } = await authorize();
  const stream = openStream(id);
  await presence(token, { agents: [{ agent: 'auto-agent', window_id: 12, site: 'example.com', tabs: 2, since: 1000 }] });
  assert.deepEqual(auto.runningAgents(user.id), [{ agent: 'auto-agent', windowId: 12, site: 'example.com', tabs: 2, since: 1000, profile: 'Work' }]);
  stream.off();
});

// ── Opening a closed profile ────────────────────────────────────────────────

type DiskProfile = { browser: { key: string; name: string; userDataDir: string; launcher: string }; dir: string; name: string; email: string };
const chromeBrowser = { key: 'chrome', name: 'Google Chrome', userDataDir: '/fake/chrome', launcher: 'Google Chrome' };
const DISK: DiskProfile[] = [
  { browser: chromeBrowser, dir: 'Default', name: 'Personal', email: 'sam@home.test' },
  { browser: chromeBrowser, dir: 'Profile 2', name: 'Work', email: 'sam@work.test' },
  { browser: chromeBrowser, dir: 'Profile 3', name: 'Bare', email: '' },
];
const KEY = 'timon-aaaaaaaaaaaaaaaaaaaa';

/** A fake machine: which key lives in which folder, and what opening a profile does (the test decides). */
function fakeMachine(onOpen: (p: DiskProfile) => Promise<void>) {
  const opened: string[] = [];
  auto.setProfileHost({
    list: () => DISK,
    find: (key) => (key === KEY ? DISK[1]! : null),
    open: async (p) => { opened.push(p.dir); await onOpen(p as DiskProfile); },
  });
  return opened;
}

test('autonomous: a closed profile is found on disk, opened by the daemon, and the command then runs in it', async () => {
  auto.resetAutonomous();
  const work = await authorize();
  // The extension reports its key once (Chrome open), then goes away (Chrome closed).
  const first = openStream(work.id);
  fakeMachine(async () => { /* replaced below */ });
  assert.equal((await presence(work.token, { profile_key: KEY })).status, 200);
  assert.equal((await agentCall('switch_profile', { profile: 'sam@work.test' })).status, 200);
  first.off();
  assert.equal(auto.liveConnections(user.id).length, 0);

  let reopened: ReturnType<typeof openStream> | null = null;
  const opened = fakeMachine(async () => {
    // Chrome starts, the extension reconnects a moment later.
    setTimeout(() => { reopened = openStream(work.id); void presence(work.token, { profile_key: KEY }); }, 30);
  });
  const acting = agentCall('tabs_context');
  for (let i = 0; i < 300 && !reopened; i++) await new Promise((r) => setTimeout(r, 10));
  const command = await reopened!.next();
  assert.equal(command?.tool, 'tabs_context');
  assert.deepEqual(opened, ['Profile 2']);
  await call('POST', '/api/chrome-extension/autonomous/result', { bearer: work.token, body: { command_id: command!.id, ok: true, data: { content: [] } } });
  assert.equal((await acting).status, 200);
  reopened!.off();
});

test('autonomous: two agents asking for the same closed profile start one browser', async () => {
  auto.resetAutonomous();
  const work = await authorize();
  const first = openStream(work.id);
  fakeMachine(async () => {});
  await presence(work.token, { profile_key: KEY });
  assert.equal((await agentCall('switch_profile', { profile: 'sam@work.test' })).status, 200);
  first.off();
  let again: ReturnType<typeof openStream> | null = null;
  const opened = fakeMachine(async () => { setTimeout(() => { again = openStream(work.id); void presence(work.token, { profile_key: KEY }); }, 60); });
  const a = auto.dispatchAgentCommand(user.id, 'auto-agent', 'find', { query: 'a' });
  const b = auto.dispatchAgentCommand(user.id, 'auto-agent', 'find', { query: 'b' });
  for (let i = 0; i < 300 && !again; i++) await new Promise((r) => setTimeout(r, 10));
  for (let n = 0; n < 2; n++) {
    const c = await again!.next();
    await call('POST', '/api/chrome-extension/autonomous/result', { bearer: work.token, body: { command_id: c!.id, ok: true, data: { content: [] } } });
  }
  await Promise.all([a, b]);
  assert.equal(opened.length, 1);
  again!.off();
});

test('autonomous: an extension that never reconnects, a browser that does not start, and a profile with no extension each have their own error', async () => {
  auto.resetAutonomous();
  const work = await authorize();
  const stream = openStream(work.id);
  fakeMachine(async () => {});
  await presence(work.token, { profile_key: KEY });
  assert.equal((await agentCall('switch_profile', { profile: 'sam@work.test' })).status, 200);
  stream.off();

  await assert.rejects(auto.dispatchAgentCommand(user.id, 'auto-agent', 'find', { query: 'x' }, { openWaitMs: 300 }), (e: Error & { code?: string }) => e.code === 'profile_open_timeout' && /did not connect/.test(e.message));

  fakeMachine(async () => { throw new Error('spawn ENOENT'); });
  const failed = await agentCall('tabs_context');
  assert.equal(failed.status, 502);
  assert.equal(failed.json.code, 'profile_open_failed');

  // Known to the browser, never paired: Timon opens its pairing page; the page finds no extension and says so.
  const { markAutopairAbsent } = await import('../../chrome-extension/autopair.js');
  const pages: string[] = [];
  fakeMachine(async (p) => { pages.push(p.dir); });
  auto.setProfileHost({ list: () => DISK, find: () => null, open: async (p, url) => { pages.push(`${p.dir} ${url}`); markAutopairAbsent(String(url).split('#c=')[1]!); } });
  const bare = await agentCall('switch_profile', { profile: 'Bare' });
  assert.equal(bare.status, 409);
  assert.equal(bare.json.code, 'profile_not_paired');
  assert.match(String(bare.json.error), /not installed in Bare/);
  assert.match(pages.join(' '), /Profile 3 http:\/\/127\.0\.0\.1:\d+\/api\/chrome-extension\/pages\/autopair#c=/);
});

test('autonomous: list_profiles shows the browser profiles, connected, closed or without the extension', async () => {
  auto.resetAutonomous();
  const work = await authorize();
  const stream = openStream(work.id);
  fakeMachine(async () => {});
  await presence(work.token, { profile_key: KEY });
  const text = JSON.stringify((await agentCall('list_profiles')).json);
  assert.match(text, /Personal <sam@home\.test> \(Google Chrome\) — Timon extension installed, not paired yet \(switch_profile pairs it automatically\)/);
  assert.match(text, /Work <sam@work\.test> \(Google Chrome\) — connected/);
  assert.match(text, /call switch_profile with the profile the person names/);
  stream.off();
  assert.match(JSON.stringify((await agentCall('list_profiles')).json), /Work <sam@work\.test> \(Google Chrome\) — closed \(switch_profile opens it\)/);
  // Without any choice and with nothing connected, nothing is opened behind the person's back.
  db.prepare('DELETE FROM chrome_autonomous_choice').run();
  const none = await agentCall('tabs_context');
  assert.equal(none.status, 502);
  assert.equal(none.json.code, 'chrome_not_connected');
  auto.setProfileHost(null);
});

test('autonomous: list_profiles tells an extension that is not installed from one that is not paired yet', async () => {
  auto.resetAutonomous();
  await authorize();
  auto.setProfileHost({ list: () => DISK, find: () => null, open: async () => {}, installed: (p) => p.dir === 'Default' });
  const text = JSON.stringify((await agentCall('list_profiles')).json);
  assert.match(text, /Personal <sam@home\.test> \(Google Chrome\) — Timon extension installed, not paired yet \(switch_profile pairs it automatically\)/);
  assert.match(text, /Bare \(Google Chrome\) — Timon extension not installed \(switch_profile opens the install page in this profile/);
  auto.setProfileHost(null);
});

test('autonomous: switch_profile on a profile without the extension waits for the install, then pairs it and answers', async () => {
  auto.resetAutonomous();
  db.prepare('DELETE FROM chrome_autonomous_profiles').run();
  db.prepare('DELETE FROM chrome_autonomous_choice').run();
  const { markAutopairAbsent, redeemAutopairCode } = await import('../../chrome-extension/autopair.js');
  let installed = false;
  const pages: string[] = [];
  auto.setProfileHost({
    list: () => DISK, find: () => DISK[2]!, installed: () => installed,
    open: async (p, url) => {
      pages.push(`${p.dir}`);
      const code = String(url).split('#c=')[1]!;
      if (!installed) {
        markAutopairAbsent(code);
        // The person adds the extension a moment later; Chrome writes it to the profile's folder.
        setTimeout(() => { installed = true; }, 150);
        return;
      }
      setTimeout(() => {
        const out = redeemAutopairCode(code, 'ilpelimkemhnfbmplblingkmhjencclf', 'Bare', 'timon-bbbbbbbbbbbbbbbbbbbb', () => ({ browserKey: chromeBrowser.key, profileDir: 'Profile 3' }));
        if (!out.ok) return;
        auto.rememberPairedProfile(out.row.id, out.browserKey, out.profileDir, 'timon-bbbbbbbbbbbbbbbbbbbb', 'Bare');
        auto.subscribeConnection(out.row.id, () => {});
        auto.announceConnection(out.row.id, user.id, { label: 'Bare', account: null, enabled: true, paused: false, javascript: false, agents: [] });
      }, 20);
    },
  });
  const text = await auto.switchProfile(user.id, 'auto-agent', 'Bare', { openWaitMs: 3000, installWaitMs: 3000 });
  assert.match(text, /Now using Bare/);
  assert.deepEqual(pages, ['Profile 3', 'Profile 3'], 'the install page, then the pairing page once installed');
  auto.setProfileHost(null);
});

test('autonomous: switch_profile on a profile that stays without the extension ends with the install explanation', async () => {
  auto.resetAutonomous();
  db.prepare('DELETE FROM chrome_autonomous_profiles').run();
  const { markAutopairAbsent } = await import('../../chrome-extension/autopair.js');
  auto.setProfileHost({ list: () => DISK, find: () => null, installed: () => false, open: async (_p, url) => { markAutopairAbsent(String(url).split('#c=')[1]!); } });
  await assert.rejects(auto.switchProfile(user.id, 'auto-agent', 'Bare', { openWaitMs: 300, installWaitMs: 400 }),
    (e: Error & { code?: string }) => e.code === 'profile_not_paired' && /not installed in Bare/.test(e.message) && /in one sentence/.test(e.message));
  auto.setProfileHost(null);
});

test('autonomous: an extension the folder shows but the page never finds stops after one reopen', async () => {
  auto.resetAutonomous();
  db.prepare('DELETE FROM chrome_autonomous_profiles').run();
  const { markAutopairAbsent } = await import('../../chrome-extension/autopair.js');
  let opens = 0;
  auto.setProfileHost({ list: () => DISK, find: () => null, installed: () => true, open: async (_p, url) => { opens++; markAutopairAbsent(String(url).split('#c=')[1]!); } });
  const started = Date.now();
  await assert.rejects(auto.switchProfile(user.id, 'auto-agent', 'Bare', { openWaitMs: 3000, installWaitMs: 3000 }),
    (e: Error & { code?: string }) => e.code === 'profile_not_paired' && /chrome:\/\/extensions/.test(e.message));
  assert.ok(opens <= 2, `opened ${opens} times`);
  assert.ok(Date.now() - started < 2000, 'it does not wait out the timeouts');
  auto.setProfileHost(null);
});

// ── Stale states, unknown connections, switched-off autonomy, readable validation errors ──

test('autonomous: a validation refusal says which field and what is expected', async () => {
  auto.resetAutonomous();
  await authorize();
  const scroll = await agentCall('computer', { action: 'scroll', scroll_direction: 'down', scroll_amount: 590 });
  assert.equal(scroll.status, 400);
  assert.match(String(scroll.json.error), /scroll_amount must be at most 50 \(scroll ticks, not pixels\)/);
  assert.match(String(scroll.json.error), /for computer/);
  assert.match(String((await agentCall('computer', { action: 'explode' })).json.error), /action must be one of: screenshot/);
  assert.match(String((await agentCall('navigate', {})).json.error), /url is required/);
});

test('autonomous: a profile whose extension was removed from disk is "not installed", not "closed", and is not opened', async () => {
  auto.resetAutonomous();
  const work = await authorize();
  const stream = openStream(work.id);
  let installed = true;
  const opened: string[] = [];
  auto.setProfileHost({ list: () => DISK, find: (key) => (key === KEY ? DISK[1]! : null), open: async (p) => { opened.push(p.dir); }, installed: (p) => p.dir !== 'Profile 2' || installed });
  await presence(work.token, { profile_key: KEY });
  assert.equal((await agentCall('switch_profile', { profile: 'sam@work.test' })).status, 200);
  stream.off();
  installed = false;
  assert.match(JSON.stringify((await agentCall('list_profiles')).json), /Work <sam@work\.test> \(Google Chrome\) — Timon extension not installed \(it was removed from this profile/);
  const row = auto.profileSetupList(user.id).find((p) => p.name === 'Work')!;
  assert.equal(row.state, 'not_installed');
  assert.equal(row.removed, true);
  const refused = await agentCall('tabs_context');
  assert.equal(refused.status, 409);
  assert.match(String(refused.json.error), /was removed from the Chrome profile/);
  assert.deepEqual(opened, [], 'no browser is started for an extension that is gone');
  auto.setProfileHost(null);
});

test('autonomous: a connected Chrome outside the profile inventory is listed as connected', async () => {
  auto.resetAutonomous();
  const testing = await authorize();
  const stream = openStream(testing.id);
  auto.setProfileHost({ list: () => [], find: () => null, open: async () => {} });
  await presence(testing.token, { label: 'Chrome for Testing', account: null });
  const text = JSON.stringify((await agentCall('list_profiles')).json);
  assert.match(text, /Chrome for Testing — connected/);
  stream.off();
  auto.setProfileHost(null);
});

test('autonomous: when autonomous agents are switched off, list_profiles and switch_profile say so', async () => {
  auto.resetAutonomous();
  const { putSharedSettings } = await import('../../chrome-extension/shared-settings.js');
  const work = await authorize();
  fakeMachine(async () => {});
  const stream = openStream(work.id);
  await presence(work.token, { profile_key: KEY });
  stream.off();
  putSharedSettings(user.id, { enabled: false });
  assert.match(JSON.stringify((await agentCall('list_profiles')).json), /Autonomous agents are switched off: the person turns them on in Timon → Settings → Chrome extension/);
  const opened = fakeMachine(async () => {});
  const switched = await agentCall('switch_profile', { profile: 'sam@work.test' });
  assert.match(String(switched.json.error), /Autonomous agents are switched off/);
  assert.deepEqual(opened, []);
  putSharedSettings(user.id, { enabled: true });
  auto.setProfileHost(null);
});

// ── A Chrome on another computer (D2: a Timon on a server drives the Chrome of another machine) ──

const REMOTE = 'https://server.tail1234.ts.net';

/** A one-time code from the person's own session, redeemed the way the extension does it, with the address it pairs through. */
async function pairRemote(extensionId: string, remoteOrigin: unknown = REMOTE): Promise<{ id: string; token: string }> {
  const code = await call('POST', '/api/chrome-extension/codes', { cookie: robin, body: {} });
  assert.equal(code.status, 201);
  const paired = await call('POST', '/api/chrome-extension/pair', { origin: `chrome-extension://${extensionId}`, body: { code: code.json.code, remote_origin: remoteOrigin } });
  assert.equal(paired.status, 201, JSON.stringify(paired.json));
  return { id: String(paired.json.id), token: String(paired.json.token) };
}

test('remote: plain http, a path or credentials in the address are refused and the code stays usable', async () => {
  const code = await call('POST', '/api/chrome-extension/codes', { cookie: robin, body: {} });
  for (const bad of ['http://server.test', 'https://server.test/app', 'https://u:p@server.test', 'ftp://server.test', 'nonsense']) {
    const res = await call('POST', '/api/chrome-extension/pair', { origin: EXT_ORIGIN, body: { code: code.json.code, remote_origin: bad } });
    assert.equal(res.status, 400, bad);
    assert.equal(res.json.code, 'remote_requires_https', bad);
  }
  // The refusals happened before the code was read: it still pairs, here as a Chrome of this computer.
  const ok = await call('POST', '/api/chrome-extension/pair', { origin: EXT_ORIGIN, body: { code: code.json.code } });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.remote_origin, null);
});

test('remote: the origin is listed with the token, audited, and survives a revocation as a trace', async () => {
  const { id } = await pairRemote('c'.repeat(32));
  const listed = await call('GET', '/api/chrome-extension/tokens', { cookie: robin });
  const row = (listed.json.tokens as Array<{ id: string; remote_origin: string | null }>).find((t) => t.id === id);
  assert.equal(row?.remote_origin, REMOTE);
  assert.ok(dbApi.listAuditLog().some((e) => e.action === 'chrome_extension.pair_remote' && String(e.target).includes(REMOTE)), 'the pairing is audited with its origin');
  assert.equal((await call('DELETE', `/api/chrome-extension/tokens/${id}`, { cookie: robin })).status, 200);
  assert.ok(dbApi.listAuditLog().some((e) => e.action === 'chrome_extension.revoke' && String(e.target).includes(REMOTE)));
});

test('remote: the daemon never looks for the remote Chrome on its own disk, lists it as remote and cannot open it', async () => {
  auto.resetAutonomous();
  db.prepare('DELETE FROM chrome_autonomous_profiles').run();
  db.prepare('DELETE FROM chrome_autonomous_choice').run();
  const finds: string[] = [];
  const opened: string[] = [];
  auto.setProfileHost({ list: () => DISK, find: (key) => { finds.push(key); return DISK[1]!; }, open: async (p) => { opened.push(p.dir); } });
  const remote = await pairRemote('d'.repeat(32));
  const stream = openStream(remote.id);
  // The extension reports a profile key like any other: the daemon ignores it for a remote Chrome.
  assert.equal((await call('POST', '/api/chrome-extension/autonomous/presence', {
    bearer: remote.token, origin: `chrome-extension://${'d'.repeat(32)}`,
    body: { profile_key: KEY, label: 'Laptop', account: 'sam@laptop.test', enabled: true, paused: false, javascript: true, agents: [] },
  })).status, 200);
  assert.deepEqual(finds, []);

  const listing = JSON.stringify((await agentCall('list_profiles')).json);
  assert.match(listing, /Laptop <sam@laptop\.test> \[on another computer: https:\/\/server\.tail1234\.ts\.net\] — connected/);
  assert.match(listing, /on another computer/);

  // The inventory the app shows: this machine's profiles with their state, then the remote Chrome, with no install or add action.
  const setup = await call('GET', '/api/chrome-extension/profiles', { cookie: robin });
  const remotes = (setup.json.profiles as Array<{ remote: string | null; state: string; id: string }>).filter((p) => p.remote);
  assert.deepEqual(remotes.map((p) => [p.remote, p.state]), [[REMOTE, 'connected']]);
  assert.equal((await call('POST', '/api/chrome-extension/profiles/add', { cookie: robin, body: { id: remotes[0]!.id } })).status, 404);

  // Gone offline: "closed" over there. Nothing is opened here, and the message says whose move it is.
  stream.off();
  auto.endTokenConnection(remote.id);
  const closed = await agentCall('switch_profile', { profile: 'sam@laptop.test' });
  assert.equal(closed.status, 502);
  assert.equal(closed.json.code, 'profile_not_connected');
  assert.match(String(closed.json.error), /Ask the user to open this profile on that computer/);
  assert.deepEqual(opened, []);
  assert.deepEqual(finds, []);
  auto.setProfileHost(null);
});

// ── Through the app's relay: always a remote Chrome, whatever it declares ──

/** What the app's relay adds to everything it forwards (`app/src/lib/chrome-extension/relay.ts`). */
const RELAYED = { 'x-timon-app-relay': 'chrome-extension' };

test('relayed: a pairing that does not say where it comes from is refused, and the code stays usable', async () => {
  const code = await call('POST', '/api/chrome-extension/codes', { cookie: robin, body: {} });
  const refused = await call('POST', '/api/chrome-extension/pair', { origin: EXT_ORIGIN, headers: RELAYED, body: { code: code.json.code } });
  assert.equal(refused.status, 400);
  assert.equal(refused.json.code, 'remote_origin_required');
  // The refusal came before the code was read: the same code pairs once it names its HTTPS address.
  const ok = await call('POST', '/api/chrome-extension/pair', { origin: EXT_ORIGIN, headers: RELAYED, body: { code: code.json.code, remote_origin: REMOTE } });
  assert.equal(ok.status, 201);
  assert.equal(ok.json.remote_origin, REMOTE);
});

test('relayed: a token paired on this computer cannot ride the relay; a remote one can', async () => {
  const local = await authorize('e'.repeat(32));
  const localOrigin = `chrome-extension://${'e'.repeat(32)}`;
  assert.equal((await call('GET', '/api/chrome-extension/me', { bearer: local.token, origin: localOrigin })).status, 200, 'direct, it works');
  const viaRelay = await call('GET', '/api/chrome-extension/me', { bearer: local.token, origin: localOrigin, headers: RELAYED });
  assert.equal(viaRelay.status, 403);
  assert.equal(viaRelay.json.code, 'relay_requires_remote_pairing');
  const remote = await pairRemote('f'.repeat(32));
  assert.equal((await call('GET', '/api/chrome-extension/me', { bearer: remote.token, origin: `chrome-extension://${'f'.repeat(32)}`, headers: RELAYED })).status, 200);
});

test('relayed: the flows that read this machine\'s browser folders are refused', async () => {
  for (const path of ['/api/chrome-extension/autopair', '/api/chrome-extension/autopair/requests', '/api/chrome-extension/autopair/absent']) {
    const res = await call('POST', path, { origin: EXT_ORIGIN, headers: RELAYED, body: {} });
    assert.equal(res.status, 403, path);
    assert.equal(res.json.code, 'local_only_route', path);
  }
  const page = await call('GET', '/api/chrome-extension/pages/autopair', { headers: RELAYED });
  assert.equal(page.status, 403);
  assert.equal(page.json.code, 'local_only_route');
});

test('remote: a token paired as remote never reaches the disk-bound features, even on a direct request', async () => {
  auto.resetAutonomous();
  db.prepare('DELETE FROM chrome_autonomous_profiles').run();
  db.prepare('DELETE FROM chrome_autonomous_choice').run();
  const finds: string[] = [];
  const opened: string[] = [];
  auto.setProfileHost({ list: () => DISK, find: (key) => { finds.push(key); return DISK[1]!; }, open: async (p) => { opened.push(p.dir); } });
  const remote = await pairRemote('p'.repeat(32));
  const origin = `chrome-extension://${'p'.repeat(32)}`;
  const stream = openStream(remote.id);
  // Direct (no relay mark): the token still says it is remote, so its profile key is not looked up here.
  assert.equal((await call('POST', '/api/chrome-extension/autonomous/presence', {
    bearer: remote.token, origin,
    body: { profile_key: KEY, label: 'Direct', account: 'sam@direct.test', enabled: true, paused: false, javascript: true, agents: [] },
  })).status, 200);
  stream.off();
  auto.endTokenConnection(remote.id);
  const closed = await agentCall('switch_profile', { profile: 'sam@direct.test' });
  assert.equal(closed.json.code, 'profile_not_connected');
  assert.deepEqual(finds, []);
  assert.deepEqual(opened, []);
  auto.setProfileHost(null);
});
