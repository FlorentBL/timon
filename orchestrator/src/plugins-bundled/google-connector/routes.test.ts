/**
 * The Google connector's routes, behind the real auth middleware. Refusals
 * first: an anonymous caller, a mission, a person without `mcp:manage`. Then
 * a whole consent: the authorize URL (static client, loopback redirect even
 * with a public https address, offline access, the levels' scopes only), the
 * code exchanged on the shared callback, the account stored with the scopes
 * Google really granted, and a level change with or without a new consent.
 */
import { createTestAccount } from '../../../tests/helpers/accounts.js';
import '../../test-home.js';
import '../../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { dbApi } from '../../db.js';
import { issueMissionApiToken } from '../../users/api-tokens.js';
import { hashSessionToken, SESSION_COOKIE } from '../../users/session.js';
import { resolveMasterKey } from '../../secrets/key.js';
import { createDaemonAuthMiddleware } from '../http/auth.js';
import { registerRoutes as registerAgentRoutes } from '../agents/routes.js';
import { apiPort } from '../../api-url.js';
import { OAUTH_CALLBACK_PATH, registerOAuthFlowCompletion, resetOAuthFlowsForTests } from '../../oauth.js';
import { registerGoogleRoutes } from './routes.js';
import { completeGoogleConsent } from './flow.js';
import { clearGoogleAccountsForTests, googleAccountRowsForTests, listGoogleAccounts, saveGoogleConsent } from './accounts.js';
import { resetGoogleAgentClientForTests } from './client.js';
import { addGooglePluginGrant, revokeGooglePluginGrant } from './plugin-grants.js';

resolveMasterKey({ keyring: null });
process.env.TIMON_PUBLIC_API_URL = 'https://timon.example.com';

const A = 'https://www.googleapis.com/auth/';
const CLIENT_ID = '1234-devclient.apps.googleusercontent.com';
const CLIENT_SECRET = 'GOCSPX-not-a-real-secret';

const admin = createTestAccount(dbApi, { email: 'google-admin@example.test', name: 'Admin', passwordHash: 'unused', isSuperadmin: true });
const viewer = createTestAccount(dbApi, { email: 'google-viewer@example.test', name: 'Viewer', passwordHash: 'unused' });
const cookies = { admin: randomUUID(), viewer: randomUUID() };
dbApi.createSession({ tokenHash: hashSessionToken(cookies.admin), userId: admin.id, expiresAt: Date.now() + 600_000 });
dbApi.createSession({ tokenHash: hashSessionToken(cookies.viewer), userId: viewer.id, expiresAt: Date.now() + 600_000 });
const missionId = randomUUID();
dbApi.createMission(missionId, 'google-agent', 'test', undefined, admin.id);
const missionToken = issueMissionApiToken(missionId);

/** Google's token endpoint: it records the exchanges and answers what the test set. */
const exchanges: URLSearchParams[] = [];
const revocations: URLSearchParams[] = [];
let tokenAnswer: () => Response = () => Response.json({});
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url === 'https://oauth2.googleapis.com/token') {
    exchanges.push(new URLSearchParams(String(init?.body ?? '')));
    return tokenAnswer();
  }
  if (url === 'https://oauth2.googleapis.com/revoke') {
    revocations.push(new URLSearchParams(String(init?.body ?? '')));
    return new Response('', { status: 200 });
  }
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

