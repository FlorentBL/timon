/**
 * API 31 — the account provider's gestures are traceable and can be resumed:
 * one operation id across their audit lines, the values before and after a
 * change, the person who asked, and a creation retried under its operation
 * that finishes instead of failing. Never a secret in the log.
 */
import '../test-home.js';
import '../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestAccount, stopServingTestAccounts } from '../../tests/helpers/accounts.js';

stopServingTestAccounts();

const { dbApi } = await import('../db.js');
const { createAccountProviderFacade, AccountProviderError } = await import('./account-provider-facade.js');
const { verifyPassword } = await import('../users/password.js');

let caller: string | null = null;
const disposers: Array<() => void> = [];
const provider = createAccountProviderFacade({
  pluginId: 'team',
  assertPermission: () => {},
  trusted: true,
  onUnload: (fn) => { disposers.push(fn); },
  callerUserId: () => caller,
  delegatedCaller: () => false,
});
const fakeReq = { header: () => undefined };
const fakeRes = () => ({ setHeader() { return this; } });
const invalid = (err: unknown) => err instanceof AccountProviderError && err.code === 'invalid';
const duplicate = (err: unknown) => err instanceof AccountProviderError && err.code === 'duplicate';

const admin = createTestAccount(dbApi, { email: 'admin@example.com', name: 'Admin', passwordHash: 'x', isSuperadmin: true });

test.after(() => { for (const fn of disposers.splice(0)) fn(); });

test('a creation names the person who asked, its operation and what it created', () => {
  caller = admin.id;
  const made = provider.provision({ email: 'ada@example.com', name: 'Ada', password: 'first-password', status: 'invited' }, { operationId: 'inv-1' });
  const [line] = provider.auditLog({ operationId: 'inv-1' });
  assert.equal(line!.action, 'user.create');
  assert.equal(line!.userId, admin.id, 'the superadmin who invited is the initiator');
  assert.equal(line!.operationId, 'inv-1');
  assert.deepEqual(line!.after, { email: 'ada@example.com', name: 'Ada', status: 'invited' });
  assert.equal(line!.before, undefined);
  assert.equal(made.resumed, undefined, 'a plain creation is not a resumption');
});

test('the lines of one gesture are read together: core lines and the plugin\'s own', () => {
  caller = admin.id;
  const ada = dbApi.getUserByEmail('ada@example.com')!;
  provider.audit('invite.create', `user:${ada.id}`, { operationId: 'inv-1', after: { groups: ['g-dev'], expiresAt: 1_800_000_000_000 } });
  // The person accepting has no session yet: no initiator, the operation ties it to the invitation.
  caller = null;
  provider.update(ada.id, { name: 'Ada L.', password: 'chosen-password', status: 'active' }, { operationId: 'inv-1' });
  provider.audit('groups.set', `user:${ada.id}`, { operationId: 'inv-1', before: { groups: [] }, after: { groups: ['g-dev'] } });
  provider.openSession(ada.id, fakeReq, fakeRes(), { operationId: 'inv-1' });
  provider.audit('invite.accept', `user:${ada.id}`, { operationId: 'inv-1' });

  const lines = provider.auditLog({ operationId: 'inv-1' });
  assert.deepEqual(lines.map((l) => l.action).sort(), [
    'groups.set', 'invite.accept', 'invite.create', 'session.open', 'user.create', 'user.enable', 'user.rename', 'user.set_password',
  ]);
  const by = (action: string) => lines.find((l) => l.action === action)!;
  assert.deepEqual([by('user.rename').before, by('user.rename').after], [{ name: 'Ada' }, { name: 'Ada L.' }]);
  assert.deepEqual([by('user.enable').before, by('user.enable').after], [{ status: 'invited' }, { status: 'active' }]);
  assert.deepEqual([by('groups.set').before, by('groups.set').after], [{ groups: [] }, { groups: ['g-dev'] }]);
  assert.equal(by('user.set_password').before, undefined, 'a password change keeps no value');
  assert.equal(by('user.set_password').after, undefined);
  assert.deepEqual(by('session.open').after, { emailConfirmationRequired: true }, 'the session is limited until the code is in');
  assert.equal(by('invite.create').userId, admin.id);
  assert.equal(by('invite.accept').userId, null);

  assert.ok(provider.auditLog({ target: `user:${ada.id}` }).length >= lines.length);
  assert.equal(provider.auditLog({ operationId: 'inv-1', limit: 2 }).length, 2);
  assert.equal(provider.auditLog({ operationId: 'nothing-here' }).length, 0);
  assert.ok(provider.auditLog(5).length <= 5, 'a number is still the limit');
});

test('no secret reaches the log, and a detail that would carry one is refused whole', () => {
  const ada = dbApi.getUserByEmail('ada@example.com')!;
  const before = dbApi.listAuditLog(1000).length;
  for (const detail of [
    { after: { password: 'leak-1' } },
    { after: { inviteToken: 'leak-2' } },
    { before: { emailCode: '123456' } },
    { operationId: 'bad id' },
    { after: { nested: { a: 1 } } },
    { surprise: true },
  ]) {
    assert.throws(() => provider.audit('invite.create', `user:${ada.id}`, detail as never), invalid, JSON.stringify(Object.keys(detail)));
  }
  assert.equal(dbApi.listAuditLog(1000).length, before, 'a refused call writes nothing');
  const all = JSON.stringify(dbApi.listAuditLog(1000));
  for (const secret of ['first-password', 'chosen-password', 'leak-1', 'leak-2', '123456']) {
    assert.equal(all.includes(secret), false, `${secret} never reaches the log`);
  }
});

