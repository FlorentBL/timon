import { createTestAccount } from '../../../tests/helpers/accounts.js';
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

await import('../../../tests/helpers/paid-license.js');
const { db, dbApi } = await import('../../db.js');
const { bus } = await import('../../bus.js');
const { startNotificationResolver } = await import('../../notifications.js');
const { COMMAND_REQUEST_TTL_MS, createCommandRequest, expireStaleCommandRequests } = await import('./command-requests.js');

const stopResolver = startNotificationResolver();
test.after(() => stopResolver());

const owner = createTestAccount(dbApi, { email: 'owner@example.com', name: 'owner', passwordHash: 'x', isSuperadmin: true });

function card(id: string, missionId: string, ageMs: number): void {
  dbApi.createMission(missionId, 'timon.coder', 'work', undefined, owner.id);
  createCommandRequest({ id, mission: dbApi.getMission(missionId)!, owner: dbApi.getUserById(owner.id)!, command: 'npm run build', model: null });
  db.prepare('UPDATE command_requests SET created_at = ? WHERE id = ?').run(Date.now() - ageMs, id);
}

test('a card left pending past its lifetime closes as dismissed, with its notification; a recent one stays', () => {
  card('11111111-1111-4111-8111-111111111111', 'm-old', COMMAND_REQUEST_TTL_MS + 60_000);
  card('22222222-2222-4222-8222-222222222222', 'm-recent', 60_000);
  db.prepare("UPDATE missions SET status = 'terminated', ended_at = ? WHERE id = 'm-old'").run(Date.now());
  assert.deepEqual(dbApi.countPendingCommandRequests(owner.id).map((r) => r.n), [2]);

  const resolved: Array<{ missionId?: string; payload?: Record<string, unknown> }> = [];
  const listen = (ev: { kind: string; type?: string; missionId?: string; payload?: Record<string, unknown> }) => {
    if (ev.kind === 'event' && ev.type === 'command_request_resolved') resolved.push(ev);
  };
  bus.on('event', listen);
  try {
    assert.equal(expireStaleCommandRequests(), 1);
    assert.equal(expireStaleCommandRequests(), 0, 'a second sweep finds nothing');
  } finally {
    bus.off('event', listen);
  }

  assert.equal(dbApi.getCommandRequest('11111111-1111-4111-8111-111111111111')?.status, 'deny');
  assert.equal(dbApi.getCommandRequest('22222222-2222-4222-8222-222222222222')?.status, 'pending');
  assert.deepEqual(dbApi.countPendingCommandRequests(owner.id).map((r) => r.n), [1], 'the badge no longer counts it');
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0]!.missionId, 'm-old');
  assert.equal(resolved[0]!.payload?.origin, 'expired');
  const anchors = dbApi.listActiveNotifications('action_required').map((n) => n.anchor);
  assert.ok(!anchors.includes('11111111-1111-4111-8111-111111111111'), 'its notification is closed');
  assert.ok(anchors.includes('22222222-2222-4222-8222-222222222222'));
});