type Who = 'anonymous' | 'admin' | 'viewer' | 'mission';
async function call(who: Who, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const h: Record<string, string> = { 'content-type': 'application/json', ...headers };
  if (who === 'admin' || who === 'viewer') h.cookie = `${SESSION_COOKIE}=${cookies[who]}`;
  if (who === 'mission') h.authorization = `Bearer ${missionToken}`;
  const res = await fetch(`${base}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

function withClient(): void {
  process.env.TIMON_GOOGLE_AGENT_CLIENT_ID = CLIENT_ID;
  process.env.TIMON_GOOGLE_AGENT_CLIENT_SECRET = CLIENT_SECRET;
  resetGoogleAgentClientForTests();
}

function idToken(sub: string, email: string): string {
  const claims = { iss: 'https://accounts.google.com', aud: CLIENT_ID, sub, email, exp: Math.floor(Date.now() / 1000) + 600 };
  return `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
}

const ROUTES: [string, string, unknown?][] = [
  ['GET', '/api/google/accounts'],
  ['GET', '/api/google/accounts/0123456789abcdef'],
  ['POST', '/api/google/accounts', { levels: { gmail: 'read' } }],
  ['POST', '/api/google/accounts/0123456789abcdef/scopes', {}],
  ['DELETE', '/api/google/accounts/0123456789abcdef'],
];

test('an anonymous caller is refused everywhere', async () => {
  withClient();
  for (const [method, path, body] of ROUTES) {
    assert.equal((await call('anonymous', method, path, body)).status, 401, `${method} ${path}`);
  }
});

test('a mission is refused everywhere, a person without mcp:manage too', async () => {
  for (const [method, path, body] of ROUTES) {
    assert.equal((await call('mission', method, path, body)).status, 403, `mission ${method} ${path}`);
    assert.equal((await call('viewer', method, path, body)).status, 403, `viewer ${method} ${path}`);
  }
});

test('no client in this build: the connector says so, and refuses to connect', async () => {
  delete process.env.TIMON_GOOGLE_AGENT_CLIENT_ID;
  delete process.env.TIMON_GOOGLE_AGENT_CLIENT_SECRET;
  resetGoogleAgentClientForTests();
  const list = await call('admin', 'GET', '/api/google/accounts');
  assert.equal(list.status, 200);
  assert.deepEqual(
    (({ available, client, misconfigured_setting }) => ({ available, client, misconfigured_setting }))(list.json.connector as Record<string, unknown>),
    { available: false, client: 'none', misconfigured_setting: null },
    'the app hides the connector',
  );
  const r = await call('admin', 'POST', '/api/google/accounts', { levels: { gmail: 'read' } });
  assert.equal(r.status, 409);
  assert.equal(r.json.code, 'google_unavailable');
});

test('a malformed pair: the connector stays visible as misconfigured, and connect is refused before Google', async () => {
  const template = '<le secret du client …>'; // french-ok: the template a secrets.env still held
  process.env.TIMON_GOOGLE_AGENT_CLIENT_ID = CLIENT_ID;
  process.env.TIMON_GOOGLE_AGENT_CLIENT_SECRET = template;
  resetGoogleAgentClientForTests();
  const realWarn = console.warn;
  console.warn = () => {};
  try {
    const list = await call('admin', 'GET', '/api/google/accounts');
    assert.equal(list.status, 200);
    const connector = list.json.connector as Record<string, unknown>;
    assert.equal(connector.available, false);
    assert.equal(connector.client, 'misconfigured');
    assert.equal(connector.misconfigured_setting, 'TIMON_GOOGLE_AGENT_CLIENT_SECRET');
    for (const body of [{}, { levels: { gmail: 'read' } }]) {
      const r = await call('admin', 'POST', '/api/google/accounts', body);
      assert.equal(r.status, 409);
      assert.equal(r.json.code, 'google_client_misconfigured');
      assert.match(String(r.json.error), /TIMON_GOOGLE_AGENT_CLIENT_SECRET/);
      assert.equal(JSON.stringify(r.json).includes('secret du client'), false, 'never the value');
      assert.equal(r.json.authorize_url, undefined, 'nothing went to Google');
    }
    assert.equal(JSON.stringify(list.json).includes('secret du client'), false);
  } finally {
    console.warn = realWarn;
    withClient();
  }
});

test('bodies are checked', async () => {
  withClient();
  for (const body of [{ levels: { gmail: 'all' } }, { levels: { gmail: 'read', photos: 'read' } }, { levels: { gmail: 'read' }, scope: 'https://mail.google.com/' }, { levels: { gmail: 'read' }, return_path: 'https://evil.example' }]) {
    assert.equal((await call('admin', 'POST', '/api/google/accounts', body)).status, 400, JSON.stringify(body));
  }
  const none = await call('admin', 'POST', '/api/google/accounts', { levels: { gmail: 'none' } });
  assert.equal(none.status, 400);
  assert.equal(none.json.code, 'google_no_service');
});

test('a whole consent: loopback redirect, offline access, granted scopes stored, sealed', async () => {
  withClient();
  clearGoogleAccountsForTests();
  resetOAuthFlowsForTests();
  const start = await call('admin', 'POST', '/api/google/accounts', { levels: { gmail: 'draft', calendar: 'read' } },
    { origin: 'http://localhost:3100', 'sec-fetch-site': 'same-origin' });
  assert.equal(start.status, 200, JSON.stringify(start.json));
  assert.equal(start.json.remote, false);
  const url = new URL(String(start.json.authorize_url));
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('client_id'), CLIENT_ID);
  assert.equal(url.searchParams.get('redirect_uri'), `http://127.0.0.1:${apiPort()}${OAUTH_CALLBACK_PATH}`, 'never the public https address');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('prompt'), 'consent');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('client_secret'), null);
  assert.equal(url.href.includes(CLIENT_SECRET), false);
  assert.deepEqual(url.searchParams.get('scope')?.split(' '), [
    'openid', `${A}userinfo.email`, `${A}gmail.readonly`, `${A}gmail.compose`,
    `${A}calendar.calendarlist.readonly`, `${A}calendar.events.freebusy`, `${A}calendar.events.readonly`,
  ]);

  // Google grants Gmail draft but only part of Calendar.
  tokenAnswer = () => Response.json({
    access_token: 'at-g', refresh_token: 'rt-g', expires_in: 3599, token_type: 'Bearer',
    scope: `openid ${A}userinfo.email ${A}gmail.compose ${A}gmail.readonly ${A}calendar.events.readonly`,
    id_token: idToken('sub-1', 'rom@example.com'),
  });
  const state = url.searchParams.get('state') ?? '';
  const cb = await fetch(`${base}${OAUTH_CALLBACK_PATH}?${new URLSearchParams({ state, code: 'the-code' })}`);
  const html = await cb.text();
  assert.equal(cb.status, 200, html);
  assert.match(html, /rom@example\.com connected, without part of the access asked for \(Calendar\)/);
  const exchange = exchanges.at(-1)!;
  assert.equal(exchange.get('client_secret'), CLIENT_SECRET);
  assert.equal(exchange.get('redirect_uri'), url.searchParams.get('redirect_uri'));
  const verifier = exchange.get('code_verifier') ?? '';
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), url.searchParams.get('code_challenge'));

  const list = await call('admin', 'GET', '/api/google/accounts');
  const accounts = list.json.accounts as { id: string; email: string; state: string; levels: unknown; granted: unknown; effective: unknown; servers: unknown }[];
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0]!.email, 'rom@example.com');
  assert.equal(accounts[0]!.state, 'connected');
  assert.deepEqual(accounts[0]!.levels, { gmail: 'draft', calendar: 'read', drive: 'none' });
  assert.deepEqual(accounts[0]!.effective, { gmail: 'draft', calendar: 'none', drive: 'none' });
  // The page lists agents against the servers a usable service has: Calendar was not granted, so none.
  assert.deepEqual(accounts[0]!.servers, { gmail: `google-gmail-${accounts[0]!.id}` });
  assert.equal(JSON.stringify(list.json).includes('rt-g'), false, 'no token in an answer');
  assert.equal(JSON.stringify(list.json).includes('sub-1'), false, 'no sub either');
  assert.equal(googleAccountRowsForTests()[0]!.value.includes('rt-g'), false);

  const one = await call('admin', 'GET', `/api/google/accounts/${accounts[0]!.id}`);
  assert.equal(one.status, 200);
  assert.equal((await call('admin', 'GET', '/api/google/accounts/ffffffffffffffff')).status, 404);

  // Lower: granted already, applied at once.
  const lower = await call('admin', 'POST', `/api/google/accounts/${accounts[0]!.id}/scopes`, { levels: { gmail: 'read' } });
  assert.equal(lower.status, 200);
  assert.equal(lower.json.authorize_url, null);
  assert.deepEqual((lower.json.account as { levels: unknown }).levels, { gmail: 'read', calendar: 'none', drive: 'none' });
  assert.deepEqual((lower.json.account as { servers: unknown }).servers, { gmail: `google-gmail-${accounts[0]!.id}` });

  // Higher: a new consent for the whole set, the account preselected.
  const higher = await call('admin', 'POST', `/api/google/accounts/${accounts[0]!.id}/scopes`, { levels: { gmail: 'organize', drive: 'read' } },
    { origin: 'https://timon.example.com', 'sec-fetch-site': 'same-origin' });
  assert.equal(higher.status, 200);
  assert.equal(higher.json.remote, true, 'browsing from elsewhere: the app warns');
  const again = new URL(String(higher.json.authorize_url));
  assert.equal(again.searchParams.get('login_hint'), 'rom@example.com');
  assert.ok(again.searchParams.get('scope')?.includes(`${A}gmail.modify`));
  assert.ok(again.searchParams.get('scope')?.includes(`${A}drive.readonly`));
  assert.equal(again.searchParams.get('include_granted_scopes'), 'true');
});

