import assert from 'node:assert/strict';
import test from 'node:test';
import { funnelMayReach, funnelRefuses, isFunnelRequest } from './funnel-filter';

const FUNNEL = { 'tailscale-funnel-request': '?1' };

test('a Funnel request reaches the connector paths and nothing else', () => {
  for (const [method, url] of [
    ['POST', '/mcp'], ['DELETE', '/mcp/'], ['POST', '/oauth/register'], ['POST', '/oauth/token'], ['POST', '/oauth/revoke'],
    ['GET', '/.well-known/oauth-protected-resource'], ['GET', '/.well-known/oauth-protected-resource/mcp'],
    ['GET', '/.well-known/oauth-authorization-server'], ['GET', '/.well-known/oauth-authorization-server/mcp?x=1'],
  ] as const) {
    assert.equal(funnelRefuses(method, url, FUNNEL), false, `${method} ${url}`);
  }
  for (const url of [
    '/', '/login', '/chat', '/agents', '/api/health', '/api/ui/auth/login', '/api/ui/agents', '/api/mcp-relay',
    '/api/mcp-relay/well-known/oauth-protected-resource', '/api/remote-mcp', '/api/remote-access',
    '/oauth/authorize', '/oauth/authorize?client_id=x&redirect_uri=y', '/oauth', '/oauth/token/x',
    '/mcp/x', '/MCP', '//mcp', '/mcp/../api/ui/agents', '/_next/static/chunk.js', '/manifest.webmanifest',
    '/logo-192.png', '/terminal/ws', '/_next/hmr', '/.well-known/security.txt',
  ]) {
    assert.equal(funnelRefuses('GET', url, FUNNEL), true, url);
    assert.equal(funnelRefuses('POST', url, FUNNEL), true, url);
  }
});

test('a browser asking for the MCP page through Funnel is refused, a client is not', () => {
  const html = { ...FUNNEL, accept: 'text/html,application/xhtml+xml' };
  assert.equal(funnelMayReach('GET', '/mcp', html), false);
  assert.equal(funnelMayReach('HEAD', '/mcp/', html), false);
  assert.equal(funnelMayReach('GET', '/mcp', { ...FUNNEL, accept: 'text/event-stream' }), true);
  assert.equal(funnelMayReach('POST', '/mcp', { ...FUNNEL, accept: 'application/json, text/event-stream' }), true);
  assert.equal(funnelMayReach('POST', '/mcp', html), true);
});

test('a request with no mark is never refused, whatever the path', () => {
  for (const url of ['/', '/api/ui/agents', '/oauth/authorize', '/mcp']) {
    assert.equal(funnelRefuses('GET', url, {}), false, url);
    assert.equal(funnelRefuses('GET', url, { 'tailscale-user-login': 'someone@example.com' }), false, url);
  }
});

test('the mark counts whatever its case and value, and only under its own name', () => {
  assert.equal(isFunnelRequest({ 'Tailscale-Funnel-Request': '?1' }), true);
  assert.equal(isFunnelRequest({ 'tailscale-funnel-request': '?0' }), true);
  assert.equal(isFunnelRequest({ 'tailscale-funnel-request': ['?1'] }), true);
  assert.equal(isFunnelRequest({ 'x-funnel-request': '?1' }), false);
});

test('the custom server applies the filter to requests and to upgrades', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../server.ts', import.meta.url), 'utf8');
  assert.match(source, /funnelRefuses\(req\.method, req\.url, req\.headers\)/);
  assert.match(source, /isFunnelRequest\(req\.headers\) \|\| misdirected\(req\)/);
});

test('the custom server refuses a Funnel request before anything else handles it', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../server.ts', import.meta.url), 'utf8');
  const handler = source.slice(source.indexOf('http.createServer((req, res) => {'));
  const filter = handler.indexOf('funnelRefuses(req.method, req.url, req.headers)');
  assert.notEqual(filter, -1);
  // The relay to the daemon and Next both come after: neither sees a refused request.
  for (const later of ['misdirected(req)', 'windowPolicy(req, res)', 'relayIncomingWrite(req, res)', 'handle(req, res)']) {
    const at = handler.indexOf(later);
    assert.notEqual(at, -1, later);
    assert.ok(filter < at, `${later} runs after the Funnel filter`);
  }
  const upgrade = source.slice(source.indexOf("server.on('upgrade'"));
  assert.ok(upgrade.indexOf('isFunnelRequest(req.headers)') < upgrade.indexOf('handleTerminalUpgrade('));
});