test('an operation id or a query that breaks the rules is refused before anything is written', () => {
  const count = dbApi.countUsersInUse();
  assert.throws(() => provider.provision({ email: 'nope@example.com', name: 'N', password: 'long-enough' }, { operationId: '' }), invalid);
  assert.throws(() => provider.provision({ email: 'nope@example.com', name: 'N', password: 'long-enough' }, { operationId: 'x'.repeat(65) }), invalid);
  assert.throws(() => provider.provision({ email: 'nope@example.com', name: 'N', password: 'long-enough' }, 'inv-1' as never), invalid);
  assert.equal(dbApi.countUsersInUse(), count);
  for (const query of [{ limit: 0 }, { limit: 1001 }, { operationId: 'has space' }, { target: '' }, { other: 1 }]) {
    assert.throws(() => provider.auditLog(query as never), invalid, JSON.stringify(query));
  }
});

test('a creation cut short is finished by its retry under the same operation, and only that one', async () => {
  caller = null;
  const first = provider.provision({ email: 'bob@example.com', name: 'Bob', password: 'bob-first-pass' }, { operationId: 'accept-7' });
  // The plugin's own write failed here: no group, the invitation not spent. The person tries again.
  const again = provider.provision({ email: 'bob@example.com', name: 'Bob B.', password: 'bob-second-pass' }, { operationId: 'accept-7' });
  assert.equal(again.id, first.id);
  assert.equal(again.resumed, true);
  const row = dbApi.getUserById(first.id)!;
  assert.equal(row.name, 'Bob B.');
  assert.ok(await verifyPassword('bob-second-pass', row.password_hash), 'the password typed on the retry is the one that works');
  const resumed = provider.auditLog({ operationId: 'accept-7' }).find((l) => l.action === 'user.create.resume')!;
  assert.deepEqual([resumed.before, resumed.after], [{ name: 'Bob', status: 'active' }, { name: 'Bob B.', status: 'active' }]);

  // Another operation, or no operation, is still a duplicate.
  assert.throws(() => provider.provision({ email: 'bob@example.com', name: 'Bob', password: 'long-enough' }, { operationId: 'accept-8' }), duplicate);
  assert.throws(() => provider.provision({ email: 'bob@example.com', name: 'Bob', password: 'long-enough' }), duplicate);

  // Once the owner signed in, the account is theirs: the old operation cannot take it back.
  provider.openSession(first.id, fakeReq, fakeRes());
  assert.throws(() => provider.provision({ email: 'bob@example.com', name: 'Bob', password: 'take-it-back' }, { operationId: 'accept-7' }), duplicate);
  assert.ok(await verifyPassword('bob-second-pass', dbApi.getUserById(first.id)!.password_hash));
});

test('a resumption closes what the first attempt opened, and never reaches an account another plugin created', () => {
  caller = null;
  const made = provider.provision({ email: 'cat@example.com', name: 'Cat', password: 'cat-first-pass', status: 'invited' }, { operationId: 'inv-9' });
  dbApi.createSession({ tokenHash: 'leftover-session', userId: made.id, expiresAt: Date.now() + 60_000, userAgent: null, createdAt: Date.now() });
  const again = provider.provision({ email: 'cat@example.com', name: 'Cat', password: 'cat-second-pass', status: 'active' }, { operationId: 'inv-9' });
  assert.equal(again.status, 'active');
  assert.equal(dbApi.getUserById(made.id)!.status, 'active');
  assert.equal(dbApi.getSessionByTokenHash('leftover-session'), undefined, 'the session of the first attempt is closed');

  // An account written under the same operation id by someone else is not this plugin's to finish.
  const stranger = createTestAccount(dbApi, { email: 'dan@example.com', name: 'Dan', passwordHash: 'x' });
  dbApi.insertAuditLog({ action: 'user.create', actor: 'plugin:other', target: `user:${stranger.id}`, operationId: 'inv-10' });
  assert.throws(() => provider.provision({ email: 'dan@example.com', name: 'Dan', password: 'long-enough' }, { operationId: 'inv-10' }), duplicate);

  // A disabled account stays disabled.
  const eve = provider.provision({ email: 'eve@example.com', name: 'Eve', password: 'eve-first-pass' }, { operationId: 'inv-11' });
  provider.update(eve.id, { status: 'disabled' });
  assert.throws(() => provider.provision({ email: 'eve@example.com', name: 'Eve', password: 'long-enough' }, { operationId: 'inv-11' }), duplicate);
  assert.equal(dbApi.getUserById(eve.id)!.status, 'disabled');
});

test('the members keep the arity a plugin written for an older host knows', () => {
  assert.deepEqual(
    [provider.provision.length, provider.update.length, provider.audit.length, provider.auditLog.length, provider.openSession.length, provider.confirmEmail.length],
    [1, 2, 2, 1, 3, 1],
  );
});
