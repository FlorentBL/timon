import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { proxy } from '../../proxy';
import { isMcpClientRequest, MCP_CLIENT_HOST_HEADER, mcpRelayRewrite, relayDaemonPath, relayHeaders } from './mcp-client-paths';
import { isMcpClientPath, loginReturnPath, pageRequiresLogin } from '../auth';
import { legacyAreaTarget } from '../plugins-routes';
import { SESSION_COOKIE } from './proxy-auth';

function req(method: string, headers: Record<string, string> = {}) {
  return { method, headers: new Headers(headers) };
}

test('a client on /mcp is relayed, a browser opening the MCP page is not', () => {
  assert.equal(isMcpClientRequest(req('POST', { accept: 'application/json, text/event-stream' }), '/mcp'), true);
  assert.equal(isMcpClientRequest(req('GET', { accept: 'text/event-stream' }), '/mcp'), true);
  assert.equal(isMcpClientRequest(req('DELETE'), '/mcp'), true);
  assert.equal(isMcpClientRequest(req('GET', { accept: 'text/html,application/xhtml+xml' }), '/mcp'), false);
  assert.equal(isMcpClientRequest(req('POST'), '/mcp/servers'), false);
  assert.equal(isMcpClientRequest(req('POST'), '/agents'), false);
});

test('the OAuth metadata a client derives from /mcp is relayed, nothing else of the daemon is', () => {
  assert.equal(mcpRelayRewrite(req('POST'), '/mcp'), '/api/mcp-relay');
  assert.equal(mcpRelayRewrite(req('GET'), '/.well-known/oauth-protected-resource/mcp'), '/api/mcp-relay/well-known/oauth-protected-resource/mcp');
  assert.equal(mcpRelayRewrite(req('GET'), '/.well-known/oauth-authorization-server'), '/api/mcp-relay/well-known/oauth-authorization-server');
  assert.equal(mcpRelayRewrite(req('GET'), '/.well-known/openid-configuration'), null);
  assert.equal(mcpRelayRewrite(req('GET', { accept: 'text/html' }), '/mcp'), null);
  assert.equal(relayDaemonPath([]), '/mcp');
  assert.equal(relayDaemonPath(['well-known', 'oauth-protected-resource', 'mcp']), '/.well-known/oauth-protected-resource/mcp');
  assert.equal(relayDaemonPath(['well-known', 'oauth-authorization-server', 'api', 'remote-mcp']), '/.well-known/oauth-authorization-server/api/remote-mcp');
  for (const bad of [['api', 'agents'], ['well-known', '..', 'api', 'agents'], ['well-known', 'oauth-protected-resource', 'x'], ['oauth', 'token']]) {
    assert.equal(relayDaemonPath(bad), null, bad.join('/'));
  }
});

test('the relay never passes the session cookie, and names the host the client used', () => {
  const out = relayHeaders(new Headers({
    cookie: 'timon_session=secret', authorization: 'Bearer tmoa_x', host: 'box.tail1.ts.net', 'content-type': 'application/json',
  }));
  assert.equal(out.get('cookie'), null);
  assert.equal(out.get('authorization'), 'Bearer tmoa_x');
  assert.equal(out.get('x-forwarded-host'), 'box.tail1.ts.net');
  // No proxy said the scheme: the daemon infers it.
  assert.equal(out.get('x-forwarded-proto'), null);
  assert.equal(relayHeaders(new Headers({ 'x-forwarded-proto': 'https, http' })).get('x-forwarded-proto'), 'https');
  assert.equal(relayHeaders(new Headers({ 'x-forwarded-proto': 'gopher' })).get('x-forwarded-proto'), null);
  // Across the proxy's rewrite of `/mcp`, the client's host wins over Next's own.
  const rewritten = relayHeaders(new Headers({ host: 'localhost:3100', [MCP_CLIENT_HOST_HEADER]: 'box.tail1.ts.net' }));
  assert.equal(rewritten.get('x-forwarded-host'), 'box.tail1.ts.net');
});

test('the MCP page moved, the MCP endpoint did not', async () => {
  const call = (method: string, accept: string) => proxy(new NextRequest('http://localhost:3100/mcp', { method, headers: { accept } }));
  for (const [method, accept] of [['POST', 'application/json, text/event-stream'], ['GET', 'text/event-stream'], ['DELETE', '*/*']] as const) {
    assert.match(call(method, accept).headers.get('x-middleware-rewrite') ?? '', /\/api\/mcp-relay$/, method);
  }
  // A browser goes on to the page, which forwards it with its parameters.
  const browser = new NextRequest('http://localhost:3100/mcp?oauth=success', { headers: { accept: 'text/html', cookie: `${SESSION_COOKIE}=s` } });
  assert.equal(proxy(browser).headers.get('x-middleware-rewrite'), null);
  assert.equal(legacyAreaTarget('mcp', browser.nextUrl.searchParams), '/plugins/connectors?oauth=success');
  for (const path of ['/plugins/connectors', '/plugins/connectors/connected', '/plugins/connectors/item/mcp']) {
    assert.equal(mcpRelayRewrite(req('POST'), path), null, path);
  }
});

test("a client's OAuth steps never redirect to the sign-in page, the consent page does", () => {
  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server/mcp', '/oauth/token', '/oauth/register', '/oauth/revoke']) {
    assert.equal(isMcpClientPath(path), true, path);
    assert.equal(pageRequiresLogin(path), false, path);
  }
  assert.equal(pageRequiresLogin('/oauth/authorize'), true);
  assert.equal(pageRequiresLogin('/.well-known/other'), true);
});

test('the sign-in page only returns to the consent page', () => {
  assert.equal(loginReturnPath('/oauth/authorize?client_id=a&state=b'), '/oauth/authorize?client_id=a&state=b');
  assert.equal(loginReturnPath('/oauth/authorize'), '/oauth/authorize');
  for (const bad of [null, '', '/', '/agents', 'https://evil.example/oauth/authorize', '//evil.example/oauth/authorize',
    '/oauth/authorizeX', '/oauth/authorize/../agents', '/oauth/authorize?x=\\evil']) {
    assert.equal(loginReturnPath(bad), null, String(bad));
  }
});
