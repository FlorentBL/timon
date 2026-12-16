/**
 * A plugin's request for a Google account, answered on Timon's own page
 * (decision of 04/12/2026): the routes refuse anyone but a signed-in person
 * holding `mcp:manage`, no grant exists before the person's "Allow", the
 * grant covers exactly the scopes asked, and a consent asks the union of the
 * agents' levels, the plugins' scopes in use and the request, without raising
 * the agents' levels.
 */
import { createTestAccount } from '../../../tests/helpers/accounts.js';
import '../../test-home.js';
import '../../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { dbApi } from '../../db.js';
import { issueMissionApiToken } from '../../users/api-tokens.js';
import { hashSessionToken, SESSION_COOKIE } from '../../users/session.js';
import { resolveMasterKey } from '../../secrets/key.js';
import { createDaemonAuthMiddleware } from '../http/auth.js';
import { registerRoutes as registerAgentRoutes } from '../agents/routes.js';
import { OAUTH_CALLBACK_PATH, registerOAuthFlowCompletion, resetOAuthFlowsForTests } from '../../oauth.js';
import type { GoogleCallerScope } from '../../plugins/google-facade.js';
import { registerGoogleRoutes } from './routes.js';
import { completeGoogleConsent } from './flow.js';
import { accountId, clearGoogleAccountsForTests, getGoogleAccount, saveGoogleConsent } from './accounts.js';
import { resetGoogleAgentClientForTests } from './client.js';
import { googlePluginApi } from './plugin-api.js';
import { addGooglePluginGrant, getGooglePluginGrant, listGooglePluginGrants, revokeGooglePluginGrant } from './plugin-grants.js';
import { NO_LEVELS } from './scopes.js';

resolveMasterKey({ keyring: null });
process.env.TIMON_GOOGLE_AGENT_CLIENT_ID = '1234-devclient.apps.googleusercontent.com';
process.env.TIMON_GOOGLE_AGENT_CLIENT_SECRET = 'GOCSPX-not-a-real-secret';
resetGoogleAgentClientForTests();

const A = 'https://www.googleapis.com/auth/';
const CLIENT_ID = '1234-devclient.apps.googleusercontent.com';

const admin = createTestAccount(dbApi, { email: 'consent-admin@example.test', name: 'Admin', passwordHash: 'unused', isSuperadmin: true });
const other = createTestAccount(dbApi, { email: 'consent-other@example.test', name: 'Other', passwordHash: 'unused', isSuperadmin: true });
const viewer = createTestAccount(dbApi, { email: 'consent-viewer@example.test', name: 'Viewer', passwordHash: 'unused' });
const cookies = { admin: randomUUID(), other: randomUUID(), viewer: randomUUID() };
dbApi.createSession({ tokenHash: hashSessionToken(cookies.admin), userId: admin.id, expiresAt: Date.now() + 600_000 });
dbApi.createSession({ tokenHash: hashSessionToken(cookies.other), userId: other.id, expiresAt: Date.now() + 600_000 });
dbApi.createSession({ tokenHash: hashSessionToken(cookies.viewer), userId: viewer.id, expiresAt: Date.now() + 600_000 });
const missionId = randomUUID();
dbApi.createMission(missionId, 'google-agent', 'test', undefined, admin.id);
const missionToken = issueMissionApiToken(missionId);

let tokenAnswer: () => Response = () => Response.json({});
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url === 'https://oauth2.googleapis.com/token') return tokenAnswer();
  return realFetch(input, init);
};

const app = express();
app.use(createDaemonAuthMiddleware({ required: true, token: 'google-daemon' }));
app.use(express.json());
registerAgentRoutes(app);
registerGoogleRoutes(app);
const disposeCompletion = registerOAuthFlowCompletion('google', completeGoogleConsent);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.close(); globalThis.fetch = realFetch; disposeCompletion(); });

