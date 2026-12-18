/**
 * The Funnel filter: a request marked by Tailscale as coming from the internet
 * reaches the MCP endpoint and its OAuth steps, and answers 404 everywhere
 * else; a tailnet or local request (no mark) is untouched.
 */
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { funnelMayReach, funnelRefuses, isFunnelRequest, pathnameOf, refuseFunnelRequest } from './funnel-filter.js';

const FUNNEL = { 'tailscale-funnel-request': '?1' };

test('only the connector paths are open to a Funnel request', () => {
  for (const path of [
    '/mcp', '/mcp/', '/oauth/register', '/oauth/token', '/oauth/revoke', '/oauth/token/',
    '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp',
    '/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp',
    '/mcp?session=1', '/oauth/token?x=1',
  ]) {
    assert.equal(funnelRefuses(FUNNEL, path), false, path);
  }
  for (const path of [
    '/', '/login', '/api/health', '/api/ui/agents', '/api/remote-mcp', '/api/remote-access', '/api/missions',
    '/oauth/authorize', '/oauth/authorize?client_id=x', '/oauth', '/oauth/register/extra',
    '/mcp/extra', '/mcp/../api/health', '//mcp', '/mcp%2f..%2fapi', '/.well-known/security.txt',
    '/.well-known/oauth-protected-resource/other', '/_next/static/x.js', '/terminal/ws',
  ]) {
    assert.equal(funnelRefuses(FUNNEL, path), true, path);
  }
});

test('an unmarked request is never refused', () => {
  for (const path of ['/', '/api/ui/agents', '/oauth/authorize', '/mcp']) {
    assert.equal(funnelRefuses({}, path), false, path);
    assert.equal(funnelRefuses({ 'tailscale-user-login': 'rom@example.com' }, path), false, path);
  }
});

test('the mark is read whatever its case and value', () => {
  assert.equal(isFunnelRequest({ 'Tailscale-Funnel-Request': '?1' }), true);
  assert.equal(isFunnelRequest({ 'tailscale-funnel-request': '?0' }), true);
  assert.equal(isFunnelRequest({ 'tailscale-funnel-request': ['?1', '?0'] }), true);
  assert.equal(isFunnelRequest({ 'tailscale-funnel-request': '' }), true);
  assert.equal(isFunnelRequest({ 'x-tailscale-funnel-request': '?1' }), false);
});

test('the query string is not part of the path', () => {
  assert.equal(pathnameOf('/mcp?a=b'), '/mcp');
  assert.equal(pathnameOf('/api/x#frag'), '/api/x');
  assert.equal(pathnameOf(undefined), '/');
  assert.equal(funnelRefuses(FUNNEL, '/login?next=/mcp'), true);
  assert.equal(funnelMayReach(pathnameOf('/mcp?next=/login')), true);
});

let base = '';
let server: ReturnType<typeof app.listen>;
const app = express();
app.use((req, res, next) => { if (!refuseFunnelRequest(req, res)) next(); });
app.all(/.*/, (_req, res) => { res.json({ reached: true }); });

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.close(); });

test('behind the middleware, a Funnel request is answered 404 before any route', async () => {
  for (const path of ['/api/health', '/api/ui/agents', '/oauth/authorize', '/login']) {
    const res = await fetch(`${base}${path}`, { headers: FUNNEL });
    assert.equal(res.status, 404, path);
    assert.deepEqual(await res.json(), { error: 'not found' });
  }
  for (const [method, path] of [['POST', '/mcp'], ['POST', '/oauth/register'], ['POST', '/oauth/token'], ['GET', '/.well-known/oauth-protected-resource']] as const) {
    const res = await fetch(`${base}${path}`, { method, headers: FUNNEL });
    assert.equal(res.status, 200, path);
  }
});

test('behind the middleware, a request with no mark reaches every route', async () => {
  for (const path of ['/api/health', '/oauth/authorize', '/login']) {
    assert.equal((await fetch(`${base}${path}`)).status, 200, path);
  }
});
