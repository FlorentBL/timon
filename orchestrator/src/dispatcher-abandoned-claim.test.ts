/**
 * The daemon stops between the dispatcher's reservation (PENDING →
 * IN_PROGRESS) and the link to the mission: the next boot must not leave the
 * task IN_PROGRESS for ever, nor launch a twin beside a live mission.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-abandoned-claim-test-'));
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

await import('../tests/helpers/claude-provider.js');
const { dbApi, MAX_SYSTEM_REQUEUES } = await import('./db.js');
const { createKanbanPipeline, deleteKanbanPipeline } = await import('./kanban-pipelines.js');
const { putProjectAdjustment } = await import('./kanban-pipeline-adjustments.js');
const { mkAgent } = await import('../tests/helpers/kanban-chain.js');
const { startReconcile } = await import('./reconcile.js');
const { reclaimAbandonedDispatches, reconcileOrphanedTasks } = await import('./dispatcher.js');

function newTask(opts: { mirror?: boolean } = {}): string {
  const id = randomUUID();
  dbApi.createTask(id, 'interrupted launch', 'p.coder', { type: 'generic', ...opts });
  return id;
}

/** The mission `spawnAgent` creates before the dispatcher links the task to it. */
function launchedMission(taskId: string): string {
  const id = randomUUID();
  dbApi.createMission(id, 'p.coder', 'work', { channel: 'dispatcher', meta: { task_id: taskId } });
  return id;
}

/** The daemon stops, then the next one runs its boot rules in their order. */
async function restart(): Promise<void> {
  dbApi.forgetDispatchProcessForTest();
  reclaimAbandonedDispatches();
  await reconcileOrphanedTasks();
}

test('the boot pass puts a reservation left by a stopped daemon back in the queue', async () => {
  const id = newTask();
  assert.ok(dbApi.claimTaskForDispatch(id));
  dbApi.forgetDispatchProcessForTest();
  const stop = startReconcile();
  await sleep(200);
  stop();
  const task = dbApi.getTask(id);
  assert.equal(task?.status, 'PENDING');
  assert.equal(task?.requeue_count, 1);
  assert.equal(task?.mission_id, null);
  assert.equal(task?.dispatch_claim, null);
  assert.ok((task?.scheduled_at ?? 0) > Date.now(), 'the replay waits out the backoff');
});

test('a relaunch is not judged by the mission of its previous run', async () => {
  const id = newTask();
  const previous = launchedMission(id);
  dbApi.assignTaskMission(id, previous);
  dbApi.finishMission(previous, 'completed', 0);
  dbApi.updateTaskStatus(id, 'PENDING');
  await sleep(5);
  assert.ok(dbApi.claimTaskForDispatch(id));
  await restart();
  assert.equal(dbApi.getTask(id)?.status, 'PENDING');
});

test('a mission created and never linked is linked, then judged as any orphan', async () => {
  const dead = newTask();
  const done = newTask();
  assert.ok(dbApi.claimTaskForDispatch(dead));
  assert.ok(dbApi.claimTaskForDispatch(done));
  const failed = launchedMission(dead);
  dbApi.finishMission(failed, 'failed', -1, 'crash');
  const completed = launchedMission(done);
  dbApi.finishMission(completed, 'completed', 0);
  await restart();
  assert.equal(dbApi.getMission(failed)?.task_id, dead);
  assert.equal(dbApi.getTask(dead)?.status, 'PENDING');
  assert.equal(dbApi.getTask(dead)?.requeue_count, 1, 'one death, counted once');
  assert.equal(dbApi.getTask(done)?.status, 'DONE');
  assert.equal(dbApi.getTask(done)?.mission_id, completed);
});

test('a mission still running keeps its task: nothing is launched beside it', async () => {
  const id = newTask();
  assert.ok(dbApi.claimTaskForDispatch(id));
  const running = launchedMission(id);
  await restart();
  const task = dbApi.getTask(id);
  assert.equal(task?.status, 'IN_PROGRESS');
  assert.equal(task?.mission_id, running);
  assert.equal(task?.requeue_count, 0);
});

