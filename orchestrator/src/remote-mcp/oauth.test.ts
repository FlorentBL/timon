/**
 * The MCP endpoint's OAuth 2.1 authorization server behind the REAL daemon
 * auth middleware: an outside client registers, a person approves it on a
 * session, and the client then reaches the Timon tools as that person — capped,
 * never as a superadmin, never with any other credential.
 *
 * The witness server listens on `127.0.0.1:0` and stands in for the REST API
 * the tools call back into (`TIMON_ORCH_URL`).
 */
import { createTestAccount, grantTestPermissions } from '../../tests/helpers/accounts.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-remote-mcp-oauth-'));
await import('../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
// Off by default (`switch.ts`): this file proves the feature itself.
process.env.TIMON_REMOTE_MCP = '1';

const { db, dbApi } = await import('../db.js');
const { hashPassword } = await import('../users/password.js');
const { hashSessionToken, issueSessionToken } = await import('../users/session.js');
const { issueMissionApiToken } = await import('../users/api-tokens.js');
const { requestHasPermission } = await import('../users/identity.js');
const { createDaemonAuthMiddleware } = await import('../plugins-bundled/http/auth.js');
const { createBodyParser } = await import('../kernel/body-parser.js');
const { registerRemoteMcpRoutes } = await import('./routes.js');
const { registerOAuthRoutes } = await import('./oauth-routes.js');
const { MISSION_ONLY_TOOLS } = await import('./server.js');

const DAEMON_TOKEN = 'd'.repeat(64);
const ada = createTestAccount(dbApi, {
  email: 'ada@example.com', name: 'Ada', passwordHash: await hashPassword('ada-secret'), isSuperadmin: true,
});
const bob = createTestAccount(dbApi, {
  email: 'bob@example.com', name: 'Bob', passwordHash: await hashPassword('bob-secret'), isSuperadmin: false,
});
grantTestPermissions(dbApi, bob.id, []);

type Seen = { kind?: string; missionId?: string | null; userId?: string | null; superadmin?: boolean };
const seen: Seen[] = [];
let base = '';
let close: () => Promise<void> = async () => {};

before(async () => {
  const app = express();
  app.use(createDaemonAuthMiddleware({ token: DAEMON_TOKEN, required: true }));
  app.use(createBodyParser());
  registerRemoteMcpRoutes(app);
  registerOAuthRoutes(app);
  // Stand-in for the REST route `kanban_list` calls, with its real right check.
  app.get('/api/tasks', (req, res) => {
    seen.push({
      kind: req.auth?.kind,
      missionId: req.auth?.kind === 'api-token' ? req.auth.missionId : null,
      userId: req.auth?.user?.id ?? null,
      superadmin: req.auth?.isSuperadmin,
    });
    if (!requestHasPermission(req, 'kanban:read')) { res.status(403).json({ error: 'forbidden' }); return; }
    res.json({ tasks: [{ id: 't1', title: 'from the person' }] });
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  process.env.TIMON_ORCH_URL = base;
  close = () => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
});

after(async () => { await close(); });

function sessionCookie(userId: string): string {
  const raw = issueSessionToken();
  dbApi.createSession({ tokenHash: hashSessionToken(raw), userId, expiresAt: Date.now() + 3_600_000 });
  return `timon_session=${raw}`;
}

const REDIRECT = 'https://client.example/callback';

async function register(redirectUris: unknown = [REDIRECT], name = 'Claude'): Promise<Response> {
  return fetch(`${base}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: name, redirect_uris: redirectUris }),
  });
}

async function newClient(): Promise<string> {
  const r = await register();
  assert.equal(r.status, 201);
  return ((await r.json()) as { client_id: string }).client_id;
}

function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

function authorizeParams(clientId: string, challenge: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    client_id: clientId, redirect_uri: REDIRECT, response_type: 'code',
    code_challenge: challenge, code_challenge_method: 'S256', state: 'st-1', ...extra,
  };
}

async function decide(cookie: string, params: Record<string, string>, approve = true): Promise<Response> {
  return fetch(`${base}/api/remote-access/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ ...params, approve }),
  });
}

async function approvedCode(userId: string, clientId: string, challenge: string): Promise<string> {
  const r = await decide(sessionCookie(userId), authorizeParams(clientId, challenge));
  assert.equal(r.status, 200);
  const redirect = new URL(((await r.json()) as { redirect: string }).redirect);
  assert.equal(redirect.origin + redirect.pathname, REDIRECT);
  assert.equal(redirect.searchParams.get('state'), 'st-1');
  return redirect.searchParams.get('code')!;
}

