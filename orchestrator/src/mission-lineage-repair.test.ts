/**
 * Missions stored as their own parent become roots again, and only those:
 * a real parent link is left untouched.
 */
import './test-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';

const { db, dbApi } = await import('./db.js');
const { repairSelfParentedMissions } = await import('./mission-lineage-repair.js');

function mission(parent: 'self' | string | null): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO missions (id, agent_name, mission, status, started_at, parent_mission_id, parent_agent)
     VALUES (?, 'pulse', 'brief', 'completed', ?, ?, 'pulse')`,
  ).run(id, Date.now(), parent === 'self' ? id : parent);
  return id;
}

test('a self-parented mission loses its parent, a real child keeps its own', () => {
  const looped = mission('self');
  const root = mission(null);
  const child = mission(root);

  assert.equal(repairSelfParentedMissions(db), 1);
  assert.equal(dbApi.getMission(looped)?.parent_mission_id, null);
  assert.equal(dbApi.getMission(looped)?.parent_agent, 'pulse');
  assert.equal(dbApi.getMission(child)?.parent_mission_id, root);
  // Idempotent: a second boot finds nothing to repair.
  assert.equal(repairSelfParentedMissions(db), 0);
});
