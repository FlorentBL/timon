/**
 * The automatic pairing and the shared settings: every refusal first (anonymous, wrong credential, wrong profile,
 * used, expired), then what must pass. Witness server on 127.0.0.1:0, never :3000; no real browser is read or started.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const HOME = mkdtempSync(join(tmpdir(), 'timon-chrome-pair-'));
process.env.TIMON_HOME = HOME;
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const EXT = 'a'.repeat(32);
const STRANGER_EXT = 'c'.repeat(32);
process.env.TIMON_CHROME_EXTENSION_IDS = EXT;
writeFileSync(join(HOME, 'timon.config.json'), JSON.stringify({ version: 1, authThrottle: { maxAttempts: 200, windowMs: 60_000, lockoutMs: 150, maxLockoutMs: 300 } }));

await import('../../../tests/helpers/paid-license.js');
const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { registerChromeExtensionRoutes } = await import('./routes.js');
const { registerAutonomousRoutes } = await import('./autonomous-routes.js');
const { registerPairingRoutes } = await import('./pairing-routes.js');
const auto = await import('../../chrome-extension/autonomous.js');
const pair = await import('../../chrome-extension/autopair.js');
const { dbApi, db } = await import('../../db.js');
const { hashSessionToken, SESSION_COOKIE } = await import('../../users/session.js');
const { extensionIdOfKey, TIMON_EXTENSION_ID } = await import('../../chrome-extension/extension-id.js');
const { readFileSync } = await import('node:fs');
const { APP_RELAY_HEADER } = await import('../../http-peer.js');

const TOKEN = 'witness-daemon-token';
const PASSWORD = 'super-secret';
const EXT_ORIGIN = `chrome-extension://${EXT}`;

const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerChromeExtensionRoutes(app, { synthesize: null });
registerAutonomousRoutes(app);
// The external-extension entry goes to an in-memory disk of a fake home, never to the real browsers; the store id is switched per test.
const everywhereEnv: NodeJS.ProcessEnv = {};
const everywhereFiles = new Map<string, string>();
const fakeChrome = { key: 'chrome' as const, name: 'Google Chrome', userDataDir: '/fake/Library/Application Support/Google/Chrome', launcher: 'Google Chrome' };
registerPairingRoutes(app, {
  ctx: { platform: 'darwin', home: '/fake', env: everywhereEnv },
  io: {
    detected: (b) => b.key === fakeChrome.key,
    readFile: (path) => everywhereFiles.get(path) ?? null,
    writeFile: (path, content) => { everywhereFiles.set(path, content); },
    removeFile: (path) => { everywhereFiles.delete(path); },
    regGet: async () => null, regSet: async () => {}, regDelete: async () => {},
  },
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
  let json: Record<string, unknown> = {};
  try { json = text ? JSON.parse(text) as Record<string, unknown> : {}; } catch { /* a page */ }
  return { status: res.status, json, text, res };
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
const MISSION = '77777777-7777-4777-8777-777777777777';
dbApi.createMission(MISSION, 'pair-agent', 'hello', undefined, user.id);
const agentToken = 'mission-token-pairing';
dbApi.createApiToken({ tokenHash: hashSessionToken(agentToken), userId: user.id, scope: 'mission', label: 'test', missionId: MISSION });

async function authorize(): Promise<{ id: string; token: string }> {
  const res = await call('POST', '/api/chrome-extension/authorize', { cookie: robin, body: { extension_id: EXT } });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  return { id: String(res.json.id), token: String(res.json.token) };
}

