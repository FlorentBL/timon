/**
 * WK-07: the DONE return of a task whose batch (`group_id`) still has active
 * tasks is held, not delivered, pinned before the "custom Kanban pipelines"
 * refactor rewires the pilot's returns.
 *
 * `splitByUrgency` (wake.ts) holds it even when the return alone would be
 * urgent (a terminal `chore`): the batch recap will tell the pilot once the
 * whole group is finished. Held messages stay pending and ride along with the
 * next urgent return. Measured against the same return outside a batch, which
 * is delivered into the pilot's mission at once.
 *
 * Real wake loop, fake host, throwaway TIMON_HOME.
 *
 * `npm test -- src/wake-batch-hold.test.ts`
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import '../tests/helpers/no-load-gate.js';
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const { getHost } = await import('./host/index.js');
await import('../tests/helpers/claude-provider.js');

const { spawnAgent, upsertAgent } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { startWake } = await import('./wake.js');

const PILOT = 'hold.pilot';
const WORKER = 'hold.worker';
for (const name of [PILOT, WORKER]) {
  upsertAgent({
    name,
    system_prompt: 'Test agent.',
    config: { cwd: process.env.TIMON_HOME, backend: 'claude', skills: [], mcp_servers: [], memory_scope: 'NONE' },
  });
}

const host = getHost();
const originalSpawn = host.spawn;
const children = new Map<string, ChildProcessWithoutNullStreams>();
host.spawn = ((_cmd, _args, options) => {
  const child = new EventEmitter() as ChildProcessWithoutNullStreams;
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  (child as { pid: number }).pid = 4242;
  child.kill = () => { child.emit('exit', 0); child.emit('close', 0); return true; };
  children.set(String(options?.env?.TIMON_MISSION_ID), child);
  return child;
}) as typeof host.spawn;
after(() => {
  for (const child of children.values()) child.kill();
  host.spawn = originalSpawn;
});

const emit = (missionId: string, event: unknown): void => {
  children.get(missionId)!.stdout.emit('data', Buffer.from(JSON.stringify(event) + '\n'));
};
const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 8_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) return false;
    await settle(20);
  }
  return true;
}

/** An idle, resumable pilot mission: what a series' returns are delivered into. */
async function idlePilot(): Promise<string> {
  const pilot = await spawnAgent(PILOT, 'Plan the batch.');
  emit(pilot, { type: 'system', subtype: 'init', session_id: `pilot-${pilot}` });
  emit(pilot, { type: 'result', subtype: 'success', is_error: false, result: 'Tasks queued.' });
  return pilot;
}

/** A `chore` the pilot launched, run by a worker mission, then closed DONE. */
function closeChore(pilot: string, title: string, groupId: string | null): string {
  const taskId = randomUUID();
  dbApi.createTask(taskId, title, WORKER, { type: 'chore', creatorMissionId: pilot, groupId });
  const missionId = randomUUID();
  dbApi.createMission(missionId, WORKER, title, { channel: 'dispatcher' });
  dbApi.assignTaskMission(taskId, missionId);
  dbApi.setMissionLineage(missionId, { parentMissionId: pilot, parentAgent: PILOT, taskId });
  dbApi.updateTaskStatus(taskId, 'DONE', { doneComment: `${title} finished` });
  return taskId;
}

const deliveredInto = (missionId: string, needle: string): boolean => dbApi.listEvents(missionId)
  .filter((e) => e.type === 'user')
  .some((e) => e.payload.includes(needle));

const pendingFor = (needle: string): boolean => dbApi
  .listInbox(PILOT, { status: 'pending', limit: 50 })
  .some((m) => m.payload.includes(needle));

test('WK-07: a DONE return of a batch with active tasks is held; the same return outside a batch is delivered', { timeout: 30_000 }, async () => {
  const pilot = await idlePilot();
  const stop = startWake();
  try {
    const groupId = randomUUID();
    // A sibling still PENDING keeps the batch active.
    dbApi.createTask(randomUUID(), 'batch sibling', WORKER, { type: 'chore', creatorMissionId: pilot, groupId });
    closeChore(pilot, 'held batch slice', groupId);
    assert.ok(await until(() => pendingFor('held batch slice'), 3_000), 'the return is queued for the pilot');
    // Well past the 1 s debounce: a flush ran and decided to hold.
    await settle(2_500);
    assert.ok(pendingFor('held batch slice'), 'still pending: held while the batch is active');
    assert.equal(deliveredInto(pilot, 'held batch slice'), false, 'not delivered on its own');

    // The same kind of return outside any batch is urgent: delivered, and the
    // held one rides along with it.
    closeChore(pilot, 'lone chore', null);
    assert.ok(await until(() => deliveredInto(pilot, 'lone chore')), 'an urgent return is delivered');
    assert.ok(deliveredInto(pilot, 'held batch slice'), 'the held return goes out with the next digest');
  } finally {
    stop();
  }
});
