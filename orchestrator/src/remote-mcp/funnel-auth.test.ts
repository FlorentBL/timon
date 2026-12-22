/**
 * The Funnel filter in front of the REAL daemon auth and the real MCP and
 * OAuth routes, mounted in the order `kernel-boot.ts` uses: a request from the
 * internet reaches the connector's paths and still meets their authentication
 * there, and nothing else answers it, whatever credential it carries; a tailnet
 * request (no mark) is judged by the auth exactly as before.
 */
import { mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-remote-mcp-funnel-'));
await import('../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
// Off by default (`switch.ts`): the connector's routes must be live to be reached.
process.env.TIMON_REMOTE_MCP = '1';

const { createDaemonAuthMiddleware } = await import('../plugins-bundled/http/auth.js');
const { createBodyParser } = await import('../kernel/body-parser.js');
const { registerRemoteMcpRoutes } = await import('./routes.js');
const { registerOAuthRoutes } = await import('./oauth-routes.js');
const { refuseFunnelRequest } = await import('./funnel-filter.js');

const DAEMON_TOKEN = 'f'.repeat(64);
const FUNNEL = { 'tailscale-funnel-request': '?1' };
const BEARER = { authorization: `Bearer ${DAEMON_TOKEN}` };

let base = '';
let close: () => Promise<void> = async () => {};

before(async () => {
  const app = express();
  app.use((req, res, next) => { if (!refuseFunnelRequest(req, res)) next(); });
  app.use(createDaemonAuthMiddleware({ token: DAEMON_TOKEN, required: true }));
  app.use(createBodyParser());
  registerRemoteMcpRoutes(app);
  registerOAuthRoutes(app);
  app.get('/api/tasks', (_req, res) => { res.json({ tasks: [] }); });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
});

after(async () => { await close(); });

function call(method: string, path: string, headers: Record<string, string> = {}, body?: unknown): Promise<Response> {
  return fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
}

test('through Funnel, every route outside the connector answers 404, even to the daemon token', async () => {
  for (const [method, path] of [
    ['GET', '/api/tasks'], ['GET', '/api/remote-access'], ['POST', '/api/remote-access/authorize'],
    ['GET', '/api/remote-access/clients'], ['GET', '/oauth/authorize'], ['GET', '/'], ['POST', '/api/remote-mcp'],
  ] as const) {
    for (const headers of [FUNNEL, { ...FUNNEL, ...BEARER }]) {
      const res = await call(method, path, headers, method === 'POST' ? {} : undefined);
      assert.equal(res.status, 404, `${method} ${path}`);
      assert.deepEqual(await res.json(), { error: 'not found' });
    }
  }
});

test('through Funnel, the connector paths are reached and still authenticate', async () => {
  const mcp = await call('POST', '/mcp', FUNNEL, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(mcp.status, 401, 'an anonymous MCP call is refused by the auth, not let through');
  assert.match(mcp.headers.get('www-authenticate') ?? '', /resource_metadata=/);

  assert.equal((await call('GET', '/.well-known/oauth-protected-resource', FUNNEL)).status, 200);
  assert.equal((await call('GET', '/.well-known/oauth-authorization-server', FUNNEL)).status, 200);
  const registered = await call('POST', '/oauth/register', FUNNEL, {
    client_name: 'Connector', redirect_uris: ['https://client.example/callback'],
  });
  assert.equal(registered.status, 201);
  const token = await call('POST', '/oauth/token', FUNNEL, { grant_type: 'authorization_code', code: 'nope' });
  assert.notEqual(token.status, 404);
  assert.notEqual(token.status, 200);
});

test('from the tailnet (no mark), the auth decides as before', async () => {
  assert.equal((await call('GET', '/api/tasks')).status, 401, 'anonymous is still refused');
  assert.equal((await call('GET', '/api/tasks', { 'tailscale-user-login': 'ada@example.com' })).status, 401);
  assert.equal((await call('GET', '/api/tasks', BEARER)).status, 200);
  assert.equal((await call('POST', '/mcp', {}, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
  assert.notEqual((await call('GET', '/oauth/authorize')).status, 404, 'the consent step stays on the tailnet');
});

test('the daemon mounts the filter before any other middleware or route', async () => {
  const source = await readFile(new URL('../kernel-boot.ts', import.meta.url), 'utf8');
  const start = source.indexOf('const app = express();');
  assert.notEqual(start, -1);
  const firstMount = source.slice(start).search(/\bapp\.(?:use|get|post|put|patch|delete|all)\(|mount\w*\(app\b|register\w*\(app\b/);
  assert.notEqual(firstMount, -1);
  assert.match(source.slice(start + firstMount, start + firstMount + 120), /^app\.use\(\(req, res, next\) => \{\s*if \(!refuseFunnelRequest\(req, res\)\) next\(\);/);
});
