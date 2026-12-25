/**
 * Where the evaluator stops: the edges of a code chain that keep their rules.
 *
 *  - The doc of a follow-up created by hand (a review, a merge hanging under a
 *    chain the daemon did not build) is still decided by the row's own
 *    `pipeline`, never by the root's definition.
 *  - The wake digest classifies a passing review with the chain's definition,
 *    as the verification loop does; a return outside a daemon chain keeps
 *    its payload's `pipeline`.
 *  - The catch-up rules only repair chains that follow a built-in definition.
 *
 * Throwaway TIMON_HOME (`test-home.js`).
 *
 * `npm test -- src/pipeline-evaluator-followups.test.ts`
 */
import './test-home.js';
import '../tests/helpers/isolated-git.js';
import '../tests/helpers/paid-license.js';
import '../tests/helpers/no-load-gate.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
await import('../tests/helpers/claude-provider.js');
const { db, dbApi } = await import('./db.js');
const { writeRoles } = await import('./projects.js');
const { runTaskChain } = await import('./task-chain.js');
const { reconcileMissingMerges, reconcileMissingReviews, reconcileMissingChangesRequested } = await import('./verification-loop.js');
const { isUrgentReturn } = await import('./wake-digest.js');
const { reviewChainDefinition } = await import('./wake.js');
const { definitionFor } = await import('./pipeline-modes.js');
const { childrenOf, fixtureRepo, mkAgent } = await import('../tests/helpers/kanban-chain.js');

const PROJECT = 'edges';
const PROJECT_DIR = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-kanban-edges-')));
writeRoles(PROJECT, {
  review: { agent: 'edges.reviewer', backend: 'claude', model: 'sonnet' },
  merge: { agent: 'edges.merger', backend: 'claude', model: 'sonnet' },
});
mkAgent('edges.coder', PROJECT_DIR, 'coder', PROJECT);
mkAgent('edges.reviewer', PROJECT_DIR, 'reviewer', PROJECT);
mkAgent('edges.merger', PROJECT_DIR, 'merger', PROJECT);
mkAgent('edges.librarian', PROJECT_DIR, 'librarian', PROJECT);

function mkTask(type: 'code' | 'review' | 'merge', opts: { pipeline?: string | null; deps?: string[] } = {}): string {
  const id = randomUUID();
  dbApi.createTask(id, `${type} — edge fixture`, 'edges.coder', {
    type, project: PROJECT, pipeline: opts.pipeline ?? null, deps: opts.deps ?? [], baseBranch: 'main',
  });
  return id;
}

/** Starts a root, which freezes its pipeline copy, and closes it. With
 *  `withChanges`, on a branch ahead of its base, so the code step has a diff
 *  to review. */
function startedRoot(pipeline: string, withChanges = false): string {
  const root = mkTask('code', { pipeline });
  if (withChanges) dbApi.setTaskWorktree(root, fixtureRepo().repo, 'feat', 'main');
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'edges.coder', 'edge fixture');
  dbApi.assignTaskMission(root, missionId);
  dbApi.updateTaskStatus(root, 'DONE', { doneComment: 'code done' });
  return root;
}

/** A review the daemon would have created on `root`, closed with `comment`. */
function chainReview(root: string, comment: string): string {
  const review = randomUUID();
  dbApi.createTask(review, 'review iter:1', 'edges.reviewer', { type: 'review', deps: [root], project: PROJECT, parentTaskId: root });
  dbApi.setTaskVerificationMeta(review, 1, root);
  dbApi.updateTaskStatus(review, 'DONE', { doneComment: comment });
  return review;
}

/** Replaces a started root's frozen copy with `full` under another id,
 *  built-in or not: the same steps and transitions as the built-in. */
function freezeAsCustom(root: string, builtin: boolean): void {
  const definition = { ...definitionFor('full'), id: builtin ? 'full' : 'team-full', builtin };
  db.prepare('UPDATE chain_pipelines SET pipeline_id = ?, definition = ? WHERE root_task_id = ?')
    .run(definition.id, JSON.stringify(definition), root);
  assert.equal(dbApi.chainDefinitionOf(dbApi.getTask(root)!).definition.builtin, builtin);
}

test('a review created by hand with pipeline code-self under a full root keeps its own rule: no doc', async () => {
  const root = mkTask('code', { pipeline: 'full' });
  const review = mkTask('review', { pipeline: 'code-self', deps: [root] });
  dbApi.updateTaskStatus(review, 'DONE', { doneComment: 'verdict: pass' });
  await runTaskChain(review);
  assert.equal(childrenOf(review, 'doc').length, 0);
});

test('a review created by hand with no pipeline under a code-self root gets no doc: reviews are never documented', async () => {
  const root = mkTask('code', { pipeline: 'code-self' });
  const review = mkTask('review', { deps: [root] });
  dbApi.updateTaskStatus(review, 'DONE', { doneComment: 'verdict: pass' });
  await runTaskChain(review);
  assert.equal(childrenOf(review, 'doc').length, 0);
});

test('wake: a passing review of a frozen code-self chain is urgent, as no merge follows it', () => {
  const root = startedRoot('code-self');
  db.prepare('UPDATE tasks SET pipeline = ? WHERE id = ?').run('full', root);
  const review = chainReview(root, 'verdict: pass');
  const ret = { kind: 'task_closed' as const, task_id: review, task_status: 'DONE', task_type: 'review', pipeline: null, done_comment: 'verdict: pass' };
  const definition = reviewChainDefinition(ret);
  assert.equal(definition?.id, 'code-self');
  assert.equal(isUrgentReturn(ret, false, definition), true);
  // Without the chain's definition the payload's null pipeline reads as full.
  assert.equal(isUrgentReturn(ret, false), false);
});

