/**
 * The MCP access for outside AI apps, switched off as it is by default:
 * behind the REAL daemon auth middleware, every path of the feature answers
 * 404 to anyone (anonymous, a session, the daemon token), stores nothing and
 * points at no OAuth server, while the agents' own MCP and the mission tokens
 * plugins hand out keep working.
 */
import { createTestAccount } from '../../tests/helpers/accounts.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-remote-mcp-switch-'));
await import('../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
delete process.env.TIMON_REMOTE_MCP;

const { db, dbApi } = await import('../db.js');
const { hashPassword } = await import('../users/password.js');
const { hashSessionToken, issueSessionToken } = await import('../users/session.js');
const { createDaemonAuthMiddleware } = await import('../plugins-bundled/http/auth.js');
const { createBodyParser } = await import('../kernel/body-parser.js');
const { registerRemoteMcpRoutes } = await import('./routes.js');
const { registerOAuthRoutes } = await import('./oauth-routes.js');
const { isRemoteMcpFeaturePath, remoteMcpEnabled } = await import('./switch.js');

const DAEMON_TOKEN = 'd'.repeat(64);
const ada = createTestAccount(dbApi, {
  email: 'ada@example.com', name: 'Ada', passwordHash: await hashPassword('ada-secret'), isSuperadmin: true,
});

let base = '';
let close: () => Promise<void> = async () => {};

before(async () => {
  const app = express();
  app.use(createDaemonAuthMiddleware({ token: DAEMON_TOKEN, required: true }));
  app.use(createBodyParser());
  registerRemoteMcpRoutes(app);
  registerOAuthRoutes(app);
  // Stand-in for the agents' own MCP route (`plugins-bundled/agents/routes.ts`).
  app.get('/api/mcp', (_req, res) => { res.json({ ok: true }); });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
});

after(async () => { await close(); });

function sessionCookie(userId: string): string {
  const raw = issueSessionToken();
  dbApi.createSession({ tokenHash: hashSessionToken(raw), userId, expiresAt: Date.now() + 3_600_000 });
  return `timon_session=${raw}`;
}

function count(table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

type Call = { method: string; path: string; body?: string; type?: string };

const FEATURE_CALLS: readonly Call[] = [
  {
    method: 'POST', path: '/mcp', type: 'application/json',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  },
  { method: 'GET', path: '/mcp' },
  {
    method: 'POST', path: '/oauth/register', type: 'application/json',
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://client.example/callback'] }),
  },
  {
    method: 'POST', path: '/oauth/token', type: 'application/x-www-form-urlencoded',
    body: 'grant_type=authorization_code&code=x&code_verifier=y&client_id=z',
  },
  { method: 'POST', path: '/oauth/revoke', type: 'application/x-www-form-urlencoded', body: 'token=x' },
  { method: 'GET', path: '/oauth/authorize?client_id=x' },
  { method: 'GET', path: '/.well-known/oauth-protected-resource' },
  { method: 'GET', path: '/.well-known/oauth-protected-resource/mcp' },
  { method: 'GET', path: '/.well-known/oauth-protected-resource/api/remote-mcp' },
  { method: 'GET', path: '/.well-known/oauth-authorization-server' },
  { method: 'GET', path: '/.well-known/oauth-authorization-server/mcp' },
  { method: 'GET', path: '/api/remote-access' },
  { method: 'GET', path: '/api/remote-access/clients' },
  { method: 'DELETE', path: '/api/remote-access/clients/abc' },
  {
    method: 'POST', path: '/api/remote-access/authorize', type: 'application/json',
    body: JSON.stringify({ client_id: 'x', approve: true }),
  },
  { method: 'POST', path: '/api/remote-access/authorize/preview', type: 'application/json', body: '{}' },
];

async function send(call: Call, credentials: Record<string, string>): Promise<Response> {
  const headers: Record<string, string> = { ...credentials };
  if (call.type) headers['content-type'] = call.type;
  return fetch(`${base}${call.path}`, { method: call.method, headers, body: call.body, redirect: 'manual' });
}

test('off by default: the setting and the paths it covers', () => {
  assert.equal(remoteMcpEnabled(), false);
  for (const call of FEATURE_CALLS) {
    assert.ok(isRemoteMcpFeaturePath(call.path.split('?')[0]!), call.path);
  }
  assert.ok(isRemoteMcpFeaturePath('/MCP/'));
  assert.equal(isRemoteMcpFeaturePath('/api/mcp'), false);
  assert.equal(isRemoteMcpFeaturePath('/api/remote-mcp'), false);
  assert.equal(isRemoteMcpFeaturePath('/api/mcp-relay'), false);
});

test('off: every path answers 404 to anyone, and nothing is stored', async () => {
  const before = { clients: count('oauth_clients'), codes: count('oauth_codes'), grants: count('oauth_grants') };
  const who: Record<string, Record<string, string>> = {
    anonymous: {},
    session: { cookie: sessionCookie(ada.id) },
    'daemon token': { authorization: `Bearer ${DAEMON_TOKEN}` },
    'oauth-looking token': { authorization: 'Bearer tmoa_0123456789abcdef' },
  };
  for (const [label, credentials] of Object.entries(who)) {
    for (const call of FEATURE_CALLS) {
      const r = await send(call, credentials);
      assert.equal(r.status, 404, `${label} ${call.method} ${call.path}`);
      assert.equal(r.headers.get('www-authenticate'), null, `${label} ${call.method} ${call.path}`);
      assert.equal(r.headers.get('location'), null, `${label} ${call.method} ${call.path}`);
      const text = await r.text();
      assert.doesNotMatch(text, /oauth|authorization_endpoint|resource_metadata/i, `${label} ${call.path}`);
    }
  }
  assert.deepEqual(
    { clients: count('oauth_clients'), codes: count('oauth_codes'), grants: count('oauth_grants') },
    before,
  );
});

test('off: the mission endpoint answers as before, without pointing at an OAuth server', async () => {
  const r = await fetch(`${base}/api/remote-mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer tmoa_0123456789abcdef' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('www-authenticate'), 'Bearer realm="timon-mcp"');
});

test("off: the agents' own MCP route is untouched", async () => {
  const r = await fetch(`${base}/api/mcp`, { headers: { authorization: `Bearer ${DAEMON_TOKEN}` } });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
});
