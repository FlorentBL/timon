/**
 * The notification centre's read: one aggregate gives the per-type counts and
 * the total, with the same payload as the two counters it replaced; a scoped
 * reader reaches its active rows through an index instead of walking all it
 * ever received; and an anonymous caller is refused.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-notify-list-'));
await import('../../../tests/helpers/paid-license.js');

// Daemon modules load only once the temporary home is selected.
const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes } = await import('./routes.js');
const { db, dbApi } = await import('../../db.js');

const TOKEN = 'witness-daemon-token';
const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json());
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.close(); });

const insert = db.prepare(
  `INSERT INTO notifications (id, type, urgent, title, created_at, dismissed_at, owner_user_id) VALUES (?, ?, 0, 't', ?, ?, ?)`,
);
let seq = 0;
function seed(type: string, owner: string | null, dismissed: boolean): void {
  seq += 1;
  insert.run(`list-${seq}`, type, 1_000 + seq, dismissed ? 2_000 + seq : null, owner);
}

async function getList(bearer: string | null = TOKEN): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${base}/api/notifications`, {
    headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

test('an anonymous caller is refused', async () => {
  const r = await getList(null);
  assert.equal(r.status, 401);
  assert.equal(r.json.notifications, undefined);
});

test('an empty centre answers the same zeroed payload', async () => {
  const r = await getList();
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, {
    notifications: [],
    counts: { action_required: 0, alert: 0, report: 0 },
    total_active: 0,
  });
});

test('counts and total match the former two counters, dismissed rows left out', async () => {
  for (let i = 0; i < 4; i++) seed('alert', 'u-alice', false);
  for (let i = 0; i < 2; i++) seed('report', 'u-bob', false);
  for (let i = 0; i < 30; i++) seed('action_required', 'u-alice', true);
  // A type the routes never write still counts in both, as it always did.
  seed('legacy', null, false);

  const r = await getList();
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json), ['notifications', 'counts', 'total_active']);
  assert.deepEqual(r.json.counts, { action_required: 0, alert: 4, report: 2, legacy: 1 });
  assert.equal(r.json.total_active, 7);
  assert.equal((r.json.notifications as unknown[]).length, 7);

  for (const viewer of [null, { id: 'u-alice', isSuperadmin: false }, { id: 'u-bob', isSuperadmin: false }]) {
    assert.deepEqual(
      dbApi.countActiveNotificationsSummary(viewer),
      { counts: dbApi.countActiveByType(viewer), total: dbApi.countActiveNotifications(viewer) },
    );
  }
  assert.deepEqual(dbApi.countActiveNotificationsSummary({ id: 'u-alice', isSuperadmin: false }), {
    counts: { action_required: 0, alert: 4, report: 0 },
    total: 4,
  });
});

test('a scoped reader reaches its active rows through the owner/active index', () => {
  for (const [sql, params] of [
    [`SELECT type, COUNT(*) as n FROM notifications WHERE dismissed_at IS NULL AND notifications.owner_user_id = ? GROUP BY type`, ['u-alice']],
    [`SELECT * FROM notifications WHERE dismissed_at IS NULL AND notifications.owner_user_id = ? ORDER BY urgent DESC, created_at DESC LIMIT ?`, ['u-alice', 50]],
  ] as const) {
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[])
      .map((row) => row.detail).join(' | ');
    assert.match(plan, /idx_notifications_owner_active \(owner_user_id=\? AND dismissed_at=\?\)/, plan);
  }
});