async function token(body: Record<string, string>): Promise<Response> {
  return fetch(`${base}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
}

type Tokens = { access_token: string; refresh_token: string; token_type: string; expires_in: number };

async function connect(userId = ada.id): Promise<{ clientId: string; tokens: Tokens }> {
  const clientId = await newClient();
  const { verifier, challenge } = pkce();
  const code = await approvedCode(userId, clientId, challenge);
  const r = await token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  return { clientId, tokens: await r.json() as Tokens };
}

async function rpc(body: unknown, headers: Record<string, string> = {}, path = '/mcp'): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
  });
}

const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const CALL_LIST = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'kanban_list', arguments: {} } };

test('anonymous is refused with the pointer that starts OAuth', async () => {
  const r = await rpc(LIST);
  assert.equal(r.status, 401);
  assert.equal(
    r.headers.get('www-authenticate'),
    `Bearer realm="timon-mcp", resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
  );
});

test('the metadata name this origin, PKCE S256 only, and follow the web app relay', async () => {
  const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json() as { resource: string; authorization_servers: string[] };
  assert.equal(prm.resource, `${base}/mcp`);
  assert.deepEqual(prm.authorization_servers, [base]);
  const as = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json() as Record<string, unknown>;
  assert.equal(as.issuer, base);
  assert.equal(as.token_endpoint, `${base}/oauth/token`);
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  // Relayed by the web app on its tailnet name.
  const relayed = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`, {
    headers: { 'x-forwarded-host': 'box.tail1.ts.net', 'x-forwarded-proto': 'https' },
  })).json() as { resource: string };
  assert.equal(relayed.resource, 'https://box.tail1.ts.net/mcp');
  // A name the host policy does not admit is ignored.
  const forged = await (await fetch(`${base}/.well-known/oauth-authorization-server`, {
    headers: { 'x-forwarded-host': 'evil.example' },
  })).json() as { issuer: string };
  assert.equal(forged.issuer, base);
});

test('a registration needs a safe redirect address', async () => {
  assert.equal((await register(['http://evil.example/cb'])).status, 400);
  assert.equal((await register(['javascript:alert(1)'])).status, 400);
  assert.equal((await register(['https://ok.example/cb#frag'])).status, 400);
  assert.equal((await register([])).status, 400);
  assert.equal((await register(['http://127.0.0.1:9999/callback'])).status, 201);
  assert.equal((await register(['cursor://anysphere.cursor-retrieval/oauth/callback'])).status, 201);
});

test('the full flow: a person approves, the client acts as that person, capped, never superadmin', async () => {
  const { tokens } = await connect(ada.id);
  assert.match(tokens.access_token, /^tmoa_/);
  assert.match(tokens.refresh_token, /^tmor_/);
  assert.equal(tokens.token_type, 'Bearer');
  const auth = { authorization: `Bearer ${tokens.access_token}` };
  const list = await rpc(LIST, auth);
  assert.equal(list.status, 200);
  const names = ((await list.json()) as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
  assert.ok(names.includes('kanban_list') && names.includes('mission_spawn') && names.includes('memory_rule_add'));
  for (const name of MISSION_ONLY_TOOLS) assert.ok(!names.includes(name), `${name} is mission-only`);
  // The legacy path accepts the same grant.
  assert.equal((await rpc(LIST, auth, '/api/remote-mcp')).status, 200);

  const before = seen.length;
  const call = await rpc(CALL_LIST, auth);
  const raw = await call.text();
  const body = JSON.parse(raw) as { result: { content: { text: string }[]; isError?: boolean } };
  assert.equal(body.result.isError, undefined, raw);
  assert.deepEqual(JSON.parse(body.result.content[0]!.text), [{ id: 't1', title: 'from the person' }]);
  assert.equal(seen.length, before + 1);
  const last = seen.at(-1)!;
  assert.equal(last.kind, 'api-token');
  assert.equal(last.missionId, null, 'no mission behind an outside client');
  assert.equal(last.userId, ada.id);
  assert.equal(last.superadmin, false, 'a superadmin account still lends only the capped rights');
  assert.ok(!raw.includes(tokens.access_token));
  const left = db.prepare(`SELECT COUNT(*) AS n FROM api_tokens WHERE label LIKE 'remote-mcp:oauth:%'`).get() as { n: number };
  assert.equal(left.n, 0, 'the per-call credential is deleted once the tool returns');
  // A mission-only tool is not callable either.
  const refused = await rpc({ ...CALL_LIST, params: { name: 'timon_http_call', arguments: {} } }, auth);
  assert.equal(((await refused.json()) as { error?: { code: number } }).error?.code, -32602);
});

test('an account without the right does not get the tool', async () => {
  const { tokens } = await connect(bob.id);
  const r = await rpc(CALL_LIST, { authorization: `Bearer ${tokens.access_token}` });
  const body = await r.json() as { result: { isError?: boolean; content: { text: string }[] } };
  assert.equal(body.result.isError, true);
  assert.match(body.result.content[0]!.text, /403/);
});

test('other credentials stay refused on the MCP endpoint', async () => {
  // The daemon-token.
  assert.equal((await rpc(LIST, { authorization: `Bearer ${DAEMON_TOKEN}` })).status, 401);
  // A session cookie alone.
  assert.equal((await rpc(LIST, { cookie: sessionCookie(ada.id) })).status, 401);
  // A mission REST token.
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'ada.agent', 'work', undefined, ada.id);
  assert.equal((await rpc(LIST, { authorization: `Bearer ${issueMissionApiToken(missionId)}` })).status, 401);
  // A refresh token is not an access token.
  const { tokens } = await connect();
  assert.equal((await rpc(LIST, { authorization: `Bearer ${tokens.refresh_token}` })).status, 401);
  // Never read from the query string.
  assert.equal((await rpc(LIST, {}, `/mcp?access_token=${tokens.access_token}`)).status, 401);
});

test('an OAuth access token never opens the REST API', async () => {
  const { tokens } = await connect();
  const r = await fetch(`${base}/api/tasks`, { headers: { authorization: `Bearer ${tokens.access_token}` } });
  assert.equal(r.status, 401);
});

test('a foreign Origin is refused even with a valid token', async () => {
  const { tokens } = await connect();
  const r = await rpc(LIST, { authorization: `Bearer ${tokens.access_token}`, origin: 'https://evil.example' });
  assert.equal(r.status, 403);
});

test('a revoked or expired grant is refused', async () => {
  const cookie = sessionCookie(ada.id);
  const { tokens } = await connect();
  const auth = { authorization: `Bearer ${tokens.access_token}` };
  assert.equal((await rpc(LIST, auth)).status, 200);
  const listed = await (await fetch(`${base}/api/remote-access/clients`, { headers: { cookie } })).json() as { clients: { id: string; clientName: string }[] };
  const mine = listed.clients.find((c) => c.clientName === 'Claude');
  assert.ok(mine);
  // Another person cannot revoke it.
  const foreign = await fetch(`${base}/api/remote-access/clients/${mine.id}`, { method: 'DELETE', headers: { cookie: sessionCookie(bob.id) } });
  assert.equal(foreign.status, 404);
  const revoked = await fetch(`${base}/api/remote-access/clients/${mine.id}`, { method: 'DELETE', headers: { cookie } });
  assert.equal(revoked.status, 200);
  assert.equal((await rpc(LIST, auth)).status, 401);
  assert.equal((await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: 'x' })).status, 400);

  const second = await connect();
  db.prepare(`UPDATE oauth_grants SET access_expires_at = ?`).run(Date.now() - 1);
  assert.equal((await rpc(LIST, { authorization: `Bearer ${second.tokens.access_token}` })).status, 401);
});

test('PKCE is mandatory, and a code is single-use', async () => {
  const clientId = await newClient();
  const { verifier, challenge } = pkce();
  // Missing or `plain` challenge: the error goes back to the client.
  const noPkce = await decide(sessionCookie(ada.id), { ...authorizeParams(clientId, challenge), code_challenge: '' });
  assert.equal(noPkce.status, 400);
  const noPkceBody = await noPkce.json() as { redirect?: string };
  assert.equal(new URL(noPkceBody.redirect!).searchParams.get('error'), 'invalid_request');
  const plain = await decide(sessionCookie(ada.id), authorizeParams(clientId, challenge, { code_challenge_method: 'plain' }));
  assert.equal(plain.status, 400);

  const code = await approvedCode(ada.id, clientId, challenge);
  const base_ = { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id: clientId };
  const missing = await token(base_);
  assert.equal(missing.status, 400);
  assert.equal(((await missing.json()) as { error: string }).error, 'invalid_grant');
  // The code died with the first attempt.
  const late = await token({ ...base_, code_verifier: verifier });
  assert.equal(late.status, 400);

  const code2 = await approvedCode(ada.id, clientId, challenge);
  const wrong = await token({ ...base_, code: code2, code_verifier: pkce().verifier });
  assert.equal(wrong.status, 400);
  assert.equal(((await wrong.json()) as { error: string }).error, 'invalid_grant');

  const code3 = await approvedCode(ada.id, clientId, challenge);
  const otherRedirect = await token({ ...base_, code: code3, code_verifier: verifier, redirect_uri: 'https://client.example/other' });
  assert.equal(otherRedirect.status, 400);
});

test('an unregistered redirect address is refused and never redirected to', async () => {
  const clientId = await newClient();
  const { challenge } = pkce();
  const params = authorizeParams(clientId, challenge, { redirect_uri: 'https://evil.example/steal' });
  const r = await decide(sessionCookie(ada.id), params);
  assert.equal(r.status, 400);
  assert.equal(((await r.json()) as { redirect?: string }).redirect, undefined);
  // On the daemon's own address: a page, no Location.
  const page = await fetch(`${base}/oauth/authorize?${new URLSearchParams(params).toString()}`, { redirect: 'manual' });
  assert.equal(page.status, 400);
  assert.equal(page.headers.get('location'), null);
  // An unknown client is shown too, not redirected.
  const unknown = await fetch(`${base}/oauth/authorize?${new URLSearchParams(authorizeParams('tmcl_nope', challenge)).toString()}`, { redirect: 'manual' });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.headers.get('location'), null);
});

test('a loopback redirect can change port only', async () => {
  const registered = await register(['http://127.0.0.1/callback?app=desktop']);
  assert.equal(registered.status, 201);
  const { client_id: clientId } = await registered.json() as { client_id: string };
  const cookie = sessionCookie(ada.id);
  const { challenge } = pkce();
  const callback = 'http://127.0.0.1:12345/callback?app=desktop';
  const decideWith = (redirect_uri: string) => decide(cookie, authorizeParams(clientId, challenge, { redirect_uri }));
  assert.equal((await decideWith(callback)).status, 200);
  for (const uri of [
    callback + '#fragment',
    callback + '#',
    callback.replace('127.0.0.1', 'user:password@127.0.0.1'),
    callback.replace('127.0.0.1', '@127.0.0.1'),
    callback.replace('127.0.0.1', '127.1'),
    callback.replace('/callback', '/other/../callback'),
  ]) {
    const response = await decideWith(uri);
    assert.equal(response.status, 400, uri);
    assert.equal(((await response.json()) as { redirect?: string }).redirect, undefined);
  }
});

test("the daemon's authorize hands a valid request to the web app's consent page", async () => {
  const clientId = await newClient();
  const params = authorizeParams(clientId, pkce().challenge);
  const r = await fetch(`${base}/oauth/authorize?${new URLSearchParams(params).toString()}`, { redirect: 'manual' });
  assert.equal(r.status, 302);
  const location = new URL(r.headers.get('location')!);
  assert.equal(location.pathname, '/oauth/authorize');
  assert.equal(location.searchParams.get('client_id'), clientId);
  assert.equal(location.searchParams.get('code_challenge'), params.code_challenge);
});

test('refresh tokens rotate, and replaying the initial refresh still revokes the grant after two rotations', async () => {
  const { clientId, tokens } = await connect();
  const refresh = (tokens: Tokens) => token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId });
  const r1 = await refresh(tokens);
  assert.equal(r1.status, 200);
  const next = await r1.json() as Tokens;
  assert.notEqual(next.refresh_token, tokens.refresh_token);
  // The replaced access token is dead, the new one works.
  assert.equal((await rpc(LIST, { authorization: `Bearer ${tokens.access_token}` })).status, 401);
  assert.equal((await rpc(LIST, { authorization: `Bearer ${next.access_token}` })).status, 200);
  const r2 = await refresh(next);
  assert.equal(r2.status, 200);
  const latest = await r2.json() as Tokens;
  assert.equal((await rpc(LIST, { authorization: `Bearer ${latest.access_token}` })).status, 200);
  const grant = db.prepare('SELECT id FROM oauth_grants WHERE access_hash = ?')
    .get(hashSessionToken(latest.access_token)) as { id: string };
  const replay = await refresh(tokens);
  assert.equal(replay.status, 400);
  assert.equal((await rpc(LIST, { authorization: `Bearer ${latest.access_token}` })).status, 401);
  assert.equal((await refresh(latest)).status, 400);
  assert.deepEqual(db.prepare('SELECT token_hash FROM oauth_spent_refresh_tokens WHERE grant_id = ?').all(grant.id), []);
});

test('revocation by either token ends the grant without requiring a client id', async () => {
  async function revoke(raw: string, clientId?: string): Promise<Response> {
    const body = new URLSearchParams({ token: raw });
    if (clientId) body.set('client_id', clientId);
    return fetch(`${base}/oauth/revoke`, { method: 'POST', body });
  }
  const otherClient = await newClient();
  for (const kind of ['access_token', 'refresh_token'] as const) {
    const { clientId, tokens } = await connect();
    const auth = { authorization: `Bearer ${tokens.access_token}` };
    const wrongClient = await revoke(tokens[kind], otherClient);
    const unknownToken = await revoke('unknown-token', clientId);
    assert.equal(wrongClient.status, 200);
    assert.equal(unknownToken.status, 200);
    assert.equal(await wrongClient.text(), await unknownToken.text());
    assert.equal((await rpc(LIST, auth)).status, 200);
    const valid = await revoke(tokens[kind]);
    assert.equal(valid.status, 200);
    await valid.text();
    assert.equal((await rpc(LIST, auth)).status, 401);
    assert.equal((await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId })).status, 400);
  }
});

test('a refresh token is bound to its client', async () => {
  const { tokens } = await connect();
  const other = await newClient();
  const r = await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: other });
  assert.equal(r.status, 400);
});

test('only a session approves: anonymous, a mission token or the daemon-token cannot', async () => {
  const clientId = await newClient();
  const params = authorizeParams(clientId, pkce().challenge);
  const anonymous = await fetch(`${base}/api/remote-access/authorize`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...params, approve: true }),
  });
  assert.equal(anonymous.status, 401);
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'ada.agent', 'work', undefined, ada.id);
  for (const bearer of [issueMissionApiToken(missionId), DAEMON_TOKEN]) {
    const r = await fetch(`${base}/api/remote-access/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ ...params, approve: true }),
    });
    assert.equal(r.status, 403);
  }
});

