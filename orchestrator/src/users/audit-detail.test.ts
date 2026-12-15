/**
 * The audit log keeps which gesture a line belongs to and what it changed,
 * never a secret (`users/audit-detail.ts`).
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const {
  auditKeyNamesSecret, parseAuditDetail, encodeAuditDetail, decodeAuditDetail, AuditDetailError, AUDIT_DETAIL_BYTES_MAX,
} = await import('./audit-detail.js');
const { dbApi } = await import('../db.js');

test('a field that names a secret is recognised whatever its spelling, an innocent one is not', () => {
  for (const key of ['password', 'newPassword', 'password_hash', 'apiKey', 'api_key', 'inviteToken', 'invite-token', 'TOKEN', 'emailCode', 'otp', 'sessionCookie', 'clientSecret', 'salt']) {
    assert.equal(auditKeyNamesSecret(key), true, key);
  }
  for (const key of ['name', 'status', 'groups', 'groupIds', 'footprint', 'email', 'role', 'expiresAt', 'pinned', 'invitedBy']) {
    assert.equal(auditKeyNamesSecret(key), false, key);
  }
});

test('a detail is refused whole when a field names a secret, and the message never echoes a value', () => {
  const secret = 'hunter2-very-secret';
  assert.throws(() => parseAuditDetail({ after: { name: 'Ada', password: secret } }), (err: unknown) => {
    assert.ok(err instanceof AuditDetailError);
    assert.match((err as Error).message, /names a secret/);
    assert.equal((err as Error).message.includes(secret), false);
    return true;
  });
  assert.throws(() => parseAuditDetail({ before: { inviteToken: 'x' } }), AuditDetailError);
});

test('values are short scalars or short lists of strings; anything else is refused', () => {
  assert.deepEqual(parseAuditDetail({ operationId: 'inv_42', before: { groups: ['a'] }, after: { groups: ['a', 'b'], status: 'active', seats: 3, admin: false, note: null } }), {
    operationId: 'inv_42', before: { groups: ['a'] }, after: { groups: ['a', 'b'], status: 'active', seats: 3, admin: false, note: null },
  });
  assert.throws(() => parseAuditDetail({ after: { blob: { nested: true } } }), AuditDetailError);
  assert.throws(() => parseAuditDetail({ after: { name: 'x'.repeat(201) } }), AuditDetailError);
  assert.throws(() => parseAuditDetail({ after: { groups: Array.from({ length: 101 }, (_, i) => `g${i}`) } }), AuditDetailError);
  assert.throws(() => parseAuditDetail({ after: Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`f${i}`, 1])) }), AuditDetailError);
  assert.throws(() => parseAuditDetail({ after: { 'not a name': 1 } }), AuditDetailError);
  assert.throws(() => parseAuditDetail({ extra: 1 }), AuditDetailError, 'unknown keys are refused');
  assert.throws(() => parseAuditDetail({ operationId: 'has space' }), AuditDetailError);
  assert.throws(() => parseAuditDetail({ operationId: 'x'.repeat(65) }), AuditDetailError);
  assert.deepEqual(parseAuditDetail(undefined), {});
});

test('the stored detail is bounded and reads back; a damaged row reads as nothing', () => {
  assert.equal(encodeAuditDetail(undefined, undefined), null);
  const text = encodeAuditDetail({ status: 'invited' }, { status: 'active' });
  assert.deepEqual(decodeAuditDetail(text), { before: { status: 'invited' }, after: { status: 'active' } });
  const wide = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`f${i}`, Array.from({ length: 100 }, () => 'y'.repeat(10))]));
  assert.ok(JSON.stringify(wide).length > AUDIT_DETAIL_BYTES_MAX);
  assert.throws(() => encodeAuditDetail(undefined, wide), AuditDetailError);
  assert.deepEqual(decodeAuditDetail('{not json'), {});
  assert.deepEqual(decodeAuditDetail(JSON.stringify({ after: { password: 'x' } })), {}, 'a row that would not pass today is not handed out');
});

test('the log keeps the operation and the change, and narrows by operation and target', () => {
  dbApi.insertAuditLog({ action: 'invite.create', target: 'user:u-1', operationId: 'op-a', actor: 'plugin:team' });
  dbApi.insertAuditLog({ action: 'user.enable', target: 'user:u-1', operationId: 'op-a', detail: encodeAuditDetail({ status: 'invited' }, { status: 'active' }) });
  dbApi.insertAuditLog({ action: 'user.rename', target: 'user:u-2', operationId: 'op-b' });
  dbApi.insertAuditLog({ action: 'user.rename', target: 'user:u-1' });
  const a = dbApi.listAuditLog(50, { operationId: 'op-a' });
  assert.deepEqual(a.map((row) => row.action).sort(), ['invite.create', 'user.enable']);
  assert.equal(a.find((row) => row.action === 'user.enable')!.detail, JSON.stringify({ before: { status: 'invited' }, after: { status: 'active' } }));
  assert.equal(dbApi.listAuditLog(50, { target: 'user:u-1' }).length, 3);
  assert.equal(dbApi.listAuditLog(50, { operationId: 'op-a', target: 'user:u-2' }).length, 0);
  const older = dbApi.listAuditLog(50).find((row) => row.action === 'user.rename' && row.target === 'user:u-1')!;
  assert.equal(older.operation_id, null);
  assert.equal(older.detail, null);
});
