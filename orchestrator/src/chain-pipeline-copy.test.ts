/**
 * The frozen pipeline copy a chain root carries (`chain_pipelines`, db.ts):
 * written once when a root code task starts, never rewritten, read by every
 * task of the chain, and absent for chains that started before it existed.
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

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-chain-pipeline-test-'));

const { db, dbApi } = await import('./db.js');
const { definitionFor } = await import('./pipeline-modes.js');

function start(taskId: string): void {
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'tester', 'chain pipeline copy');
  dbApi.assignTaskMission(taskId, missionId);
}

/** A full chain as the daemon links it: code → review → iter:2 → review → merge → doc. */
function chain(pipeline: string | null): Record<'code' | 'review1' | 'iter2' | 'review2' | 'merge' | 'doc', string> {
  const ids = {
    code: randomUUID(), review1: randomUUID(), iter2: randomUUID(),
    review2: randomUUID(), merge: randomUUID(), doc: randomUUID(),
  };
  dbApi.createTask(ids.code, 'root', 'tester', { type: 'code', pipeline });
  dbApi.createTask(ids.review1, 'review 1', 'tester', { type: 'review', deps: [ids.code], parentTaskId: ids.code });
  dbApi.setTaskVerificationMeta(ids.review1, 1, ids.code);
  dbApi.createTask(ids.iter2, 'root [iter:2]', 'tester', { type: 'code', deps: [ids.review1], pipeline, parentTaskId: ids.review1 });
  dbApi.setTaskVerificationMeta(ids.iter2, 2, ids.code);
  dbApi.createTask(ids.review2, 'review 2', 'tester', { type: 'review', deps: [ids.iter2], parentTaskId: ids.iter2 });
  dbApi.setTaskVerificationMeta(ids.review2, 2, ids.code);
  dbApi.createTask(ids.merge, 'merge', 'tester', { type: 'merge', deps: [ids.review2], parentTaskId: ids.review2 });
  dbApi.createTask(ids.doc, 'doc', 'tester', { type: 'doc', deps: [ids.merge], parentTaskId: ids.merge });
  return ids;
}

function resolve(id: string) {
  const task = dbApi.getTask(id);
  assert.ok(task, id);
  return dbApi.chainDefinitionOf(task);
}

test('a root code task freezes its definition when it starts', () => {
  for (const pipeline of ['full', 'code-self', 'code-group', null]) {
    const ids = chain(pipeline);
    assert.equal(dbApi.getChainPipeline(ids.code), undefined, 'nothing before the start');
    start(ids.code);
    const copy = dbApi.getChainPipeline(ids.code);
    assert.ok(copy);
    const expected = definitionFor(pipeline);
    assert.equal(copy.pipeline_id, expected.id);
    assert.equal(copy.version, expected.version);
    assert.deepEqual(JSON.parse(copy.definition), expected);
  }
});

test('the copy is written once and never rewritten', () => {
  const ids = chain('code-self');
  start(ids.code);
  const first = db.prepare('SELECT * FROM chain_pipelines WHERE root_task_id = ?').get(ids.code);
  // The pipeline changes and the root is dispatched again (requeue, restart).
  db.prepare(`UPDATE tasks SET pipeline = 'full', status = 'PENDING' WHERE id = ?`).run(ids.code);
  start(ids.code);
  assert.deepEqual(db.prepare('SELECT * FROM chain_pipelines WHERE root_task_id = ?').get(ids.code), first);
  assert.equal(resolve(ids.code).definition.id, 'code-self');
});

test('only a chain root writes a copy', () => {
  const ids = chain('full');
  start(ids.iter2);
  start(ids.review1);
  start(ids.merge);
  start(ids.doc);
  const chore = randomUUID();
  dbApi.createTask(chore, 'chore', 'tester', { type: 'chore' });
  start(chore);
  const n = db.prepare('SELECT COUNT(*) AS n FROM chain_pipelines WHERE root_task_id IN (?, ?, ?, ?, ?, ?)')
    .get(ids.code, ids.iter2, ids.review1, ids.merge, ids.doc, chore) as { n: number };
  assert.equal(n.n, 0);
});