test('a cross-site approval is refused', async () => {
  const clientId = await newClient();
  const r = await fetch(`${base}/api/remote-access/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: sessionCookie(ada.id), origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
    body: JSON.stringify({ ...authorizeParams(clientId, pkce().challenge), approve: true }),
  });
  assert.equal(r.status, 403);
});

test('a denial goes back to the client as access_denied', async () => {
  const clientId = await newClient();
  const r = await decide(sessionCookie(ada.id), authorizeParams(clientId, pkce().challenge), false);
  const redirect = new URL(((await r.json()) as { redirect: string }).redirect);
  assert.equal(redirect.searchParams.get('error'), 'access_denied');
  assert.equal(redirect.searchParams.get('state'), 'st-1');
  assert.equal(redirect.searchParams.get('code'), null);
});

test('the preview names the client and where it returns', async () => {
  const clientId = await newClient();
  const r = await fetch(`${base}/api/remote-access/authorize/preview`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: sessionCookie(ada.id) },
    body: JSON.stringify(authorizeParams(clientId, pkce().challenge)),
  });
  assert.equal(r.status, 200);
  const body = await r.json() as { client: { name: string; redirectHost: string }; account: { email: string } };
  assert.deepEqual(body.client, { name: 'Claude', redirectHost: 'client.example' });
  assert.equal(body.account.email, 'ada@example.com');
});

test('a suspended account loses its grants', async () => {
  const carol = createTestAccount(dbApi, {
    email: 'carol@example.com', name: 'Carol', passwordHash: await hashPassword('carol-secret'), isSuperadmin: false,
  });
  grantTestPermissions(dbApi, carol.id, ['kanban:read']);
  const { clientId, tokens } = await connect(carol.id);
  assert.equal((await rpc(LIST, { authorization: `Bearer ${tokens.access_token}` })).status, 200);
  db.prepare(`UPDATE users SET status = 'disabled' WHERE id = ?`).run(carol.id);
  assert.equal((await rpc(LIST, { authorization: `Bearer ${tokens.access_token}` })).status, 401);
  assert.equal((await token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId })).status, 400);
});