test('"Connect an account" asks everything, and the account keeps what the person left ticked', async () => {
  withClient();
  clearGoogleAccountsForTests();
  resetOAuthFlowsForTests();
  const start = await call('admin', 'POST', '/api/google/accounts', {});
  assert.equal(start.status, 200, JSON.stringify(start.json));
  const url = new URL(String(start.json.authorize_url));
  assert.deepEqual(url.searchParams.get('scope')?.split(' '), [
    'openid', `${A}userinfo.email`, `${A}gmail.readonly`, `${A}gmail.compose`, `${A}gmail.modify`,
    `${A}calendar.calendarlist.readonly`, `${A}calendar.events.freebusy`, `${A}calendar.events.readonly`, `${A}calendar.events`,
    `${A}drive.readonly`, `${A}drive.file`,
  ]);

  // Calendar unticked entirely, Gmail kept to reading, Drive whole.
  tokenAnswer = () => Response.json({
    access_token: 'at-all', refresh_token: 'rt-all', expires_in: 3599, token_type: 'Bearer',
    scope: `openid ${A}userinfo.email ${A}gmail.readonly ${A}drive.readonly ${A}drive.file`,
    id_token: idToken('sub-all', 'all@example.com'),
  });
  const cb = await fetch(`${base}${OAUTH_CALLBACK_PATH}?${new URLSearchParams({ state: url.searchParams.get('state') ?? '', code: 'c-all' })}`);
  const html = await cb.text();
  assert.equal(cb.status, 200, html);
  assert.match(html, /all@example\.com connected\. You can close this tab/, 'an unticked service is a choice, not a shortfall');

  const [account] = (await call('admin', 'GET', '/api/google/accounts')).json.accounts as { id: string; levels: unknown; effective: unknown; servers: unknown }[];
  assert.deepEqual(account!.levels, { gmail: 'read', calendar: 'none', drive: 'draft' });
  assert.deepEqual(account!.effective, account!.levels);
  assert.deepEqual(account!.servers, { gmail: `google-gmail-${account!.id}`, drive: `google-drive-${account!.id}` }, 'no server for Calendar');
});

