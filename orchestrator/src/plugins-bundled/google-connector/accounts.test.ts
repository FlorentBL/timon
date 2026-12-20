/**
 * The accounts store: one sealed row per account and client, the access token
 * refreshed once at a time, `reconnect_required` on `invalid_grant` only (one
 * notification), nothing changed by a passing failure, another client's
 * tokens never used, and nothing stored with the vault off.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dbApi } from '../../db.js';
import { isSealed } from '../../secrets/box.js';
import { resolveMasterKey } from '../../secrets/key.js';
import { resetActiveModules, setActiveModules } from '../../kernel/module-state.js';
import {
  accountId, clearGoogleAccountsForTests, getGoogleAccount, googleAccessToken, GoogleAccountError,
  googleAccountRowsForTests, listGoogleAccounts, saveGoogleConsent, servedServices,
} from './accounts.js';
import { clientIdHash, resetGoogleAgentClientForTests } from './client.js';
import { identityFromIdToken } from './id-token.js';

resolveMasterKey({ keyring: null });

const A = 'https://www.googleapis.com/auth/';
const CLIENT_ID = '1234-devclient.apps.googleusercontent.com';
const CLIENT_SECRET = 'GOCSPX-not-a-real-secret';
process.env.TIMON_GOOGLE_AGENT_CLIENT_ID = CLIENT_ID;
process.env.TIMON_GOOGLE_AGENT_CLIENT_SECRET = CLIENT_SECRET;
resetGoogleAgentClientForTests();

const logged: string[] = [];
for (const level of ['log', 'warn', 'error', 'info'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); original(...args); };
}

/** Google's token endpoint, answered by each test. */
let answer: () => Response = () => Response.json({});
const refreshes: URLSearchParams[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url === 'https://oauth2.googleapis.com/token') {
    refreshes.push(new URLSearchParams(String(init?.body ?? '')));
    await new Promise((r) => setTimeout(r, 20));
    return answer();
  }
  return realFetch(input, init);
};
test.after(() => { globalThis.fetch = realFetch; });

function connect(sub: string, opts: { expiresIn?: number; scope?: string; refresh?: string | null } = {}) {
  return saveGoogleConsent({
    identity: { sub, email: `${sub}@example.com` },
    tokens: {
      access_token: `at-${sub}`,
      token_type: 'Bearer',
      ...(opts.refresh === null ? {} : { refresh_token: opts.refresh ?? `rt-${sub}` }),
      expires_at: Date.now() + (opts.expiresIn ?? 3600) * 1000,
      scope: opts.scope ?? `openid ${A}userinfo.email ${A}gmail.readonly ${A}gmail.compose`,
    },
    levels: { gmail: 'draft', calendar: 'none', drive: 'none' },
    requestedScopes: [],
    connectedBy: null,
  });
}

function notificationsFor(id: string): number {
  return dbApi.listNotifications({ limit: 200 }).filter((n) => n.anchor === `google-account:${id}`).length;
}

test('a consent is one sealed row, keyed by client and sub; the view holds no token', () => {
  clearGoogleAccountsForTests();
  const view = connect('100');
  const rows = googleAccountRowsForTests();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.key, `@settings/accounts/${clientIdHash(CLIENT_ID)}/100`);
  assert.ok(isSealed(rows[0]!.value));
  assert.equal(rows[0]!.value.includes('rt-100'), false);
  assert.equal(view.id, accountId('100'));
  assert.notEqual(view.id, '100', 'the sub is never the public id');
  assert.deepEqual(view.granted, { gmail: 'draft', calendar: 'none', drive: 'none' });
  assert.deepEqual(servedServices(view), ['gmail']);
  assert.equal(JSON.stringify(listGoogleAccounts()).includes('at-100'), false, 'no token in the list');
});

test('a fresh token is served without asking Google; an expiring one is refreshed once for concurrent callers', async () => {
  clearGoogleAccountsForTests();
  const view = connect('200', { expiresIn: 30 });
  refreshes.length = 0;
  answer = () => Response.json({ access_token: 'at-200-new', expires_in: 3600, scope: `openid ${A}gmail.readonly` });
  const tokens = await Promise.all([googleAccessToken(view.id), googleAccessToken(view.id), googleAccessToken(view.id)]);
  assert.deepEqual(tokens, ['at-200-new', 'at-200-new', 'at-200-new']);
  assert.equal(refreshes.length, 1, 'one refresh per account at a time');
  assert.equal(refreshes[0]!.get('client_secret'), CLIENT_SECRET, 'the secret goes in the body');
  assert.equal(refreshes[0]!.get('refresh_token'), 'rt-200');
  assert.equal(await googleAccessToken(view.id), 'at-200-new', 'now fresh: no second refresh');
  assert.equal(refreshes.length, 1);
  assert.deepEqual(getGoogleAccount(view.id)?.granted.gmail, 'read', 'the scopes of the refresh answer are kept');
});

test('callers refused the same token share one refresh; one arriving after it takes the new token', async () => {
  clearGoogleAccountsForTests();
  const view = connect('210');
  refreshes.length = 0;
  answer = () => Response.json({ access_token: 'at-210-new', expires_in: 3600 });
  const refused = await Promise.all([1, 2, 3].map(() => googleAccessToken(view.id, { rejected: 'at-210' })));
  assert.deepEqual(refused, ['at-210-new', 'at-210-new', 'at-210-new']);
  assert.equal(refreshes.length, 1, 'one refresh for every caller refused the same token');
  assert.equal(await googleAccessToken(view.id, { rejected: 'at-210' }), 'at-210-new', 'a late caller finds the renewed token');
  assert.equal(refreshes.length, 1, 'no second refresh for a token already replaced');
  assert.equal(getGoogleAccount(view.id)?.state, 'connected');
});