test('wake: a review outside a daemon chain keeps its payload pipeline', () => {
  const root = startedRoot('code-self');
  const review = mkTask('review', { deps: [root] });
  dbApi.updateTaskStatus(review, 'DONE', { doneComment: 'verdict: pass' });
  const ret = { kind: 'task_closed' as const, task_id: review, task_status: 'DONE', task_type: 'review', pipeline: null, done_comment: 'verdict: pass' };
  assert.equal(reviewChainDefinition(ret), undefined);
  assert.equal(reviewChainDefinition({ ...ret, task_type: 'code' }), undefined);
});

test('catch-up: a passed review of a chain on a non built-in definition gets no merge', async () => {
  const root = startedRoot('full');
  freezeAsCustom(root, false);
  const review = chainReview(root, 'verdict: pass');
  await reconcileMissingMerges();
  assert.equal(childrenOf(review, 'merge').length, 0);
});

test('catch-up: the same passed review on a built-in definition gets its merge', async () => {
  const root = startedRoot('full');
  freezeAsCustom(root, true);
  const review = chainReview(root, 'verdict: pass');
  await reconcileMissingMerges();
  assert.equal(childrenOf(review, 'merge').length, 1);
});

test('catch-up: changes requested on a non built-in definition get no repair iteration', async () => {
  const root = startedRoot('full');
  freezeAsCustom(root, false);
  const review = chainReview(root, 'verdict: changes_requested\n{"suggested_fixes":"fix it"}');
  await reconcileMissingChangesRequested();
  assert.equal(childrenOf(review, 'code').length, 0);
});

test('catch-up: the same changes requested on a built-in definition get their repair iteration', async () => {
  const root = startedRoot('full');
  freezeAsCustom(root, true);
  const review = chainReview(root, 'verdict: changes_requested\n{"suggested_fixes":"fix it"}');
  await reconcileMissingChangesRequested();
  assert.equal(childrenOf(review, 'code').length, 1);
});

test('catch-up: a code step of a chain on a non built-in definition gets no review', async () => {
  const root = startedRoot('full', true);
  freezeAsCustom(root, false);
  await reconcileMissingReviews();
  assert.equal(childrenOf(root, 'review').length, 0);
});

test('catch-up: the same code step on a built-in definition gets its review', async () => {
  const root = startedRoot('full', true);
  freezeAsCustom(root, true);
  await reconcileMissingReviews();
  assert.equal(childrenOf(root, 'review').length, 1);
});

/** A root closed without ever starting through the dispatcher: like a chain
 *  started before copies existed, it carries no frozen copy. */
function historicalRoot(pipeline: string): string {
  const root = mkTask('code', { pipeline });
  dbApi.updateTaskStatus(root, 'DONE', { doneComment: 'code done' });
  assert.equal(dbApi.chainDefinitionOf(dbApi.getTask(root)!).source, 'fallback');
  return root;
}

function editPipeline(taskId: string, pipeline: string): void {
  db.prepare('UPDATE tasks SET pipeline = ? WHERE id = ?').run(pipeline, taskId);
}

const CHANGES = 'verdict: changes_requested\n{"suggested_fixes":"fix it"}';

test('historical chain: a full root edited to code-self still merges after a passing review', async () => {
  const root = historicalRoot('full');
  editPipeline(root, 'code-self');
  const review = chainReview(root, 'verdict: pass');
  await runTaskChain(review);
  assert.equal(childrenOf(review, 'merge').length, 1);
});

test('historical chain: a full root edited to code-self still loops on changes requested', async () => {
  const root = historicalRoot('full');
  editPipeline(root, 'code-self');
  const review = chainReview(root, CHANGES);
  await runTaskChain(review);
  const iterations = childrenOf(review, 'code');
  assert.equal(iterations.length, 1);
  // The iteration carries the root's pipeline, as it always did.
  assert.equal(iterations[0]!.pipeline, 'code-self');
});

test('historical chain: the catch-up merges a passing review of a root edited to code-self', async () => {
  const root = historicalRoot('full');
  editPipeline(root, 'code-self');
  const review = chainReview(root, 'verdict: pass');
  await reconcileMissingMerges();
  assert.equal(childrenOf(review, 'merge').length, 1);
});

test('historical chain: the catch-up repairs changes requested on a root edited to code-self', async () => {
  const root = historicalRoot('full');
  editPipeline(root, 'code-self');
  const review = chainReview(root, CHANGES);
  await reconcileMissingChangesRequested();
  assert.equal(childrenOf(review, 'code').length, 1);
});

test('historical chain: wake classifies a passing review with its payload pipeline', () => {
  const root = historicalRoot('code-self');
  const review = chainReview(root, 'verdict: pass');
  const ret = { kind: 'task_closed' as const, task_id: review, task_status: 'DONE', task_type: 'review', pipeline: null, done_comment: 'verdict: pass' };
  assert.equal(reviewChainDefinition(ret), undefined);
});

test('frozen full chain edited to code-self: the repair iteration follows full, closes without a sha and gets its review', async () => {
  const root = startedRoot('full', true);
  editPipeline(root, 'code-self');
  const review = chainReview(root, CHANGES);
  await runTaskChain(review);
  const [iteration] = childrenOf(review, 'code');
  assert.ok(iteration);
  assert.equal(iteration.pipeline, 'full');
  dbApi.updateTaskStatus(iteration.id, 'DONE', { doneComment: 'fixed' });
  const closed = dbApi.getTask(iteration.id)!;
  assert.equal(closed.status, 'DONE');
  await runTaskChain(closed.id);
  assert.equal(childrenOf(iteration.id, 'review').length, 1);
});