test('a launch under way in this process is left alone, its previous mission included', async () => {
  const fresh = newTask();
  const relaunched = newTask();
  const previous = launchedMission(relaunched);
  dbApi.assignTaskMission(relaunched, previous);
  dbApi.finishMission(previous, 'failed', -1, 'crash');
  dbApi.updateTaskStatus(relaunched, 'PENDING');
  assert.ok(dbApi.claimTaskForDispatch(fresh));
  assert.ok(dbApi.claimTaskForDispatch(relaunched));
  reclaimAbandonedDispatches();
  await reconcileOrphanedTasks();
  assert.equal(dbApi.getTask(fresh)?.status, 'IN_PROGRESS');
  assert.equal(dbApi.getTask(relaunched)?.status, 'IN_PROGRESS');
});

test('an IN_PROGRESS the dispatcher did not leave is not touched', async () => {
  const byHand = newTask();
  dbApi.updateTaskStatus(byHand, 'IN_PROGRESS');
  // A card an external board or a plugin moves.
  const mirror = newTask({ mirror: true });
  dbApi.updateTaskStatus(mirror, 'IN_PROGRESS');
  // Reserved once, given back, then set by hand: the mark does not outlive the reservation.
  const movedBack = newTask();
  assert.ok(dbApi.claimTaskForDispatch(movedBack));
  dbApi.updateTaskStatus(movedBack, 'BLOCKED', { blockedReason: 'held' });
  dbApi.updateTaskStatus(movedBack, 'IN_PROGRESS');
  await restart();
  for (const id of [byHand, mirror, movedBack]) {
    assert.equal(dbApi.getTask(id)?.status, 'IN_PROGRESS');
    assert.equal(dbApi.getTask(id)?.requeue_count, 0);
  }
});

test('a task whose launch is cut at every start ends up BLOCKED', async () => {
  const id = newTask();
  for (let start = 0; start <= MAX_SYSTEM_REQUEUES; start++) {
    assert.ok(dbApi.claimTaskForDispatch(id), `start ${start + 1}`);
    await restart();
  }
  const task = dbApi.getTask(id);
  assert.equal(task?.status, 'BLOCKED');
  assert.equal(task?.interrupted_reason, 'crash');
  assert.match(task?.blocked_reason ?? '', /before the task's mission was launched/);
  assert.equal(dbApi.claimTaskForDispatch(id), null);
});

const SHOP = 'shop';
const SHOP_DIR = mkdtempSync(join(tmpdir(), 'timon-abandoned-claim-shop-'));
dbApi.upsertProject(SHOP, { cwd: SHOP_DIR });
mkAgent('shop.coder', SHOP_DIR, 'coder', SHOP);
const noCatalogue = { checkModels: () => [] };

function userPipeline(id: string): void {
  createKanbanPipeline({
    id, name: id,
    steps: [{ id: 'write', agentType: 'coder', repository: 'writes_worktree', instructions: 'Write it.', terminal: true }],
  }, null, noCatalogue);
}

/** A chain root reserved, its mission created, then the daemon stops. */
async function cutRootLaunch(type: 'code' | 'chore', pipeline: string, meanwhile?: () => void): Promise<string> {
  const id = randomUUID();
  dbApi.createTask(id, 'part', 'shop.coder', { type, pipeline, project: SHOP });
  assert.ok(dbApi.claimTaskForDispatch(id));
  launchedMission(id);
  meanwhile?.();
  await restart();
  return id;
}

const frozenInstructions = (rootId: string): string | undefined => {
  const copy = dbApi.getChainPipeline(rootId);
  return copy && JSON.parse(copy.definition).steps[0].instructions;
};

test('a chore root linked at boot freezes its chain\'s definition', async () => {
  userPipeline('notes');
  const id = await cutRootLaunch('chore', 'notes');
  assert.equal(frozenInstructions(id), 'Write it.');
});

test('a code root linked at boot freezes the definition its project adjusted', async () => {
  userPipeline('flow');
  putProjectAdjustment(SHOP, 'flow', { steps: { write: { instructions: 'Write it for the shop.' } } }, null, noCatalogue);
  const id = await cutRootLaunch('code', 'flow');
  assert.equal(frozenInstructions(id), 'Write it for the shop.');
});

test('a root whose pipeline no longer resolves is blocked, nothing frozen', async () => {
  userPipeline('gone');
  const id = await cutRootLaunch('code', 'gone', () => deleteKanbanPipeline('gone', null));
  const task = dbApi.getTask(id);
  assert.equal(task?.status, 'BLOCKED');
  assert.equal(task?.started_at, null, 'a retry reads the pipeline again');
  assert.equal(dbApi.getChainPipeline(id), undefined);
});
