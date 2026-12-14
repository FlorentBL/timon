/**
 * What `oauth.ts` offers a client registered by hand as a native app (Google's
 * agent client): a loopback redirect whatever public address the daemon has,
 * the publisher's own authorize parameters, the `id_token` kept apart from the
 * tokens, a refresh refusal that names its OAuth code, and flows of another
 * kind finished by the module that owns them behind the shared callback route.
 */
import { createTestAccount } from '../tests/helpers/accounts.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const HOME = mkdtempSync(join(tmpdir(), 'timon-oauth-static-'));
process.env.TIMON_HOME = HOME;
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
delete process.env.TIMON_PUBLIC_APP_URL;
writeFileSync(join(HOME, 'timon.config.json'), JSON.stringify({ version: 1, app: { enabled: true, listen: { port: 3101 } } }));

await import('../tests/helpers/paid-license.js');
const { createDaemonAuthMiddleware } = await import('./plugins-bundled/http/auth.js');
const { dbApi } = await import('./db.js');
const { hashPassword } = await import('./users/password.js');
const { registerRoutes } = await import('./plugins-bundled/agents/routes.js');
const {
  OAUTH_CALLBACK_PATH, OAuthFlowError, OAuthRefreshError, buildAuthorizeUrl, exchangeCode, exchangeCodeWithIdToken,
  loopbackRedirectUri, oauthRedirectUri, pkcePair, putPending, refreshTokens, registerOAuthFlowCompletion,
  resetOAuthFlowsForTests, restartOAuthFlowsForTests, randomState,
} = await import('./oauth.js');
type PendingAuth = import('./oauth.js').PendingAuth;

createTestAccount(dbApi, { email: 'static@example.com', name: 'Static', passwordHash: await hashPassword('super-secret'), isSuperadmin: true });

const REFRESH_SECRET = 'refresh-token-that-must-never-leak';