const chromeBrowser = { key: 'chrome' as const, name: 'Google Chrome', userDataDir: '/x', launcher: 'Google Chrome' };
const DISK = [
  { browser: chromeBrowser, dir: 'Default', name: 'Personal', email: 'sam@home.test' },
  { browser: chromeBrowser, dir: 'Profile 2', name: 'Work', email: 'sam@work.test' },
];
const KEY_WORK = 'timon-wwwwwwwwwwwwwwwwwwww';
const KEY_HOME = 'timon-hhhhhhhhhhhhhhhhhhhh';
/** A fake machine: which key lives in which folder. */
function machine(keys: Record<string, number>, onOpen: (url: string | undefined, dir: string) => Promise<void> = async () => {}) {
  const opened: Array<{ dir: string; url?: string }> = [];
  auto.setProfileHost({
    list: () => DISK,
    find: (key) => (key in keys ? DISK[keys[key]!]! : null),
    open: async (p, url) => { opened.push({ dir: p.dir, ...(url ? { url } : {}) }); await onOpen(url, p.dir); },
  });
  return opened;
}
const forgetProfiles = () => { db.prepare('DELETE FROM chrome_autonomous_profiles').run(); db.prepare('DELETE FROM chrome_autonomous_choice').run(); };
const autopair = (code: string, key: string, origin: string | null = EXT_ORIGIN) => call('POST', '/api/chrome-extension/autopair', { ...(origin ? { origin } : {}), body: { code, profile_key: key, name: 'Work' } });

test('the manifest key gives the extension id the daemon knows', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../../../extensions/chrome/manifest.json', import.meta.url), 'utf8')) as { key: string };
  assert.equal(extensionIdOfKey(manifest.key), TIMON_EXTENSION_ID);
});

test('pairing pages: served to anyone on the loopback, read-only, with a CSP that forbids inline script', async () => {
  for (const path of ['autopair', 'install', 'autopair.js']) {
    const res = await call('GET', `/api/chrome-extension/pages/${path}`);
    assert.equal(res.status, 200, path);
    assert.match(String(res.res.headers.get('content-security-policy')), /script-src 'self'/);
    assert.equal(res.res.headers.get('cache-control'), 'no-store');
    assert.equal(res.res.headers.get('set-cookie'), null);
  }
  assert.equal((await call('POST', '/api/chrome-extension/pages/autopair', { body: {} })).status, 405);
  const page = (await call('GET', '/api/chrome-extension/pages/autopair')).text;
  assert.doesNotMatch(page, /<script>[^<]/, 'no inline script');
  assert.match((await call('GET', '/api/chrome-extension/pages/autopair.js')).text, /replaceState/, 'the code is erased from the address bar');
});

test('autopair: anonymous callers, a page without an extension origin and a foreign extension are refused', async () => {
  const { code } = pair.issueAutopairCode(user.id, 'chrome', 'Profile 2');
  machine({ [KEY_WORK]: 1 });
  assert.equal((await autopair(code, KEY_WORK, null)).status, 403, 'no origin: a web page or a script');
  assert.equal((await autopair(code, KEY_WORK, 'http://127.0.0.1:9999')).status, 403, 'a web page claiming to be a loopback client');
  assert.equal((await autopair(code, KEY_WORK, `chrome-extension://${STRANGER_EXT}`)).status, 401, 'another extension of the same browser');
  assert.equal((await call('POST', '/api/chrome-extension/autopair', { bearer: TOKEN, body: { code, profile_key: KEY_WORK } })).status, 403, 'the daemon token is not an extension');
  // The code survived all of that: it is still good for the right extension in the right profile.
  const ok = await autopair(code, KEY_WORK);
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
  assert.match(String(ok.json.token), /^tcx_/);
});

test('autopair: a code is single-use, lapses after 60 s, and pairs only the profile it was issued for', async () => {
  machine({ [KEY_WORK]: 1, [KEY_HOME]: 0 });
  const once_ = pair.issueAutopairCode(user.id, 'chrome', 'Profile 2');
  assert.equal((await autopair(once_.code, KEY_WORK)).status, 201);
  assert.equal((await autopair(once_.code, KEY_WORK)).status, 401, 'used');

  const old = pair.issueAutopairCode(user.id, 'chrome', 'Profile 2', Date.now() - 61_000);
  assert.equal((await autopair(old.code, KEY_WORK)).status, 401, 'expired');

  // A code read off a command line, replayed from another profile's extension: refused AND burnt.
  const bound = pair.issueAutopairCode(user.id, 'chrome', 'Profile 2');
  assert.equal((await autopair(bound.code, KEY_HOME)).status, 401, 'wrong profile');
  assert.equal((await autopair(bound.code, KEY_WORK)).status, 401, 'burnt by the wrong attempt');

  // A key not on disk yet is "ask again", the code stays good.
  const early = pair.issueAutopairCode(user.id, 'chrome', 'Profile 2');
  machine({});
  assert.equal((await autopair(early.code, KEY_WORK)).status, 409);
  machine({ [KEY_WORK]: 1 });
  assert.equal((await autopair(early.code, KEY_WORK)).status, 201);

  // Only a hash is kept.
  const row = JSON.stringify(db.prepare('SELECT * FROM chrome_autopair_codes').all());
  assert.doesNotMatch(row, new RegExp(early.code.replace('-', '')));
});