test('"Connect an account" also asks the scopes plugins hold on any account: Google may land on one already connected', async () => {
  withClient();
  clearGoogleAccountsForTests();
  resetOAuthFlowsForTests();
  const existing = saveGoogleConsent({
    identity: { sub: 'sub-plugged', email: 'plugged@example.com' },
    tokens: { access_token: 'at-p', refresh_token: 'rt-p', token_type: 'Bearer', scope: `openid ${A}userinfo.email ${A}gmail.readonly` },
    levels: { gmail: 'read', calendar: 'none', drive: 'none' }, requestedScopes: [], connectedBy: null,
  });
  addGooglePluginGrant(existing.id, 'sheets-sync', [`${A}spreadsheets`], null);

  const start = await call('admin', 'POST', '/api/google/accounts', { levels: { gmail: 'read' } });
  assert.equal(start.status, 200, JSON.stringify(start.json));
  const url = new URL(String(start.json.authorize_url));
  const asked = url.searchParams.get('scope')?.split(' ') ?? [];
  assert.ok(asked.includes(`${A}spreadsheets`), 'the plugin scope rides along, or the replaced refresh token would drop it');
  assert.ok(asked.includes(`${A}gmail.readonly`));

  // Google lands on the account already connected: its plugin scope is still granted.
  tokenAnswer = () => Response.json({
    access_token: 'at-p2', refresh_token: 'rt-p2', expires_in: 3599, token_type: 'Bearer',
    scope: `openid ${A}userinfo.email ${A}gmail.readonly ${A}spreadsheets`,
    id_token: idToken('sub-plugged', 'plugged@example.com'),
  });
  const cb = await fetch(`${base}${OAUTH_CALLBACK_PATH}?${new URLSearchParams({ state: url.searchParams.get('state') ?? '', code: 'c-p' })}`);
  assert.equal(cb.status, 200, await cb.text());
  assert.equal(listGoogleAccounts().length, 1, 'the same account, not a second one');
  assert.ok(listGoogleAccounts()[0]!.granted_scopes.includes(`${A}spreadsheets`));

  revokeGooglePluginGrant(existing.id, 'sheets-sync');
  clearGoogleAccountsForTests();
});

