/**
 * Accepting an invitation asks for the mailed code before the app opens, as
 * the first account's setup does (`users/email-code-gate.ts`,
 * `docs/EMAIL-CODES.md`). The plugin that serves the accounts accepts the
 * invitation and opens the session itself; the core limits that session to
 * the code routes until the code is in. Witness daemon and fake relay on
 * 127.0.0.1:0; the plugin's accept route is played by a stand-in that makes
 * the same three calls the Multi-user plugin makes.
 *
 * What matters: an acceptance without a code, or with a wrong one, reaches
 * nothing of the app, not after a reload, not after a new sign-in, not over a
 * WebSocket; the right code opens everything; the accounts that existed before
 * keep their access.
 */
import '../../test-home.js';
import '../../../tests/helpers/paid-license.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { TEST_ACCOUNT_PROVIDER_ID } from '../../../tests/helpers/accounts.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
writeFileSync(join(process.env.TIMON_HOME!, 'timon.config.json'), JSON.stringify({ authThrottle: { maxAttempts: 1000 } }));

type RelayCall = { path: string; body: Record<string, string> };
const relayCalls: RelayCall[] = [];
const relay = express();
relay.use(express.json());
relay.post('/api/v1/mail/code', (req, res) => {
  relayCalls.push({ path: req.path, body: req.body as Record<string, string> });
  res.status(202).json({ sent: true });
});
relay.post('/api/v1/mail/verified', (req, res) => {
  relayCalls.push({ path: req.path, body: req.body as Record<string, string> });
  res.status(204).end();
});
const relayServer = relay.listen(0, '127.0.0.1');
await once(relayServer, 'listening');
const relayBase = `http://127.0.0.1:${(relayServer.address() as AddressInfo).port}`;

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes } = await import('./routes.js');
const { EmailCodeStore, EMAIL_CODE_RESEND_MS } = await import('../../users/email-code.js');
const { SESSION_COOKIE } = await import('../../users/session.js');
const { upgradeAuth } = await import('../../users/upgrade-auth.js');
const { emailCodeGateAllows } = await import('../../users/email-code-gate.js');
const { dbApi } = await import('../../db.js');
const { createAccountProviderFacade } = await import('../../plugins/account-provider-facade.js');

const TOKEN = 'witness-daemon-token';
const clock = { now: Date.now() };
const store = new EmailCodeStore({ now: () => clock.now, originRequests: Infinity });
const provider = createAccountProviderFacade({
  pluginId: TEST_ACCOUNT_PROVIDER_ID,
  assertPermission: () => {},
  trusted: true,
  onUnload: () => {},
});

const daemon = express();
daemon.use(express.json());
// The plugin's public `invite/accept`, ahead of the core's auth as a declared
// public path would be: the invited account turns active, then the provider
// opens its session — the code is not part of this call.
// It names the gesture with its invitation's id, as the plugin does (API 31).
daemon.post('/stand-in/invite/accept', (req, res) => {
  const { email, password } = req.body as { email: string; password: string };
  const account = provider.findByEmail(email);
  if (!account) { res.status(404).json({ error: 'invitation_not_found' }); return; }
  const operation = { operationId: `inv-${account.id}` };
  provider.update(account.id, { password, status: 'active' }, operation);
  provider.openSession(account.id, req, res, operation);
  res.json({ ok: true });
});

// Everything the daemon prints while the guest goes through, to prove no secret is in it.
const printed: string[] = [];
const consoleMethods = { log: console.log, warn: console.warn, error: console.error, info: console.info };
for (const name of Object.keys(consoleMethods) as Array<keyof typeof consoleMethods>) {
  console[name] = (...args: unknown[]) => { printed.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')); };
}
test.after(() => { Object.assign(console, consoleMethods); });
daemon.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
registerRoutes(daemon, { setupPolicy: 'free', emailVerification: true, emailCodes: store, mailRelay: { baseUrl: relayBase } });
// Any route of the app past the auth middleware.
daemon.get('/api/witness', (_req, res) => { res.json({ ok: true }); });
const server = daemon.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.close(); relayServer.close(); });

type Json = Record<string, unknown>;
async function call(method: string, path: string, body: unknown, cookie?: string): Promise<{ status: number; json: Json; res: Response }> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = `${SESSION_COOKIE}=${encodeURIComponent(cookie)}`;
  const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) as Json : {}, res };
}