/** The publisher: a token endpoint whose answer each test sets. */
let tokenAnswer: { status: number; body: unknown } = { status: 200, body: {} };
const exchanges: URLSearchParams[] = [];
const publisher = express();
publisher.post('/token', express.urlencoded({ extended: false }), (req, res) => {
  exchanges.push(new URLSearchParams(req.body as Record<string, string>));
  res.status(tokenAnswer.status).json(tokenAnswer.body);
});
const publisherServer = publisher.listen(0, '127.0.0.1');
await once(publisherServer, 'listening');
const issuer = `http://127.0.0.1:${(publisherServer.address() as AddressInfo).port}`;
const metadata = { authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token` };
const client = { client_id: 'static-client', client_secret: 'not-confidential' };

const app = express();
app.use(createDaemonAuthMiddleware({ token: 'witness-daemon-token', required: true }));
app.use(express.json());
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.close(); publisherServer.close(); });

const warnings: string[] = [];
const realWarn = console.warn;
console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(' ')); };
test.after(() => { console.warn = realWarn; });

async function callback(query: Record<string, string>): Promise<{ status: number; html: string }> {
  const r = await fetch(`${base}${OAUTH_CALLBACK_PATH}?${new URLSearchParams(query).toString()}`);
  return { status: r.status, html: await r.text() };
}

function googleFlow(payload: unknown): { state: string; flow: PendingAuth } {
  const state = randomState();
  const flow: PendingAuth = {
    mcp_id: 'google:connector', code_verifier: pkcePair().verifier, redirect_uri: loopbackRedirectUri(3001),
    metadata, client, created_at: Date.now(), kind: 'google', payload,
  };
  putPending(state, flow);
  return { state, flow };
}

test('the loopback redirect ignores a public https address', () => {
  assert.equal(loopbackRedirectUri(3010), 'http://127.0.0.1:3010/api/mcp/oauth/callback');
  // The publisher-registered path stays as it was for every other client.
  assert.equal(oauthRedirectUri('https://timon.example.com', 3010), 'https://timon.example.com/api/mcp/oauth/callback');
});

test('extra authorize parameters are set, and cannot replace those the flow relies on', () => {
  const url = new URL(buildAuthorizeUrl(metadata, client, loopbackRedirectUri(3001), 'the-state', 'the-challenge', 'openid email', {
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true',
    state: 'forged', redirect_uri: 'https://evil.example', code_challenge_method: 'plain',
  }));
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('prompt'), 'consent');
  assert.equal(url.searchParams.get('include_granted_scopes'), 'true');
  assert.equal(url.searchParams.get('state'), 'the-state');
  assert.equal(url.searchParams.get('redirect_uri'), 'http://127.0.0.1:3001/api/mcp/oauth/callback');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('client_secret'), null, 'the secret never travels in a URL');
});

test('the id_token is kept apart from the tokens', async () => {
  tokenAnswer = { status: 200, body: { access_token: 'at', refresh_token: 'rt', expires_in: 3600, scope: 'openid', id_token: 'header.payload.sig' } };
  const full = await exchangeCodeWithIdToken(metadata, client, loopbackRedirectUri(3001), 'code', 'verifier');
  assert.equal(full.id_token, 'header.payload.sig');
  assert.equal(full.tokens.access_token, 'at');
  assert.equal('id_token' in full.tokens, false);
  const tokens = await exchangeCode(metadata, client, loopbackRedirectUri(3001), 'code', 'verifier');
  assert.equal('id_token' in tokens, false, 'an MCP server never stores it');
  assert.equal(exchanges.at(-1)?.get('client_secret'), 'not-confidential', 'the secret goes in the body');
});

test('a refused refresh names its OAuth code, never the body', async () => {
  tokenAnswer = { status: 400, body: { error: 'invalid_grant', error_description: `token ${REFRESH_SECRET} expired` } };
  await assert.rejects(refreshTokens(metadata, client, REFRESH_SECRET), (err: unknown) => {
    assert.ok(err instanceof OAuthRefreshError);
    assert.equal(err.status, 400);
    assert.equal(err.code, 'invalid_grant');
    assert.equal(err.message.includes(REFRESH_SECRET), false);
    return true;
  });
  tokenAnswer = { status: 400, body: { error: REFRESH_SECRET } };
  await assert.rejects(refreshTokens(metadata, client, REFRESH_SECRET), (err: unknown) => {
    assert.ok(err instanceof OAuthRefreshError);
    assert.equal(err.code, 'unknown_error', 'a free-form code is never echoed');
    return true;
  });
  tokenAnswer = { status: 503, body: 'not json' };
  await assert.rejects(refreshTokens(metadata, client, REFRESH_SECRET), (err: unknown) => {
    assert.ok(err instanceof OAuthRefreshError);
    assert.equal(err.status, 503);
    return true;
  });
});

test('a flow of another kind is finished by its module, after a restart too', async () => {
  resetOAuthFlowsForTests();
  const seen: { payload: unknown; code: string }[] = [];
  const dispose = registerOAuthFlowCompletion('google', async (flow, code) => {
    seen.push({ payload: flow.payload, code });
    return { message: 'Google account connected.' };
  });
  try {
    const { state } = googleFlow({ levels: { gmail: 'read' } });
    restartOAuthFlowsForTests();
    const { status, html } = await callback({ state, code: 'the-code' });
    assert.equal(status, 200, html);
    assert.match(html, /Google account connected/);
    assert.deepEqual(seen, [{ payload: { levels: { gmail: 'read' } }, code: 'the-code' }]);
    // One use only.
    const replay = await callback({ state, code: 'the-code' });
    assert.equal(replay.status, 200);
    assert.equal(seen.length, 1, 'a replay does not finish it twice');
  } finally {
    dispose();
  }
});

test('the module switched off, its flow is refused with a reason', async () => {
  resetOAuthFlowsForTests();
  const { state } = googleFlow({});
  const { status, html } = await callback({ state, code: 'the-code' });
  assert.equal(status, 503);
  assert.match(html, /switched off/);
});

test("a completion's failure shows its own words only when they are safe", async () => {
  resetOAuthFlowsForTests();
  let fail: Error = new OAuthFlowError('Google did not say which account consented.');
  const dispose = registerOAuthFlowCompletion('google', async () => { throw fail; });
  try {
    const first = await callback({ state: googleFlow({}).state, code: 'c' });
    assert.equal(first.status, 500);
    assert.match(first.html, /did not say which account/);
    fail = new Error(`vault failed on ${REFRESH_SECRET}`);
    const second = await callback({ state: googleFlow({}).state, code: 'c' });
    assert.equal(second.status, 500);
    assert.equal(second.html.includes(REFRESH_SECRET), false);
    assert.match(second.html, /could not be completed/);
    assert.equal(warnings.some((w) => w.includes(REFRESH_SECRET)), false);
  } finally {
    dispose();
  }
});
