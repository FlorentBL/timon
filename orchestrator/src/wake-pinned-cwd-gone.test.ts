/**
 * A reply pinned to a mission whose task worktree was disposed (task closed)
 * can never be delivered: the wake settles it after ONE attempt instead of
 * retrying every sweep forever, each retry writing a `spawn_failed` event.
 * A folder that is merely missing (not a reclaimed task worktree) is transient:
 * the reply stays pending, retried with a backoff.
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import '../tests/helpers/no-load-gate.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
process.env.TIMON_WAKE_SWEEP_MS = '100';
await import('../tests/helpers/claude-provider.js');

const { upsertAgent } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { startWake } = await import('./wake.js');

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
    await sleep(20);
  }
}

const spawnFailures = (missionId: string): number =>
  dbApi.listEvents(missionId).filter((e) => e.type === 'spawn_failed').length;

/** A finished mission with a session, a worktree that is not on disk, and a task in `status`. */
function deadMission(agent: string, taskStatus: 'DONE' | 'IN_PROGRESS'): string {
  const missionId = randomUUID();
  dbApi.createMission(missionId, agent, 'work');
  dbApi.setMissionSession(missionId, 'session-gone');
  dbApi.setMissionCwdOverride(missionId, join(process.env.TIMON_HOME!, 'worktrees', `gone-${missionId}`));
  const taskId = randomUUID();
  dbApi.createTask(taskId, 'work', agent, { type: 'chore' });
  dbApi.assignTaskMission(taskId, missionId);
  dbApi.setMissionLineage(missionId, { parentMissionId: null, parentAgent: null, taskId });
  dbApi.setTaskStatusOnly(taskId, taskStatus);
  dbApi.finishMission(missionId, 'completed', 0, null);
  return missionId;
}

function pin(agent: string, missionId: string): string {
  const from = randomUUID();
  dbApi.createMission(from, 'pinned.sender', 'ask');
  return dbApi.enqueueMessage({
    id: randomUUID(), fromMission: from, fromAgent: 'pinned.sender', toAgent: agent,
    toMission: missionId, kind: 'request', payload: JSON.stringify({ text: 'ping' }),
  }).id;
}

for (const name of ['pinned.owner', 'pinned.sender']) {
  upsertAgent({ name, system_prompt: 'Test agent.',
    config: { cwd: process.env.TIMON_HOME, backend: 'claude', skills: [], mcp_servers: [], memory_scope: 'NONE' } });
}

test('a pinned reply to a mission with a disposed worktree and a closed task is settled after one attempt', { timeout: 30000 }, async () => {
  const missionId = deadMission('pinned.owner', 'DONE');
  const id = pin('pinned.owner', missionId);
  const stop = startWake();
  try {
    await until(() => dbApi.getMessage(id)?.status === 'expired', 'the reply to be settled');
    assert.equal(spawnFailures(missionId), 1, 'exactly one refused launch was recorded');
    await sleep(1000); // ~10 sweeps
    assert.equal(spawnFailures(missionId), 1, 'no further spawn_failed after settling');
    assert.equal(dbApi.listMissions(50, ['pinned.owner']).length, 1, 'no wake mission was forked for it');
  } finally {
    stop();
  }
});

test('a pinned reply whose folder is missing but whose task is still open stays pending, with a backoff', { timeout: 30000 }, async () => {
  const missionId = deadMission('pinned.owner', 'IN_PROGRESS');
  const id = pin('pinned.owner', missionId);
  const stop = startWake();
  try {
    await until(() => spawnFailures(missionId) >= 1, 'the first refused launch');
    await sleep(1500); // ~15 sweeps: the backoff (30 s) holds every one of them back
    assert.equal(spawnFailures(missionId), 1, 'one attempt, then the backoff');
    assert.equal(dbApi.getMessage(id)?.status, 'pending', 'the reply is kept for a later retry');
  } finally {
    stop();
  }
});