test('switch_profile on a profile with the extension unpaired: the daemon opens its pairing page, the extension redeems, the command goes on', async () => {
  auto.resetAutonomous();
  forgetProfiles();
  machine({ [KEY_WORK]: 1 }, async (url) => {
    assert.match(String(url), /\/api\/chrome-extension\/pages\/autopair#c=[0-9A-Z]{5}-[0-9A-Z]{5}$/);
    // What the page and the extension do: redeem the code, then connect.
    const code = String(url).split('#c=')[1]!;
    setTimeout(async () => {
      const granted = await autopair(code, KEY_WORK);
      const tokenId = String(granted.json.id);
      auto.subscribeConnection(tokenId, () => {});
      await call('POST', '/api/chrome-extension/autonomous/presence', { bearer: String(granted.json.token), origin: EXT_ORIGIN, body: { profile_key: KEY_WORK, label: 'Work', account: null, enabled: false, paused: false, javascript: false, agents: [] } });
    }, 20);
  });
  const res = await call('POST', '/api/chrome-agent/call', { bearer: agentToken, body: { tool: 'switch_profile', args: { profile: 'sam@work.test' } } });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.match(JSON.stringify(res.json), /Now using Work <sam@work\.test>/);
});

test('switch_profile on a profile with no extension: the page says so, the agent is told at once to explain in a sentence', async () => {
  auto.resetAutonomous();
  forgetProfiles();
  machine({}, async (url) => {
    const code = String(url).split('#c=')[1]!;
    setTimeout(() => { void call('POST', '/api/chrome-extension/autopair/absent', { origin: base, body: { code } }); }, 20);
  });
  const started = Date.now();
  const res = await call('POST', '/api/chrome-agent/call', { bearer: agentToken, body: { tool: 'switch_profile', args: { profile: 'sam@home.test' } } });
  assert.equal(res.status, 409);
  assert.equal(res.json.code, 'profile_not_paired');
  assert.match(String(res.json.error), /not installed/);
  assert.match(String(res.json.error), /in one sentence/);
  assert.ok(Date.now() - started < 5_000, 'no wait for the full timeout');
  // The page's own call is same-origin only.
  assert.equal((await call('POST', '/api/chrome-extension/autopair/absent', { body: { code: 'AAAAA-AAAAA' } })).status, 403);
  assert.equal((await call('POST', '/api/chrome-extension/autopair/absent', { origin: 'http://evil.test', body: { code: 'AAAAA-AAAAA' } })).status, 403);
});

test('pairing request: asking gets nothing, only a signed-in person approves, the token is handed over once', async () => {
  const keyed = { profile_key: 'timon-rrrrrrrrrrrrrrrrrrrr', label: 'Fbl Digital' };
  assert.equal((await call('POST', '/api/chrome-extension/autopair/requests', { body: keyed })).status, 403, 'a page without an extension origin');
  assert.equal((await call('POST', '/api/chrome-extension/autopair/requests', { origin: `chrome-extension://${STRANGER_EXT}`, body: keyed })).status, 403, 'a stranger extension');
  const made = await call('POST', '/api/chrome-extension/autopair/requests', { origin: EXT_ORIGIN, body: keyed });
  assert.equal(made.status, 201);
  const id = String(made.json.id);
  const secret = String(made.json.secret);
  const claim = (s = secret, origin = EXT_ORIGIN) => call('POST', `/api/chrome-extension/autopair/requests/${id}/claim`, { origin, body: { secret: s } });
  assert.deepEqual((await claim()).json, { status: 'pending' });
  assert.equal((await claim('0'.repeat(48))).status, 404, 'a guess');
  assert.equal((await claim(secret, `chrome-extension://${STRANGER_EXT}`)).status, 404, 'another extension cannot collect it');

  // Deciding: not anonymous, not a mission, not the daemon-as-extension.
  const decide = (opts: { cookie?: string; bearer?: string }) => call('POST', `/api/chrome-extension/pair-requests/${id}`, { ...opts, body: { decision: 'allow' } });
  assert.equal((await decide({})).status, 401);
  assert.equal((await decide({ bearer: agentToken })).status, 403, 'an agent cannot approve its own access');
  const paired = await authorize();
  assert.equal((await decide({ bearer: paired.token })).status, 401, 'an extension token is not a session on this route');
  assert.equal((await call('GET', '/api/chrome-extension/pair-requests', {})).status, 401);
  const listed = await call('GET', '/api/chrome-extension/pair-requests', { cookie: robin });
  assert.equal((listed.json.requests as unknown[]).length, 1);
  assert.deepEqual((await claim()).json, { status: 'pending' });

  assert.equal((await decide({ cookie: robin })).status, 200);
  const got = await claim();
  assert.equal(got.json.status, 'approved');
  assert.match(String(got.json.token), /^tcx_/);
  assert.equal((await claim()).status, 404, 'handed over once');
  assert.equal((await decide({ cookie: robin })).status, 404, 'decided once');
});

test('pairing request: a card in the control room of a paired profile decides it; a refusal gives nothing; at most 3 wait', async () => {
  const paired = await authorize();
  const made = await call('POST', '/api/chrome-extension/autopair/requests', { origin: EXT_ORIGIN, body: { profile_key: 'timon-qqqqqqqqqqqqqqqqqqqq', label: 'Second' } });
  const id = String(made.json.id);
  const pending = await call('GET', '/api/chrome-extension/pending', { bearer: paired.token, origin: EXT_ORIGIN });
  const card = (pending.json.cards as Array<{ id: string; detail?: string }>).find((c) => c.id === `pair:${id}`);
  assert.ok(card, 'the request shows as a card');
  assert.match(String(card!.detail), /Second/);
  const answered = await call('POST', `/api/chrome-extension/pending/pair:${id}/answer`, { bearer: paired.token, origin: EXT_ORIGIN, body: { decision: 'deny' } });
  assert.equal(answered.status, 200, JSON.stringify(answered.json));
  assert.deepEqual((await call('POST', `/api/chrome-extension/autopair/requests/${id}/claim`, { origin: EXT_ORIGIN, body: { secret: String(made.json.secret) } })).json, { status: 'denied' });

  for (const n of ['a', 'b', 'c']) assert.equal((await call('POST', '/api/chrome-extension/autopair/requests', { origin: EXT_ORIGIN, body: { profile_key: `timon-${n.repeat(20)}`, label: n } })).status, 201);
  assert.equal((await call('POST', '/api/chrome-extension/autopair/requests', { origin: EXT_ORIGIN, body: { profile_key: `timon-${'d'.repeat(20)}`, label: 'd' } })).status, 429);
});

test('shared settings: only the extension on its token reads and writes them; a change is merged and bumps the revision', async () => {
  const { token } = await authorize();
  for (const method of ['GET', 'PUT'] as const) {
    const opts = { body: { settings: { enabled: true } } };
    assert.equal((await call(method, '/api/chrome-extension/agents-settings', opts)).status, 401, 'anonymous');
    assert.equal((await call(method, '/api/chrome-extension/agents-settings', { ...opts, bearer: TOKEN })).status, 401, 'daemon token');
    assert.equal((await call(method, '/api/chrome-extension/agents-settings', { ...opts, cookie: robin })).status, 401, 'session');
    assert.equal((await call(method, '/api/chrome-extension/agents-settings', { ...opts, bearer: agentToken })).status, 401, 'an agent cannot enable its own access');
  }
  const ext = { bearer: token, origin: EXT_ORIGIN };
  assert.deepEqual((await call('GET', '/api/chrome-extension/agents-settings', ext)).json, { rev: 0, settings: null });
  const put = await call('PUT', '/api/chrome-extension/agents-settings', { ...ext, body: { settings: { enabled: true, blocked: { 'bank.example': { agent: 'user' } } } } });
  assert.equal(put.status, 200);
  assert.equal(put.json.rev, 1);
  const put2 = await call('PUT', '/api/chrome-extension/agents-settings', { ...ext, body: { settings: { ask: true } } });
  assert.equal(put2.json.rev, 2);
  assert.deepEqual((await call('GET', '/api/chrome-extension/agents-settings', ext)).json, {
    rev: 2, settings: { enabled: true, ask: true, javascript: false, blocked: { 'bank.example': { agent: 'user' } } },
  });
  // Unknown fields and bad site names are refused; the pause is never shared.
  assert.equal((await call('PUT', '/api/chrome-extension/agents-settings', { ...ext, body: { settings: { paused: true } } })).status, 400);
  assert.equal((await call('PUT', '/api/chrome-extension/agents-settings', { ...ext, body: { settings: { blocked: { '../x': {} } } } })).status, 400);
});

test('add to all my profiles: anonymous, agents and extension tokens are refused; nothing is written without a store id', async () => {
  const { token } = await authorize();
  for (const [method, path] of [['GET', '/api/chrome-extension/everywhere'], ['POST', '/api/chrome-extension/everywhere'], ['DELETE', '/api/chrome-extension/everywhere'], ['POST', '/api/chrome-extension/connect-profiles']] as const) {
    assert.equal((await call(method, path, { body: {} })).status, 401, `${method} ${path} anonymous`);
    assert.equal((await call(method, path, { bearer: agentToken, body: {} })).status, 403, `${path} agent`);
    assert.equal((await call(method, path, { bearer: token, origin: EXT_ORIGIN, body: {} })).status, 401, `${path} extension token`);
  }
  const status = await call('GET', '/api/chrome-extension/everywhere', { cookie: robin });
  assert.equal(status.status, 200);
  assert.deepEqual(status.json, { available: false, placed: false, browsers: [] });
  // Without a store id (the extension is not published) nothing is written, and the answer names the alternative.
  const refused = await call('POST', '/api/chrome-extension/everywhere', { cookie: robin, body: {} });
  assert.equal(refused.status, 409);
  assert.equal(refused.json.code, 'no_extension_source');
  assert.equal(everywhereFiles.size, 0);
});

test('add to all my profiles: with a store id the entry is written, shown on the profiles list, and removed again', async () => {
  auto.resetAutonomous();
  forgetProfiles();
  // No profile on this fake machine: nothing is watched in the background once the entry is written.
  auto.setProfileHost({ list: () => [], find: () => null, open: async () => {} });
  everywhereEnv.TIMON_CHROME_WEB_STORE_ID = 'abcdefghijklmnopabcdefghijklmnop';
  try {
    const on = await call('POST', '/api/chrome-extension/everywhere', { cookie: robin, body: {} });
    assert.equal(on.status, 200, JSON.stringify(on.json));
    assert.equal(on.json.placed, true);
    assert.deepEqual([...everywhereFiles.keys()], ['/fake/Library/Application Support/Google/Chrome/External Extensions/abcdefghijklmnopabcdefghijklmnop.json']);
    const list = await call('GET', '/api/chrome-extension/profiles', { cookie: robin });
    assert.equal((list.json.everywhere as { placed: boolean }).placed, true);
    const off = await call('DELETE', '/api/chrome-extension/everywhere', { cookie: robin });
    assert.equal(off.json.placed, false);
    assert.equal(everywhereFiles.size, 0);
  } finally {
    delete everywhereEnv.TIMON_CHROME_WEB_STORE_ID;
    auto.resetAutonomous();
  }
});

test('connect profiles opens each unpaired profile on the pairing page', async () => {
  auto.resetAutonomous();
  forgetProfiles();
  const opened = machine({}, async () => {});
  const res = await call('POST', '/api/chrome-extension/connect-profiles', { cookie: robin, body: {} });
  assert.equal(res.status, 200);
  assert.equal((res.json.opened as string[]).length, 2);
  assert.ok(opened.every((o) => /pages\/autopair#c=/.test(o.url ?? '')));
});

// ── The one screen: states, "add to this profile", the single autonomy switch ──

test('profiles, add and autonomy: anonymous, agents and extension tokens are refused', async () => {
  const { token } = await authorize();
  for (const [method, path, body] of [
    ['GET', '/api/chrome-extension/profiles', undefined], ['POST', '/api/chrome-extension/profiles/add', { id: 'chrome|Default' }],
    ['GET', '/api/chrome-extension/autonomy', undefined], ['PUT', '/api/chrome-extension/autonomy', { enabled: true, consent: true }],
  ] as const) {
    assert.equal((await call(method, path, { body })).status, 401, `${method} ${path} anonymous`);
    assert.equal((await call(method, path, { bearer: agentToken, body })).status, 403, `${path} agent: it never switches its own access on`);
    assert.equal((await call(method, path, { bearer: token, origin: EXT_ORIGIN, body })).status, 401, `${path} extension token`);
  }
  db.prepare('DELETE FROM chrome_shared_agent_settings').run();
  assert.equal((await call('GET', '/api/chrome-extension/autonomy', { cookie: robin })).json.enabled, true, 'on by default: nothing was ever chosen');
});

test('hello: anonymous, says only what Timon is', async () => {
  const res = await call('GET', '/api/chrome-extension/hello');
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { product: 'timon', pairing: true });
  assert.equal(res.res.headers.get('access-control-allow-origin'), null, 'a web page cannot read it');
  assert.equal((await call('GET', '/api/chrome-extension/hello', { origin: EXT_ORIGIN })).res.headers.get('access-control-allow-origin'), EXT_ORIGIN);
  assert.equal((await call('POST', '/api/chrome-extension/hello', { body: {} })).status, 405);
});

test('hello through the app relay: Timon, but no local pairing there', async () => {
  const relayed = await call('GET', '/api/chrome-extension/hello', { headers: { [APP_RELAY_HEADER]: '1' } });
  assert.equal(relayed.status, 200);
  assert.deepEqual(relayed.json, { product: 'timon', pairing: false }, 'the extension must not take the app for a local daemon');
  assert.deepEqual((await call('GET', '/api/chrome-extension/hello')).json, { product: 'timon', pairing: true });
});

test('autonomy: switching on needs the explicit consent once, writes the shared settings every profile reads, off needs none', async () => {
  db.prepare('DELETE FROM chrome_autonomy_consent').run();
  db.prepare('DELETE FROM chrome_shared_agent_settings').run();
  // On by default; an explicit off is kept, and switching back on is what asks for the consent.
  assert.equal((await call('PUT', '/api/chrome-extension/autonomy', { cookie: robin, body: { enabled: false } })).json.enabled, false, 'off needs no consent');
  assert.equal((await call('GET', '/api/chrome-extension/autonomy', { cookie: robin })).json.enabled, false, 'an explicit off stays off');
  assert.equal((await call('PUT', '/api/chrome-extension/autonomy', { cookie: robin, body: { enabled: true } })).status, 400, 'no consent');
  assert.equal((await call('PUT', '/api/chrome-extension/autonomy', { cookie: robin, body: { enabled: true, consent: false } })).status, 400);
  assert.equal((await call('PUT', '/api/chrome-extension/autonomy', { cookie: robin, body: { enabled: true, extra: 1 } })).status, 400, 'strict body');
  assert.equal((await call('GET', '/api/chrome-extension/autonomy', { cookie: robin })).json.enabled, false, 'a refusal changes nothing');
  const on = await call('PUT', '/api/chrome-extension/autonomy', { cookie: robin, body: { enabled: true, consent: true } });
  assert.equal(on.status, 200);
  assert.equal(on.json.enabled, true);
  assert.equal(typeof on.json.consented_at, 'number');
  const { token } = await authorize();
  const shared = await call('GET', '/api/chrome-extension/agents-settings', { bearer: token, origin: EXT_ORIGIN });
  assert.equal((shared.json.settings as { enabled: boolean }).enabled, true, 'the extensions of every profile read it');
  // Off, then on again: the consent was given once.
  assert.equal((await call('PUT', '/api/chrome-extension/autonomy', { cookie: robin, body: { enabled: false } })).json.enabled, false);
  assert.equal((await call('PUT', '/api/chrome-extension/autonomy', { cookie: robin, body: { enabled: true } })).status, 200);
  await call('PUT', '/api/chrome-extension/autonomy', { cookie: robin, body: { enabled: false } });
});

test('profiles: states per profile, and "add" installs then pairs without a click', async () => {
  auto.resetAutonomous();
  forgetProfiles();
  let installed = false;
  const pages: string[] = [];
  const settleLater = (url: string | undefined) => {
    const code = String(url).split('#c=')[1]!;
    setTimeout(() => {
      const out = pair.redeemAutopairCode(code, TIMON_EXTENSION_ID, 'Work', KEY_WORK, () => ({ browserKey: 'chrome', profileDir: 'Profile 2' }));
      if (!out.ok) return;
      auto.rememberPairedProfile(out.row.id, out.browserKey, out.profileDir, KEY_WORK, 'Work');
      auto.subscribeConnection(out.row.id, () => {});
      auto.announceConnection(out.row.id, user.id, { label: 'Work', account: null, enabled: true, paused: false, javascript: false, agents: [] });
    }, 20);
  };
  auto.setProfileHost({
    list: () => DISK, find: () => DISK[1]!, installed: (p) => p.dir === 'Default' || installed,
    open: async (p, url) => { pages.push(`${p.dir} ${url}`); if (/pages\/autopair#c=/.test(String(url))) settleLater(url); },
  });
  const states = async () => ((await call('GET', '/api/chrome-extension/profiles', { cookie: robin })).json.profiles as Array<{ id: string; state: string; adding: boolean }>);
  let list = await states();
  assert.deepEqual(list.map((p) => [p.id, p.state]), [['chrome|Default', 'installed'], ['chrome|Profile 2', 'not_installed']]);
  assert.equal((await call('GET', '/api/chrome-extension/profiles', { cookie: robin })).json.install && true, true);

  assert.equal((await call('POST', '/api/chrome-extension/profiles/add', { cookie: robin, body: { id: 'chrome|Nowhere' } })).status, 404);
  assert.equal((await call('POST', '/api/chrome-extension/profiles/add', { cookie: robin, body: { id: '../../x|y' } })).status, 400);
  const added = await call('POST', '/api/chrome-extension/profiles/add', { cookie: robin, body: { id: 'chrome|Profile 2' } });
  assert.equal(added.status, 202);
  assert.equal(added.json.started, true);
  assert.equal((await states())[1]!.adding, true, 'the screen shows it is waiting for the install');
  assert.match(pages[0]!, /^Profile 2 http:\/\/127\.0\.0\.1:\d+\/api\/chrome-extension\/pages\/install$/, 'no store id yet: the provisional help page');
  // A second click while it waits starts nothing more.
  assert.equal((await call('POST', '/api/chrome-extension/profiles/add', { cookie: robin, body: { id: 'chrome|Profile 2' } })).json.started, false);
  installed = true; // the person adds the extension in that window
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && (await states())[1]!.state !== 'connected') await new Promise((r) => setTimeout(r, 200));
  list = await states();
  assert.equal(list[1]!.state, 'connected');
  assert.equal(list[1]!.autonomy, true);
  assert.equal(list[1]!.adding, false);
  assert.ok(pages.some((p) => /^Profile 2 .*pages\/autopair#c=/.test(p)), 'then the pairing page, with a one-time code');
  assert.equal((await call('POST', '/api/chrome-extension/profiles/add', { cookie: robin, body: { id: 'chrome|Profile 2' } })).json.started, false, 'already connected');
  auto.setProfileHost(null);
});
