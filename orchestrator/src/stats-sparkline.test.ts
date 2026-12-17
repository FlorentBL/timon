/**
 * The dashboard's 24 h chart: 24 points of one hour each, the last one ending
 * now. Its labels count back from "now" (`dashboard-client.tsx`), so an event
 * of the current hour belongs to the last point; it used to fall in no point
 * at all. Isolated TIMON_HOME, clock frozen.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-stats-sparkline-'));
const { db, dbApi } = await import('./db.js');

const HOUR = 3_600_000;
// Half past an hour, so no event below sits on a clock-hour edge.
const NOW = Date.UTC(2026, 11, 17, 14, 30, 0);

test('the last point of the 24 h chart holds the current hour, for everyone and for one account', () => {
  mock.timers.enable({ apis: ['Date'], now: NOW });
  try {
    db.prepare(`INSERT INTO missions (id, agent_name, mission, started_at, status, owner_user_id) VALUES (?, 'sable', 'x', ?, 'running', ?)`)
      .run('stats-sable', NOW - 30 * HOUR, 'user-sable');
    const event = db.prepare(`INSERT INTO events (mission_id, type, timestamp, payload) VALUES ('stats-sable', 'text', ?, '{}')`);
    event.run(NOW - 1_000); // this hour
    event.run(NOW - 1.5 * HOUR); // two points before
    event.run(NOW - 23.5 * HOUR); // the first point
    event.run(NOW - 25 * HOUR); // older than the chart

    for (const viewer of [undefined, { id: 'user-sable', isSuperadmin: false, permissions: [] }]) {
      const { sparkline } = dbApi.getStats(viewer);
      assert.equal(sparkline.length, 24);
      assert.deepEqual(sparkline.map((p) => p.hour), Array.from({ length: 24 }, (_, i) => i));
      const counts = sparkline.map((p) => p.count);
      assert.equal(counts[23], 1, 'an event of the current hour is on the last point');
      assert.equal(counts[22], 1);
      assert.equal(counts[0], 1);
      assert.equal(counts.reduce((a, b) => a + b, 0), 3, 'nothing older than 24 h');
    }
  } finally {
    mock.timers.reset();
  }
});