test('every service unticked: the account is kept with none, and no server is declared', async () => {
  withClient();
  clearGoogleAccountsForTests();
  resetOAuthFlowsForTests();
  const start = await call('admin', 'POST', '/api/google/accounts', {});
  const state = new URL(String(start.json.authorize_url)).searchParams.get('state') ?? '';
  tokenAnswer = () => Response.json({
    access_token: 'at-none', refresh_token: 'rt-none', expires_in: 3599, token_type: 'Bearer',
    scope: `openid ${A}userinfo.email`, id_token: idToken('sub-none', 'none@example.com'),
  });
  const cb = await fetch(`${base}${OAUTH_CALLBACK_PATH}?${new URLSearchParams({ state, code: 'c-none' })}`);
  assert.equal(cb.status, 200, await cb.text());
  const [account] = (await call('admin', 'GET', '/api/google/accounts')).json.accounts as { levels: unknown; servers: unknown }[];
  assert.deepEqual(account!.levels, { gmail: 'none', calendar: 'none', drive: 'none' });
  assert.deepEqual(account!.servers ?? {}, {});
});

test('an id_token for another client is refused, and nothing is stored', async () => {
  withClient();
  clearGoogleAccountsForTests();
  resetOAuthFlowsForTests();
  const start = await call('admin', 'POST', '/api/google/accounts', { levels: { drive: 'read' } });
  const state = new URL(String(start.json.authorize_url)).searchParams.get('state') ?? '';
  const claims = { iss: 'https://accounts.google.com', aud: 'another-client', sub: 'x', email: 'x@example.com' };
  tokenAnswer = () => Response.json({ access_token: 'at', refresh_token: 'rt', id_token: `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig` });
  const cb = await fetch(`${base}${OAUTH_CALLBACK_PATH}?${new URLSearchParams({ state, code: 'c' })}`);
  assert.equal(cb.status, 500);
  assert.match(await cb.text(), /did not come from Google/);
  assert.equal(googleAccountRowsForTests().length, 0);
});

test('the owner disconnects an account: revoked at Google, gone from the list', async () => {
  withClient();
  clearGoogleAccountsForTests();
  const view = saveGoogleConsent({
    identity: { sub: 'sub-bye', email: 'bye@example.com' },
    tokens: { access_token: 'at-bye', refresh_token: 'rt-bye', expires_at: Date.now() + 3_600_000, scope: `openid ${A}gmail.readonly` },
    levels: { gmail: 'read', calendar: 'none', drive: 'none' },
    requestedScopes: [],
    connectedBy: admin.id,
  });
  // Neither a mission nor a person without mcp:manage may do it.
  assert.equal((await call('mission', 'DELETE', `/api/google/accounts/${view.id}`)).status, 403);
  assert.equal((await call('viewer', 'DELETE', `/api/google/accounts/${view.id}`)).status, 403);
  assert.equal(listGoogleAccounts().length, 1);

  revocations.length = 0;
  const r = await call('admin', 'DELETE', `/api/google/accounts/${view.id}`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.revocation, { ok: true, error: null, retrying: false });
  assert.equal(JSON.stringify(r.json).includes('rt-bye'), false, 'no token in the answer');
  assert.equal(revocations[0]?.get('token'), 'rt-bye');
  assert.equal(listGoogleAccounts().length, 0);
  const again = await call('admin', 'DELETE', `/api/google/accounts/${view.id}`);
  assert.equal(again.status, 404);
  assert.equal(again.json.code, 'google_not_connected');
  assert.equal((await call('admin', 'DELETE', '/api/google/accounts/not-an-id')).status, 404);
});
