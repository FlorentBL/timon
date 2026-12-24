/**
 * The evaluator reads a chain's definition from its root's frozen copy.
 *
 * `tasks.pipeline` is set at creation and no route edits it, so for every
 * chain the daemon builds the copy equals what the root names. The one
 * observable difference is accepted on purpose: a root whose `pipeline` is
 * changed after it started (here by hand in SQL) keeps the definition its
 * chain started with. A chain with no copy (started before copies existed)
 * keeps the rule each entry point always had: a chain review read no
 * pipeline, so it merges on `pass` whatever its root names.
 *
 * The database is opened in a temporary TIMON_HOME: the imports are therefore
 * dynamic, AFTER the environment is set.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-evaluator-chain-test-'));

const { db, dbApi } = await import('./db.js');
const { runVerificationChain } = await import('./verification-loop.js');

function start(taskId: string): void {
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'tester', 'evaluator chain');
  dbApi.assignTaskMission(taskId, missionId);
}

/** A root code task and a passed review on its verification chain. */
function rootWithPassedReview(pipeline: string, started: boolean): { root: string; review: string } {
  const root = randomUUID();
  const review = randomUUID();
  dbApi.createTask(root, 'root', 'tester', { type: 'code', pipeline });
  if (started) start(root);
  dbApi.createTask(review, 'review', 'tester', { type: 'review', deps: [root], parentTaskId: root });
  dbApi.setTaskVerificationMeta(review, 1, root);
  dbApi.updateTaskStatus(review, 'DONE', { doneComment: 'verdict: pass' });
  return { root, review };
}

function mergesAfter(reviewId: string): number {
  return dbApi.listTasks().filter((t) => t.type === 'merge' && (JSON.parse(t.deps) as string[]).includes(reviewId)).length;
}

function editPipeline(taskId: string, pipeline: string): void {
  db.prepare('UPDATE tasks SET pipeline = ? WHERE id = ?').run(pipeline, taskId);
}

test('a started full root edited to code-self keeps its frozen full: the merge is created', async () => {
  const { root, review } = rootWithPassedReview('full', true);
  editPipeline(root, 'code-self');
  await runVerificationChain(dbApi.getTask(review)!);
  assert.equal(mergesAfter(review), 1);
});

test('a started code-self root edited to full keeps its frozen code-self: no merge', async () => {
  const { root, review } = rootWithPassedReview('code-self', true);
  editPipeline(root, 'full');
  assert.equal(dbApi.chainDefinitionOf(dbApi.getTask(review)!).source, 'frozen');
  await runVerificationChain(dbApi.getTask(review)!);
  assert.equal(mergesAfter(review), 0);
});

test('a root with no copy keeps the historical rule: a chain review merges whatever the root names', async () => {
  const { root, review } = rootWithPassedReview('full', false);
  editPipeline(root, 'code-self');
  assert.equal(dbApi.chainDefinitionOf(dbApi.getTask(review)!).source, 'fallback');
  await runVerificationChain(dbApi.getTask(review)!);
  assert.equal(mergesAfter(review), 1);
});