type Who = 'anonymous' | 'admin' | 'other' | 'viewer' | 'mission' | 'daemon';
async function call(who: Who, method: string, path: string, body?: unknown) {
  const h: Record<string, string> = { 'content-type': 'application/json' };
  if (who === 'admin' || who === 'other' || who === 'viewer') h.cookie = `${SESSION_COOKIE}=${cookies[who]}`;
  if (who === 'mission') h.authorization = `Bearer ${missionToken}`;
  if (who === 'daemon') h.authorization = 'Bearer google-daemon';
  const res = await fetch(`${base}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

function idToken(sub: string, email: string): string {
  const claims = { iss: 'https://accounts.google.com', aud: CLIENT_ID, sub, email, exp: Math.floor(Date.now() / 1000) + 600 };
  return `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
}

function scopeOf(over: Partial<GoogleCallerScope> = {}): GoogleCallerScope {
  return {
    pluginId: 'tmail', pluginLabel: 'Tmail', declared: ['gmail.readonly', 'gmail.compose', 'gmail.modify'],
    ownerUserId: admin.id, person: true, ...over,
  };
}

function reset(): void {
  clearGoogleAccountsForTests();
  resetOAuthFlowsForTests();
  for (const g of listGooglePluginGrants()) revokeGooglePluginGrant(g.account, g.plugin);
}

async function requestId(over: Partial<GoogleCallerScope> = {}, email = 'rom@example.com'): Promise<string> {
  const consent = await googlePluginApi.open(scopeOf(over)).requestScopes({ email });
  return new URLSearchParams(String(consent.url).split('?')[1]).get('consent') ?? '';
}

test('only a signed-in person with mcp:manage reaches a consent request', async () => {
  reset();
  const id = await requestId();
  for (const [method, body] of [['GET', undefined], ['POST', {}], ['DELETE', undefined]] as const) {
    const path = `/api/google/consents/${id}`;
    assert.equal((await call('anonymous', method, path, body)).status, 401, `anonymous ${method}`);
    const daemon = await call('daemon', method, path, body);
    assert.equal(daemon.status, 403, `daemon token ${method}`);
    assert.equal(daemon.json.code, 'person_required');
    assert.equal((await call('mission', method, path, body)).status, 403, `mission ${method}`);
    assert.equal((await call('viewer', method, path, body)).status, 403, `viewer ${method}`);
  }
  // The plugin acted for the admin: another person does not see the request.
  const foreign = await call('other', 'GET', `/api/google/consents/${id}`);
  assert.equal(foreign.status, 404);
  assert.equal(foreign.json.code, 'google_consent_not_found');
  assert.equal(listGooglePluginGrants().length, 0);
});

test('the page names the plugin, the address and the scopes; a refusal grants nothing', async () => {
  reset();
  const id = await requestId();
  const page = await call('admin', 'GET', `/api/google/consents/${id}`);
  assert.equal(page.status, 200, JSON.stringify(page.json));
  assert.deepEqual(page.json.plugin, { id: 'tmail', name: 'Tmail' });
  assert.equal(page.json.email, 'rom@example.com');
  assert.equal(page.json.account, null);
  assert.deepEqual(page.json.scopes, ['gmail.compose', 'gmail.modify', 'gmail.readonly']);
  assert.equal((await call('admin', 'DELETE', `/api/google/consents/${id}`)).status, 200);
  assert.equal((await call('admin', 'GET', `/api/google/consents/${id}`)).status, 404, 'single use');
  assert.equal(listGooglePluginGrants().length, 0);
});

test('without the click, a Google consent grants the plugin nothing', async () => {
  reset();
  await requestId();
  // The same account connected from the connector page: no plugin in the flow.
  const start = await call('admin', 'POST', '/api/google/accounts', { levels: { gmail: 'organize' } });
  const state = new URL(String(start.json.authorize_url)).searchParams.get('state') ?? '';
  tokenAnswer = () => Response.json({
    access_token: 'at', refresh_token: 'rt', expires_in: 3599, token_type: 'Bearer',
    scope: `openid ${A}userinfo.email ${A}gmail.readonly ${A}gmail.compose ${A}gmail.modify`, id_token: idToken('sub-rom', 'rom@example.com'),
  });
  const cb = await fetch(`${base}${OAUTH_CALLBACK_PATH}?${new URLSearchParams({ state, code: 'c' })}`);
  assert.equal(cb.status, 200);
  assert.equal(getGooglePluginGrant(accountId('sub-rom'), 'tmail'), null);
  assert.equal((await googlePluginApi.open(scopeOf()).accounts()).length, 0);
});

test('Allow on a new account: Google\'s consent, then the grant for exactly these scopes, agents\' levels untouched', async () => {
  reset();
  const id = await requestId();
  const allow = await call('admin', 'POST', `/api/google/consents/${id}`, {});
  assert.equal(allow.status, 200, JSON.stringify(allow.json));
  const url = new URL(String(allow.json.authorize_url));
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.searchParams.get('login_hint'), 'rom@example.com');
  assert.deepEqual(url.searchParams.get('scope')?.split(' ').sort(), [
    `${A}gmail.compose`, `${A}gmail.modify`, `${A}gmail.readonly`, `${A}userinfo.email`, 'openid',
  ].sort());
  assert.equal((await call('admin', 'GET', `/api/google/consents/${id}`)).status, 404, 'used by the click');

  tokenAnswer = () => Response.json({
    access_token: 'at', refresh_token: 'rt', expires_in: 3599, token_type: 'Bearer',
    scope: `openid ${A}userinfo.email ${A}gmail.readonly ${A}gmail.compose ${A}gmail.modify`, id_token: idToken('sub-rom', 'rom@example.com'),
  });
  const cb = await fetch(`${base}${OAUTH_CALLBACK_PATH}?${new URLSearchParams({ state: url.searchParams.get('state') ?? '', code: 'c' })}`);
  assert.equal(cb.status, 200, await cb.text());
  const grant = getGooglePluginGrant(accountId('sub-rom'), 'tmail');
  assert.deepEqual(grant?.scopes, [`${A}gmail.compose`, `${A}gmail.modify`, `${A}gmail.readonly`]);
  assert.deepEqual(getGoogleAccount(accountId('sub-rom'))?.levels, NO_LEVELS, 'a plugin\'s consent does not raise the agents\' levels');
  const seen = await googlePluginApi.open(scopeOf()).accounts();
  assert.deepEqual(seen.map((a) => a.email), ['rom@example.com']);
});

