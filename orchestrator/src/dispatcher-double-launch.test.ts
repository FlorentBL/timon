/**
 * One task, one mission (TODO #1263).
 *
 * Night of 29/11/2026: 23 blocked tasks were put back to PENDING; the tick
 * launched six of them, then another agent's `kanban_update {status: PENDING}`
 * reached the same six while their missions were in their first turn, and the
 * next tick launched each one again in the same worktree. Asserted here: the
 * API refuses that requeue, the dispatcher does not launch a task whose own
 * mission is mid-turn even when a writer bypasses the API, and the reservation
 * lets only one pass take a PENDING task.
 *
 * Fake host (a CLI that never ends its turn), throwaway TIMON_HOME.
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import express from 'express';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
// The load back-pressure defers every tick on a busy CI runner (load1 4.9 over
// a 3.6 threshold on 4 cores), and the launch this file waits for never comes.
process.env.TIMON_LOAD_THRESHOLD = '1000';

const { getHost } = await import('./host/index.js');
await import('../tests/helpers/claude-provider.js');
const { spawnAgent, upsertAgent, killAgent } = await import('./agent.js');
const { db, dbApi } = await import('./db.js');
const { startDispatcher } = await import('./dispatcher.js');
const { decodeDaemonMessage } = await import('./daemon-message.js');
const { runTaskChain } = await import('./task-chain.js');
const { VERIFICATION_MAX_ITERATIONS } = await import('./verification-loop.js');
const { liveTaskHolder } = await import('./task-launch-guard.js');
const { registerRoutes } = await import('./plugins-bundled/kanban/routes.js');
const { createDaemonAuthMiddleware } = await import('./plugins-bundled/http/auth.js');

type FakeChild = ChildProcessWithoutNullStreams;

/** A CLI in its first turn: it never writes a `result`. */
function busyChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  (child as { pid: number }).pid = process.pid;
  (child as { exitCode: number | null }).exitCode = null;
  (child as { signalCode: NodeJS.Signals | null }).signalCode = null;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = ((signal?: NodeJS.Signals | number) => {
    const name = (typeof signal === 'string' ? signal : 'SIGTERM') as NodeJS.Signals;
    setImmediate(() => {
      (child as { signalCode: NodeJS.Signals | null }).signalCode = name;
      child.emit('exit', null, name);
      child.emit('close', null, name);
    });
    return true;
  }) as FakeChild['kill'];
  return child;
}

const host = getHost();
const originalSpawn = host.spawn;
const children: FakeChild[] = [];
host.spawn = (() => {
  const child = busyChild();
  children.push(child);
  return child;
}) as typeof host.spawn;
after(() => { host.spawn = originalSpawn; });