const seenCookies = new Set<string>();
function sessionCookie(res: Response): string {
  for (const line of res.headers.getSetCookie()) {
    const match = new RegExp(`${SESSION_COOKIE}=([^;]+)`).exec(line);
    if (match?.[1]) {
      const value = decodeURIComponent(match[1]);
      seenCookies.add(value);
      return value;
    }
  }
  return '';
}

function lastCode(email: string): string {
  const sent = [...relayCalls].reverse().find((c) => c.path === '/api/v1/mail/code' && c.body.email === email);
  assert.ok(sent, `the relay received a code for ${email}`);
  return sent.body.code!;
}

function wrong(code: string): string {
  return code === '000000' ? '111111' : '000000';
}

function upgrade(cookie: string): IncomingMessage {
  return { headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(cookie)}` } } as unknown as IncomingMessage;
}

/** The app is shut, with the code that tells the page why. */
async function assertLimited(cookie: string, why: string): Promise<void> {
  const refused = await call('GET', '/api/witness', undefined, cookie);
  assert.equal(refused.status, 403, why);
  assert.equal(refused.json.code, 'email_code_required', why);
  const password = await call('POST', '/api/auth/password', { current: 'x', next: 'y' }, cookie);
  assert.equal(password.status, 403, `${why}: a core route under /api/auth is shut too`);
  assert.equal(upgradeAuth(upgrade(cookie)), undefined, `${why}: no WebSocket either`);
}

const GUEST = 'guest@example.com';
const PASSWORD = 'guest-password';
let guestId = '';
let cookie = '';

test('the gate lets through only what confirming the address or leaving needs', () => {
  assert.equal(emailCodeGateAllows('GET', '/api/auth/me'), true);
  assert.equal(emailCodeGateAllows('POST', '/api/auth/logout'), true);
  assert.equal(emailCodeGateAllows('POST', '/api/auth/email-verification'), true);
  assert.equal(emailCodeGateAllows('POST', '/api/auth/email-verification/resend'), true);
  assert.equal(emailCodeGateAllows('POST', '/api/auth/email-verification/confirm'), true);
  assert.equal(emailCodeGateAllows('GET', '/api/auth/email-verification/confirm'), false);
  assert.equal(emailCodeGateAllows('POST', '/api/auth/password'), false);
  assert.equal(emailCodeGateAllows('POST', '/api/auth/email-verification/confirm/x'), false);
  assert.equal(emailCodeGateAllows('GET', '/api/agents'), false);
});

test('an accepted invitation opens a session that reaches nothing but the code routes', async () => {
  guestId = provider.provision({ email: GUEST, name: 'Guest', password: 'invite-placeholder', status: 'invited' }).id;
  const accepted = await call('POST', '/stand-in/invite/accept', { email: GUEST, password: PASSWORD });
  assert.equal(accepted.status, 200);
  cookie = sessionCookie(accepted.res);
  assert.ok(cookie, 'the provider opened a session');

  const me = await call('GET', '/api/auth/me', undefined, cookie);
  assert.equal(me.status, 200);
  assert.equal((me.json.user as Json).email, GUEST);
  assert.equal(me.json.emailCodeRequired, true);
  await assertLimited(cookie, 'right after accepting');
});

test('confirming without a code, or with a wrong one, opens nothing', async () => {
  const noBody = await call('POST', '/api/auth/email-verification/confirm', {}, cookie);
  assert.equal(noBody.status, 400);
  assert.equal(noBody.json.code, 'invalid_request');
  const noCode = await call('POST', '/api/auth/email-verification/confirm', { challengeId: 'a'.repeat(32) }, cookie);
  assert.equal(noCode.status, 400);
  await assertLimited(cookie, 'after a confirmation without a code');

  const asked = await call('POST', '/api/auth/email-verification', {}, cookie);
  assert.equal(asked.status, 202);
  const code = lastCode(GUEST);
  const refused = await call('POST', '/api/auth/email-verification/confirm', { challengeId: asked.json.challengeId, code: wrong(code) }, cookie);
  assert.equal(refused.status, 400);
  assert.equal(refused.json.code, 'email_code_invalid');
  await assertLimited(cookie, 'after a wrong code');

  // A challenge that does not exist confirms nothing either.
  const unknown = await call('POST', '/api/auth/email-verification/confirm', { challengeId: 'b'.repeat(32), code }, cookie);
  assert.equal(unknown.status, 410);
  await assertLimited(cookie, 'after an unknown challenge');
  assert.equal(dbApi.userEmailUnverified(guestId), true);
});

test('a new sign-in keeps the limit: it lives on the account, not on the session', async () => {
  const out = await call('POST', '/api/auth/logout', {}, cookie);
  assert.equal(out.status, 200);
  const login = await call('POST', '/api/auth/login', { email: GUEST, password: PASSWORD });
  assert.equal(login.status, 200);
  assert.equal(login.json.emailCodeRequired, true);
  cookie = sessionCookie(login.res);
  assert.ok(cookie);
  await assertLimited(cookie, 'after signing in again');
});

test('the right code opens the app, on this session and the next', async () => {
  clock.now += EMAIL_CODE_RESEND_MS;
  const asked = await call('POST', '/api/auth/email-verification', {}, cookie);
  assert.equal(asked.status, 202);
  const ok = await call('POST', '/api/auth/email-verification/confirm', { challengeId: asked.json.challengeId, code: lastCode(GUEST) }, cookie);
  assert.equal(ok.status, 200);
  assert.ok(relayCalls.some((c) => c.path === '/api/v1/mail/verified' && c.body.email === GUEST));

  const open = await call('GET', '/api/witness', undefined, cookie);
  assert.equal(open.status, 200);
  assert.ok(upgradeAuth(upgrade(cookie)));
  const me = await call('GET', '/api/auth/me', undefined, cookie);
  assert.equal(me.json.emailCodeRequired, false);
  assert.equal(me.json.emailUnverified, false);

  const login = await call('POST', '/api/auth/login', { email: GUEST, password: PASSWORD });
  assert.equal(login.json.emailCodeRequired, false);
  assert.equal((await call('GET', '/api/witness', undefined, sessionCookie(login.res))).status, 200);
});

test('a session the provider opens for a confirmed address is not limited', async () => {
  // The guest confirmed above: opening a session for them again changes nothing.
  const again = await call('POST', '/stand-in/invite/accept', { email: GUEST, password: PASSWORD });
  assert.equal(again.status, 200);
  assert.equal((await call('GET', '/api/witness', undefined, sessionCookie(again.res))).status, 200);
});

test('an account that existed before keeps its access, confirmed or not', async () => {
  // A member made before this change: unconfirmed, but its sessions never
  // came through an acceptance. It confirms from its profile when it likes.
  const member = provider.provision({ email: 'member@example.com', name: 'Member', password: 'member-password' });
  assert.equal(dbApi.userEmailUnverified(member.id), true);
  const login = await call('POST', '/api/auth/login', { email: 'member@example.com', password: 'member-password' });
  assert.equal(login.status, 200);
  assert.equal(login.json.emailCodeRequired, false);
  assert.equal((await call('GET', '/api/witness', undefined, sessionCookie(login.res))).status, 200);
});

test('the daemon token is never limited', async () => {
  const res = await fetch(`${base}/api/witness`, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(res.status, 200);
});

test('the acceptance reads back under its operation, limited first, then not', () => {
  const lines = dbApi.listAuditLog(1000, { operationId: `inv-${guestId}` });
  const opened = lines.filter((row) => row.action === 'session.open').reverse();
  assert.equal(opened.length, 2, 'the first acceptance, then the one after the code');
  assert.deepEqual(opened.map((row) => JSON.parse(row.detail ?? '{}').after), [
    { emailConfirmationRequired: true },
    { emailConfirmationRequired: false },
  ]);
  assert.ok(lines.some((row) => row.action === 'user.set_password'), 'the password change is on the gesture');
  assert.ok(lines.every((row) => row.target === `user:${guestId}`));
  // The code typed by the guest is on its own line, outside the provider's gesture.
  assert.ok(dbApi.listAuditLog(1000, { target: `user:${guestId}` }).some((row) => row.action === 'user.email_verified'));
});

test('no password, mailed code or session cookie reaches the audit log or the console', () => {
  const secrets = [
    PASSWORD,
    'invite-placeholder',
    'member-password',
    ...relayCalls.map((c) => c.body.code).filter((code): code is string => typeof code === 'string'),
    ...seenCookies,
  ];
  assert.ok(secrets.length > 5, 'codes and cookies were collected');
  const audit = JSON.stringify(dbApi.listAuditLog(1000));
  const output = printed.join('\n');
  for (const secret of secrets) {
    assert.ok(!audit.includes(secret), 'a secret is in the audit log');
    assert.ok(!output.includes(secret), 'a secret is in the console');
  }
});
