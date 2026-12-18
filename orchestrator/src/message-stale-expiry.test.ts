/**
 * Issue #489 — a plain `msg` left for an agent waits in its inbox as the docs
 * say; the 2 h reaper only expires what could otherwise wake a fresh
 * orchestrator for an obsolete backlog (requests, returns, recaps).
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const { db, dbApi } = await import('./db.js');

const TWO_HOURS = 2 * 60 * 60_000;
const missionId = randomUUID();
dbApi.createMission(missionId, 'stale-sender', 'work');

function aged(kind: 'msg' | 'request' | 'notification', ageMs: number): string {
  const row = dbApi.enqueueMessage({
    id: randomUUID(), fromMission: missionId, fromAgent: 'stale-sender', toAgent: 'stale-recipient',
    kind, payload: JSON.stringify({ text: kind }),
  });
  db.prepare('UPDATE agent_messages SET created_at = ? WHERE id = ?').run(Date.now() - ageMs, row.id);
  return row.id;
}

test('a plain msg still waits in the inbox after the stale window', () => {
  const plain = aged('msg', 20 * TWO_HOURS);
  dbApi.expireStalePending(TWO_HOURS);
  assert.equal(dbApi.getMessage(plain)?.status, 'pending');
  const inbox = dbApi.listInbox('stale-recipient', { status: 'pending', limit: 50 });
  assert.ok(inbox.some((m) => m.id === plain), 'agent_recv_messages still lists it');
});

test('a stale request and a stale notification still expire, a fresh one does not', () => {
  const request = aged('request', TWO_HOURS + 60_000);
  const notification = aged('notification', TWO_HOURS + 60_000);
  const fresh = aged('request', 60_000);
  dbApi.expireStalePending(TWO_HOURS);
  assert.equal(dbApi.getMessage(request)?.status, 'expired');
  assert.equal(dbApi.getMessage(notification)?.status, 'expired');
  assert.equal(dbApi.getMessage(fresh)?.status, 'pending');
});