test('an invalid_grant for a refresh token a consent replaced meanwhile does not turn the account', async () => {
  clearGoogleAccountsForTests();
  const view = connect('220', { expiresIn: 0 });
  answer = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
  const pending = googleAccessToken(view.id);
  // The person reconnects while Google answers the old refresh token's refusal.
  connect('220', { refresh: 'rt-220-new' });
  assert.equal(await pending, 'at-220', 'the stored token of the new consent');
  assert.equal(getGoogleAccount(view.id)?.state, 'connected');
  assert.equal(notificationsFor(view.id), 0);
});

test('a passing failure changes nothing; invalid_grant asks to reconnect, once', async () => {
  clearGoogleAccountsForTests();
  const view = connect('300', { expiresIn: 0 });
  answer = () => new Response('upstream down', { status: 503 });
  await assert.rejects(googleAccessToken(view.id), (e: unknown) => e instanceof GoogleAccountError && e.code === 'upstream');
  assert.equal(getGoogleAccount(view.id)?.state, 'connected');
  assert.equal(notificationsFor(view.id), 0);

  answer = () => Response.json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked rt-300' }, { status: 400 });
  await assert.rejects(googleAccessToken(view.id), (e: unknown) => e instanceof GoogleAccountError && e.code === 'reconnect_required');
  const after = getGoogleAccount(view.id);
  assert.equal(after?.state, 'reconnect_required');
  assert.equal(after?.reconnect_reason, 'invalid_grant');
  assert.equal(notificationsFor(view.id), 1);
  const before = refreshes.length;
  await assert.rejects(googleAccessToken(view.id, { force: true }), (e: unknown) => e instanceof GoogleAccountError && e.code === 'reconnect_required');
  assert.equal(refreshes.length, before, 'no call to Google once reconnect is required');
  assert.equal(notificationsFor(view.id), 1, 'one notification per account, not per call');

  // A new consent puts it back and closes the card.
  connect('300');
  assert.equal(getGoogleAccount(view.id)?.state, 'connected');
});

test('an account consented with no refresh token must be reconnected', () => {
  clearGoogleAccountsForTests();
  const view = connect('400', { refresh: null });
  assert.equal(view.state, 'reconnect_required');
  assert.equal(view.reconnect_reason, 'no_refresh_token');
});

test("another client's account asks to reconnect, and its token is never used", async () => {
  clearGoogleAccountsForTests();
  const view = connect('500');
  process.env.TIMON_GOOGLE_AGENT_CLIENT_ID = '5678-prodclient.apps.googleusercontent.com';
  try {
    const listed = listGoogleAccounts();
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.state, 'reconnect_required');
    assert.equal(listed[0]!.reconnect_reason, 'client_changed');
    await assert.rejects(googleAccessToken(view.id), (e: unknown) => e instanceof GoogleAccountError && e.code === 'reconnect_required');
    // Reconnected under the new client: that row wins.
    connect('500');
    assert.equal(listGoogleAccounts().length, 1);
    assert.equal(listGoogleAccounts()[0]!.state, 'connected');
  } finally {
    process.env.TIMON_GOOGLE_AGENT_CLIENT_ID = CLIENT_ID;
  }
});

test('the vault off: nothing read, nothing stored', async () => {
  clearGoogleAccountsForTests();
  const view = connect('600');
  setActiveModules(['@timon/agents', '@timon/notifications']);
  try {
    assert.deepEqual(listGoogleAccounts(), []);
    assert.throws(() => connect('601'), (e: unknown) => e instanceof GoogleAccountError && e.code === 'unavailable');
    await assert.rejects(googleAccessToken(view.id), (e: unknown) => e instanceof GoogleAccountError && e.code === 'unavailable');
  } finally {
    resetActiveModules();
  }
  assert.equal(googleAccountRowsForTests().length, 1);
});

test('the id_token must come from Google for our client', () => {
  const token = (claims: Record<string, unknown>) =>
    `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;
  const good = { iss: 'https://accounts.google.com', aud: CLIENT_ID, sub: '42', email: 'x@example.com', exp: Date.now() / 1000 + 600 };
  assert.deepEqual(identityFromIdToken(token(good), CLIENT_ID), { sub: '42', email: 'x@example.com' });
  assert.throws(() => identityFromIdToken(undefined, CLIENT_ID), /which account/);
  assert.throws(() => identityFromIdToken(token({ ...good, aud: 'someone-else' }), CLIENT_ID), /did not come from Google/);
  assert.throws(() => identityFromIdToken(token({ ...good, iss: 'https://evil.example' }), CLIENT_ID), /did not come from Google/);
  assert.throws(() => identityFromIdToken(token({ ...good, exp: 1 }), CLIENT_ID), /expired/);
  assert.throws(() => identityFromIdToken('not-a-jwt', CLIENT_ID), /which account/);
});

test('no token nor secret was ever printed', () => {
  const printed = logged.join('\n');
  for (const secret of [CLIENT_SECRET, 'rt-300', 'rt-200', 'at-200-new']) assert.equal(printed.includes(secret), false, secret);
});