const line = (obj: unknown): string => `${JSON.stringify(obj)}\n`;
const RESULT = {
  type: 'result', subtype: 'success', is_error: false, num_turns: 1, duration_ms: 100, total_cost_usd: 0.1,
  usage: { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
};
const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function agent(name: string): void {
  upsertAgent({
    name,
    system_prompt: 'witness — does nothing.',
    config: { backend: 'claude', model: 'opus', cwd: tmpdir(), skills: [], mcp_servers: [], memory_scope: 'NONE' },
  });
}

const missionsFor = (taskId: string): string[] =>
  (db.prepare(`SELECT id FROM missions WHERE json_extract(source_meta, '$.task_id') = ? ORDER BY started_at`)
    .all(taskId) as { id: string }[]).map((r) => r.id);

async function until(check: () => boolean, ms = 3_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await settle(20);
}

const app = express();
app.use(express.json());
app.use(createDaemonAuthMiddleware({ token: 'double-launch-test', required: true }));
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
after(() => server.close());
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const put = (id: string, body: unknown): Promise<Response> => fetch(`${base}/api/tasks/${id}`, {
  method: 'PUT', headers: { Authorization: 'Bearer double-launch-test', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

test('a task unblocked by PUT, then requeued while its mission runs, gets one mission over several ticks', async () => {
  agent('double.witness');
  const taskId = randomUUID();
  dbApi.createTask(taskId, 'night fix', 'double.witness', { type: 'chore' });
  dbApi.updateTaskStatus(taskId, 'BLOCKED', { blockedReason: 'Integration branch already exists' });
  assert.equal((await put(taskId, { status: 'PENDING', blocked_reason: '' })).status, 200);

  const stop = startDispatcher(40);
  try {
    await until(() => dbApi.getTask(taskId)?.status === 'IN_PROGRESS' && !!dbApi.getTask(taskId)?.mission_id);
    const first = dbApi.getTask(taskId)!.mission_id!;
    assert.deepEqual(missionsFor(taskId), [first]);

    // The second unblock of the night, from another agent.
    const res = await put(taskId, { status: 'PENDING', blocked_reason: '' });
    assert.equal(res.status, 409);
    const body = await res.json() as { code?: string };
    assert.equal(body.code, 'task_mission_running');
    assert.equal(dbApi.getTask(taskId)?.status, 'IN_PROGRESS');

    // A writer that does not go through the API: the dispatcher still waits.
    dbApi.updateTaskStatus(taskId, 'PENDING');
    await settle(300);
    assert.deepEqual(missionsFor(taskId), [first], 'no second mission while the first is in its turn');
    assert.equal(dbApi.getTask(taskId)?.status, 'PENDING');
    assert.equal(dbApi.getTask(taskId)?.mission_id, first);
  } finally {
    stop();
  }
  for (const id of missionsFor(taskId)) killAgent(id, { source: 'test' });
  await settle(50);
});

test('dispatch blocks a requeued code or review from a chain that reached its review cap', async () => {
  const name = 'cap.witness';
  agent(name);
  const rootId = randomUUID();
  const codeId = randomUUID();
  const reviewId = randomUUID();
  dbApi.createTask(rootId, 'initial code', name, { type: 'code' });
  dbApi.updateTaskStatus(rootId, 'DONE', { doneComment: 'initial code done' });
  dbApi.createTask(codeId, 'last code round', name, { type: 'code' });
  dbApi.setTaskVerificationMeta(codeId, VERIFICATION_MAX_ITERATIONS, rootId);
  dbApi.updateTaskStatus(codeId, 'DONE', { doneComment: 'rework done' });
  dbApi.createTask(reviewId, 'last review', name, { type: 'review', deps: [codeId] });
  dbApi.setTaskVerificationMeta(reviewId, VERIFICATION_MAX_ITERATIONS, rootId);
  dbApi.updateTaskStatus(reviewId, 'DONE', { doneComment: 'verdict: changes_requested' });
  await runTaskChain(reviewId);
  const cap = decodeDaemonMessage(dbApi.getTask(rootId)?.blocked_reason_code);
  assert.equal(cap?.code, 'verification_cap_reached');

  // Exercise the dispatcher even when a writer bypassed the HTTP route.
  dbApi.updateTaskStatus(codeId, 'PENDING');
  dbApi.updateTaskStatus(reviewId, 'PENDING');

  const stop = startDispatcher(40);
  try {
    await until(() => [codeId, reviewId].every((id) => dbApi.getTask(id)?.status === 'BLOCKED') || missionsFor(codeId).length > 0);
    assert.deepEqual(missionsFor(codeId), [], 'requeuing the last code round must not launch it again');
    assert.deepEqual(missionsFor(reviewId), []);
    for (const id of [rootId, codeId, reviewId]) {
      assert.equal(dbApi.getTask(id)?.status, 'BLOCKED');
      assert.deepEqual(decodeDaemonMessage(dbApi.getTask(id)?.blocked_reason_code), cap);
    }
  } finally {
    stop();
    for (const id of [...missionsFor(codeId), ...missionsFor(reviewId)]) killAgent(id, { source: 'test' });
  }
});

test('the reservation lets only one pass take a PENDING task, and a failed launch gives it back', async () => {
  agent('claim.witness');
  const taskId = randomUUID();
  dbApi.createTask(taskId, 'claimed once', 'claim.witness', { type: 'chore' });
  const claimed = dbApi.claimTaskForDispatch(taskId);
  assert.ok(claimed);
  assert.equal(claimed.status, 'PENDING', 'the row as it was before the reservation');
  assert.equal(dbApi.getTask(taskId)?.status, 'IN_PROGRESS');
  assert.equal(dbApi.claimTaskForDispatch(taskId), null, 'a second pass finds it taken');

  assert.equal(dbApi.releaseTaskClaim(claimed), true);
  assert.equal(dbApi.getTask(taskId)?.status, 'PENDING');

  // A release never undoes a launch that got its mission.
  const again = dbApi.claimTaskForDispatch(taskId)!;
  const missionId = await spawnAgent('claim.witness', 'launched', { channel: 'dispatcher', meta: { task_id: taskId } });
  dbApi.assignTaskMission(taskId, missionId, again);
  assert.equal(dbApi.releaseTaskClaim(again), false);
  assert.equal(dbApi.getTask(taskId)?.status, 'IN_PROGRESS');
  killAgent(missionId, { source: 'test' });
  await settle(50);
});

test('a worktree is held by a mission in its turn, not by an idle one nor one whose task is closed', async () => {
  agent('worktree.witness');
  const worktree = mkdtempSync(join(tmpdir(), 'timon-held-worktree-'));
  const coderTask = randomUUID();
  dbApi.createTask(coderTask, 'code', 'worktree.witness', { type: 'chore' });
  const missionId = await spawnAgent('worktree.witness', 'code it', { channel: 'dispatcher', meta: { task_id: coderTask } }, { cwdOverride: worktree });
  dbApi.assignTaskMission(coderTask, missionId);
  const review = { id: randomUUID(), mission_id: null };

  assert.deepEqual(liveTaskHolder(review, worktree), { missionId, via: 'worktree' });
  assert.equal(liveTaskHolder(review, join(worktree, 'elsewhere')), null);

  dbApi.updateTaskStatus(coderTask, 'DONE', { doneComment: 'done' });
  assert.equal(liveTaskHolder(review, worktree), null, 'a closed task has handed its worktree over');
  dbApi.updateTaskStatus(coderTask, 'IN_PROGRESS');

  children[children.length - 1]!.stdout.write(line(RESULT));
  await until(() => liveTaskHolder(review, worktree) === null, 1_000);
  assert.equal(liveTaskHolder(review, worktree), null, 'an idle mission writes nothing');
  killAgent(missionId, { source: 'test' });
  await settle(50);
});