test('review, iteration, merge and doc read the root frozen copy', () => {
  const ids = chain('code-group');
  start(ids.code);
  // A later change of the root's pipeline does not reach its chain.
  db.prepare(`UPDATE tasks SET pipeline = 'full' WHERE id = ?`).run(ids.code);
  for (const [step, id] of Object.entries(ids)) {
    const resolved = resolve(id);
    assert.equal(resolved.source, 'frozen', step);
    assert.equal(resolved.rootId, ids.code, step);
    assert.deepEqual(resolved.definition, definitionFor('code-group'), step);
  }
});

test('a chain started before copies existed falls back on the root pipeline', () => {
  const ids = chain('code-self');
  // Started by an earlier version: running, but no copy.
  db.prepare(`UPDATE tasks SET status = 'IN_PROGRESS' WHERE id = ?`).run(ids.code);
  for (const [step, id] of Object.entries(ids)) {
    const resolved = resolve(id);
    assert.equal(resolved.source, 'fallback', step);
    assert.equal(resolved.rootId, ids.code, step);
    assert.equal(resolved.definition, definitionFor('code-self'), step);
  }
});

test('re-dispatching a root started before copies existed keeps the fallback', () => {
  const ids = chain('code-self');
  // Started by an earlier version: `started_at` set, no copy.
  db.prepare(`UPDATE tasks SET status = 'IN_PROGRESS', started_at = ? WHERE id = ?`).run(Date.now() - 60_000, ids.code);
  // The pipeline changes, then the root is dispatched again (requeue, restart).
  db.prepare(`UPDATE tasks SET pipeline = 'full', status = 'PENDING' WHERE id = ?`).run(ids.code);
  start(ids.code);
  assert.equal(dbApi.getChainPipeline(ids.code), undefined, 'not its first start: no copy');
  for (const [step, id] of Object.entries(ids)) {
    const resolved = resolve(id);
    assert.equal(resolved.source, 'fallback', step);
    assert.equal(resolved.rootId, ids.code, step);
    assert.equal(resolved.definition, definitionFor('full'), step);
  }
});

test('the copy goes with its root task', () => {
  const ids = chain('full');
  start(ids.code);
  assert.ok(dbApi.getChainPipeline(ids.code));
  db.prepare('DELETE FROM tasks WHERE id IN (?, ?, ?, ?, ?, ?)')
    .run(ids.doc, ids.merge, ids.review2, ids.iter2, ids.review1, ids.code);
  assert.equal(dbApi.getChainPipeline(ids.code), undefined);
});

test('closing a started root follows its frozen copy, not an edited pipeline', () => {
  // Started as full, edited to code-self before closing: the frozen full
  // definition lands through the chained merge, so no sha is asked.
  const loose = chain('full');
  start(loose.code);
  db.prepare(`UPDATE tasks SET pipeline = 'code-self' WHERE id = ?`).run(loose.code);
  dbApi.updateTaskStatus(loose.code, 'DONE', { doneComment: 'done' });
  assert.equal(dbApi.getTask(loose.code)?.status, 'DONE');

  // Started as code-self, edited to full before closing: the frozen
  // code-self definition still needs the coder's own merge sha.
  const strict = chain('code-self');
  start(strict.code);
  db.prepare(`UPDATE tasks SET pipeline = 'full' WHERE id = ?`).run(strict.code);
  dbApi.updateTaskStatus(strict.code, 'DONE', { doneComment: 'done' });
  assert.equal(dbApi.getTask(strict.code)?.status, 'BLOCKED');
});

test('closing a root with no frozen copy keeps reading its own pipeline', () => {
  const selfMerge = chain('code-self');
  dbApi.updateTaskStatus(selfMerge.code, 'DONE', { doneComment: 'done' });
  assert.equal(dbApi.getTask(selfMerge.code)?.status, 'BLOCKED');

  const full = chain('full');
  dbApi.updateTaskStatus(full.code, 'DONE', { doneComment: 'done' });
  assert.equal(dbApi.getTask(full.code)?.status, 'DONE');
});
