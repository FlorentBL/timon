/**
 * `/api/gpt-live/codex/*`: only a signed-in person holding `missions:spawn`,
 * and only the owner of a call drives it. Temporary home, a fake app-server.
 */
import { createTestAccount, grantTestPermissions } from '../../../../tests/helpers/accounts.js';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-voice-routes-'));
await import('../../../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { createDaemonAuthMiddleware } = await import('../../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../../users/routes.js');
const { registerCodexRoutes } = await import('./routes.js');
const { createCodexVoice } = await import('./calls.js');
const { codexAuthFile } = await import('./home.js');
const { invalidateSettingsCache, resolve, retiredSettingsInUse, setSetting } = await import('../../../settings.js');
const { SESSION_COOKIE } = await import('../../../users/session.js');
const { dbApi } = await import('../../../db.js');
const { hashPassword } = await import('../../../users/password.js');

const TOKEN = 'witness-daemon-token';
const FAKE = fileURLToPath(new URL('./__fixtures__/fake-app-server.mjs', import.meta.url));

const dir = mkdtempSync(join(tmpdir(), 'voice-routes-'));
// The CLI's own sign-in, as the product resolves it: never the real `~/.codex`.
process.env.CODEX_AUTH_DIR = dir;
writeFileSync(join(dir, 'auth.json'), JSON.stringify({ tokens: { access_token: 'x' } }));
let spawned = 0;
let cliVersion: string | null = 'codex-cli 0.179.0';
const voice = createCodexVoice({
  launcher: {
    version: async () => cliVersion,
    spawn: (_args, options) => {
      spawned += 1;
      return spawn(process.execPath, [FAKE, 'ok', join(dir, 'log.jsonl')], { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
    },
  },
  authFile: codexAuthFile,
  homeRoot: join(dir, 'runs'),
  limits: { pollWaitMs: 50 },
});

const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerCodexRoutes(app, voice);

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address() as AddressInfo;
test.after(async () => { server.close(); await voice.dispose(); });

async function call(method: string, path: string, opts: { body?: unknown; cookie?: string; bearer?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = `${SESSION_COOKIE}=${encodeURIComponent(opts.cookie)}`;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers, ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) as Record<string, unknown> : null, res };
}

function sessionCookie(res: Response): string {
  const line = res.headers.getSetCookie().find((l) => l.startsWith(`${SESSION_COOKIE}=`));
  assert.ok(line);
  return decodeURIComponent(line.split(';')[0]!.slice(SESSION_COOKIE.length + 1));
}

async function account(email: string, isSuperadmin: boolean): Promise<{ id: string; cookie: string }> {
  const user = createTestAccount(dbApi, { email, name: email, passwordHash: await hashPassword('a-long-secret'), isSuperadmin });
  const login = await call('POST', '/api/auth/login', { body: { email, password: 'a-long-secret' } });
  assert.equal(login.status, 200);
  return { id: user.id, cookie: sessionCookie(login.res) };
}

const setup = await call('POST', '/api/auth/setup', {
  body: { email: 'admin@example.com', name: 'Admin', password: 'admin-secret' },
});
assert.equal(setup.status, 201);
const admin = sessionCookie(setup.res);
const ada = await account('ada@example.com', false);
const mute = await account('mute@example.com', false);
grantTestPermissions(dbApi, ada.id, ['missions:spawn']);
grantTestPermissions(dbApi, mute.id, ['missions:spawn', '-missions:spawn']);

const ID = '00000000-0000-4000-8000-000000000000';
const ROUTES: Array<[string, string, unknown?]> = [
  ['GET', '/api/gpt-live/codex/status'],
  ['POST', '/api/gpt-live/codex/calls', { sdp: 'v=0 offer' }],
  ['GET', `/api/gpt-live/codex/calls/${ID}/events`],
  ['POST', `/api/gpt-live/codex/calls/${ID}/speech`, { text: 'x', kind: 'answer' }],
  ['POST', `/api/gpt-live/codex/calls/${ID}/delegations`, { delegationId: 'h1', missionId: 'm', request: 'x', fallback: 'x' }],
  ['POST', `/api/gpt-live/codex/calls/${ID}/visibility`, { hidden: true }],
  ['DELETE', `/api/gpt-live/codex/calls/${ID}`],
];

test('an anonymous caller, the daemon token and a user without the right are refused everywhere', async () => {
  for (const [method, path, body] of ROUTES) {
    assert.equal((await call(method, path, { body })).status, 401, `${method} ${path}`);
    assert.equal((await call(method, path, { body, bearer: TOKEN })).status, 403, `${method} ${path}`);
    assert.equal((await call(method, path, { body, cookie: mute.cookie })).status, 403, `${method} ${path}`);
  }
  assert.equal(spawned, 0);
});

test('a call needs the module on, an offer and a bounded history', async () => {
  const body = { sdp: 'v=0 offer' };
  const off = await call('POST', '/api/gpt-live/codex/calls', { cookie: admin, body });
  assert.equal(off.json?.code, 'gpt_live_disabled');
  assert.deepEqual(setSetting('TIMON_GPT_LIVE_ENABLED', '1'), { ok: true });
  const tooMany = Array.from({ length: 41 }, () => ({ role: 'user', text: 'x' }));
  for (const wrong of [{}, { ...body, history: tooMany }, { ...body, history: [{ role: 'system', text: 'x' }] }]) {
    assert.equal((await call('POST', '/api/gpt-live/codex/calls', { cookie: admin, body: wrong })).status, 400);
  }
  assert.equal(spawned, 0);
  const status = await call('GET', '/api/gpt-live/codex/status', { cookie: admin });
  assert.deepEqual(status.json, { state: 'ready', version: '0.179.0', required: '0.179.0' });
});

// Someone who used the voice with an API key, before it was withdrawn.
test('a stored choice of connection is ignored, and without the Codex CLI the call says what is missing', async () => {
  dbApi.setSetting('TIMON_GPT_LIVE_SOURCE', 'api_key');
  invalidateSettingsCache();
  assert.equal(resolve('TIMON_GPT_LIVE_SOURCE'), undefined);
  assert.deepEqual(retiredSettingsInUse(), []);
  cliVersion = null;
  const res = await call('POST', '/api/gpt-live/codex/calls', { cookie: admin, body: { sdp: 'v=0 offer' } });
  cliVersion = 'codex-cli 0.179.0';
  assert.deepEqual([res.status, res.json?.code], [409, 'gpt_live_codex_cli_missing']);
  assert.equal(spawned, 0);
});

test('the owner drives the call; another user, superadmin included, finds none', async () => {
  assert.deepEqual(setSetting('TIMON_GPT_LIVE_PACE', 'fast'), { ok: true });
  const started = await call('POST', '/api/gpt-live/codex/calls', { cookie: ada.cookie, body: { sdp: 'v=0 offer' } });
  assert.equal(started.status, 201);
  assert.equal(started.json?.sdp, 'v=0 answer to v=0 offer');
  const opening = readFileSync(join(dir, 'log.jsonl'), 'utf8').split('\n').find((line) => line.includes('"thread/realtime/start"'));
  assert.match(opening ?? '', /Speaking pace: fast/);
  assert.match(opening ?? '', /a voice provided by OpenAI through Codex/);
  const url = `/api/gpt-live/codex/calls/${started.json?.callId as string}`;

  for (const [method, path, body] of [
    ['GET', `${url}/events`], ['POST', `${url}/speech`, { text: 'x', kind: 'answer' }], ['DELETE', url],
  ] as Array<[string, string, unknown?]>) {
    const res = await call(method, path, { cookie: admin, body });
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.equal(res.json?.code, 'gpt_live_codex_call_not_found');
  }

  assert.deepEqual((await call('GET', `${url}/events?after=0`, { cookie: ada.cookie })).json, { events: [], ended: null });
  assert.equal((await call('GET', `${url}/events?after=-1`, { cookie: ada.cookie })).status, 400);
  assert.equal((await call('POST', `${url}/speech`, { cookie: ada.cookie, body: { text: 'Done.', kind: 'shout' } })).status, 400);
  assert.equal((await call('POST', `${url}/speech`, { cookie: ada.cookie, body: { text: 'Done.', kind: 'answer' } })).status, 204);
  assert.equal((await call('DELETE', url, { cookie: ada.cookie })).status, 204);
  await voice.settled();
});

test('the daemon answers a delegation from a mission the caller may read, and from no other', async (t) => {
  t.mock.method(console, 'info', () => {});
  dbApi.createMission('ada-mission', 'demo.agent', 'voice', undefined, ada.id);
  dbApi.createMission('admin-mission', 'demo.agent', 'private', undefined, null);
  const started = await call('POST', '/api/gpt-live/codex/calls', { cookie: ada.cookie, body: { sdp: 'v=0 offer' } });
  const url = `/api/gpt-live/codex/calls/${started.json?.callId as string}`;
  const name = (missionId: string, extra: Record<string, unknown> = {}) =>
    call('POST', `${url}/delegations`, { cookie: ada.cookie, body: { delegationId: 'h1', missionId, request: 'run the tests', fallback: 'Nothing.', ...extra } });

  for (const missionId of ['admin-mission', 'no-such-mission']) {
    const refused = await name(missionId);
    assert.deepEqual([refused.status, refused.json?.code], [404, 'mission_not_found'], missionId);
  }
  assert.equal((await name('ada-mission', { note: 'x' })).status, 400);
  assert.equal((await call('POST', `${url}/visibility`, { cookie: ada.cookie, body: { hidden: 'yes' } })).status, 400);
  assert.equal((await call('POST', `${url}/visibility`, { cookie: ada.cookie, body: { hidden: true } })).status, 204);
  assert.equal((await call('POST', `${url}/visibility`, { cookie: admin, body: { hidden: true } })).status, 404);

  assert.equal((await name('ada-mission')).status, 204);
  dbApi.insertEvent('ada-mission', 'user', { type: 'user', message: { role: 'user', content: 'run the tests' } });
  dbApi.insertEvent('ada-mission', 'assistant', { type: 'assistant', message: { content: [{ type: 'text', text: '**All** green.' }] } });
  const said = (): string[] => readFileSync(join(dir, 'log.jsonl'), 'utf8').split('\n').filter((line) => line.includes('"thread/realtime/appendSpeech"'));
  const before = said().length;
  voice.turnEnded('ada-mission');
  const limit = Date.now() + 5_000;
  while (said().length === before && Date.now() < limit) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.match(said().at(-1) ?? '', /"text":"All green\."/);
  // The page comes back and brings the same answer: it is not said twice.
  assert.equal((await call('POST', `${url}/speech`, { cookie: ada.cookie, body: { text: 'All green.', kind: 'answer', delegationId: 'h1' } })).status, 204);
  assert.equal(said().length, before + 1);
  await call('DELETE', url, { cookie: ada.cookie });
  await voice.settled();
});