test('Allow on an account Google already granted: the grant at once, no trip to Google', async () => {
  reset();
  saveGoogleConsent({
    identity: { sub: 'sub-rom', email: 'rom@example.com' },
    tokens: { access_token: 'at', refresh_token: 'rt', token_type: 'Bearer', expires_at: Date.now() + 3600_000,
      scope: `openid ${A}userinfo.email ${A}gmail.readonly ${A}gmail.compose ${A}gmail.modify` },
    levels: { gmail: 'read', calendar: 'none', drive: 'none' }, requestedScopes: [], connectedBy: admin.id,
  });
  const id = await requestId();
  const page = await call('admin', 'GET', `/api/google/consents/${id}`);
  assert.equal(page.json.account, accountId('sub-rom'));
  const allow = await call('admin', 'POST', `/api/google/consents/${id}`, {});
  assert.equal(allow.status, 200);
  assert.equal(allow.json.authorize_url, null);
  assert.equal(getGooglePluginGrant(accountId('sub-rom'), 'tmail')?.scopes.length, 3);
});

test('a later consent for the agents keeps asking the scopes a plugin relies on', async () => {
  reset();
  const rom = saveGoogleConsent({
    identity: { sub: 'sub-rom', email: 'rom@example.com' },
    tokens: { access_token: 'at', refresh_token: 'rt', token_type: 'Bearer', expires_at: Date.now() + 3600_000,
      scope: `openid ${A}userinfo.email ${A}gmail.readonly ${A}gmail.compose ${A}gmail.modify` },
    levels: { gmail: 'read', calendar: 'none', drive: 'none' }, requestedScopes: [], connectedBy: admin.id,
  });
  addGooglePluginGrant(rom.id, 'tmail', [`${A}gmail.readonly`, `${A}gmail.compose`, `${A}gmail.modify`], admin.id);
  const raise = await call('admin', 'POST', `/api/google/accounts/${rom.id}/scopes`, { levels: { gmail: 'read', drive: 'read' } });
  const scopes = new URL(String(raise.json.authorize_url)).searchParams.get('scope')?.split(' ') ?? [];
  assert.ok(scopes.includes(`${A}drive.readonly`));
  assert.ok(scopes.includes(`${A}gmail.modify`), 'Tmail\'s scope kept, though the agents only read Gmail');

  // The grants, as the connector page lists and withdraws them.
  const list = await call('admin', 'GET', `/api/google/accounts/${rom.id}/plugins`);
  assert.deepEqual((list.json.plugins as { plugin: string; scopes: string[] }[]).map((p) => [p.plugin, p.scopes]),
    [['tmail', ['gmail.compose', 'gmail.modify', 'gmail.readonly']]]);
  assert.equal((await call('anonymous', 'GET', `/api/google/accounts/${rom.id}/plugins`)).status, 401);
  assert.equal((await call('anonymous', 'DELETE', `/api/google/accounts/${rom.id}/plugins/tmail`)).status, 401);
  assert.equal((await call('admin', 'DELETE', `/api/google/accounts/${rom.id}/plugins/tmail`)).status, 200);
  assert.equal((await call('admin', 'DELETE', `/api/google/accounts/${rom.id}/plugins/tmail`)).status, 404);
  assert.equal(getGooglePluginGrant(rom.id, 'tmail'), null);
});
