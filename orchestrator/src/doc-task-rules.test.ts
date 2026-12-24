/**
 * When the chain creates a `doc` task, pinned as it behaves today, before the
 * "custom Kanban pipelines" refactor decides it from pipeline definitions.
 *
 *   DT-02  no agent holds the librarian role: no doc, nothing else breaks.
 *   DT-05  no doc for a `code-self` or `code-group` task, terminal or not.
 *   DT-10  the `code-group` grouped merge (no pipeline) gets a doc when terminal.
 *   DT-11  a review that went BLOCKED on an unreadable verdict, or that hit the
 *          iteration cap, gets a doc.
 *   DT-12  a `full` code task that got no review (outside git, empty diff)
 *          gets its doc directly.
 *
 * Tests whose name starts with "pins current behaviour" fix something that
 * looks like a bug: they say what happens today, not what should.
 *
 * Order matters in this file: DT-02 runs before any librarian exists.
 *
 * `npm test -- src/doc-task-rules.test.ts`
 */
import './test-home.js';
import '../tests/helpers/isolated-git.js';
import '../tests/helpers/no-load-gate.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHAIN_DONE, dbApi, type TaskRow } from './db.js';
import { writeRoles } from './projects.js';
import { runTaskChain } from './task-chain.js';
import { VERIFICATION_MAX_ITERATIONS } from './verification-loop.js';
import { childrenOf, fixtureRepo, git, mkAgent } from '../tests/helpers/kanban-chain.js';
await import('../tests/helpers/claude-provider.js');

const PROJECT = 'docs';
const PROJECT_DIR = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-kanban-docs-')));
writeRoles(PROJECT, {
  review: { agent: 'docs.reviewer', backend: 'claude', model: 'sonnet' },
  merge: { agent: 'docs.merger', backend: 'claude', model: 'sonnet' },
});
mkAgent('docs.coder', PROJECT_DIR, 'coder', PROJECT);
mkAgent('docs.reviewer', PROJECT_DIR, 'reviewer', PROJECT);
mkAgent('docs.merger', PROJECT_DIR, 'merger', PROJECT);

function mkTask(type: TaskRow['type'], opts: {
  pipeline?: string; deps?: string[]; groupId?: string; worktree?: string | null;
} = {}): string {
  const id = randomUUID();
  dbApi.createTask(id, `${type} — doc fixture`, type === 'merge' ? 'docs.merger' : 'docs.coder', {
    type, project: PROJECT, pipeline: opts.pipeline ?? null, deps: opts.deps ?? [],
    groupId: opts.groupId ?? null, baseBranch: 'main',
  });
  if (opts.worktree) dbApi.setTaskWorktree(id, opts.worktree, 'feat', 'main');
  return id;
}

/** A task that ran had a mission: since upstream 2e90dbbb a task closed with
 *  none (moved to DONE by hand) gets no doc, so the fixtures give each one. */
function ranMission(taskId: string): void {
  if (dbApi.getTask(taskId)?.mission_id) return;
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'docs.coder', 'exec', { channel: 'dispatcher' });
  dbApi.assignTaskMission(taskId, missionId);
}

async function close(id: string, comment: string, sha?: string): Promise<TaskRow> {
  if (sha) dbApi.setTaskMergedSha(id, sha);
  ranMission(id);
  dbApi.updateTaskStatus(id, 'DONE', { doneComment: comment });
  await runTaskChain(id);
  return dbApi.getTask(id)!;
}

const docsOf = (id: string): number => childrenOf(id, 'doc').length;

test('DT-02: without a librarian, a terminal task gets no doc and its chain still completes', async () => {
  const choreId = mkTask('chore');
  const chore = await close(choreId, 'ops done');
  assert.equal(docsOf(choreId), 0);
  assert.equal(chore.chain_ran, CHAIN_DONE, 'a missing librarian is a skip, not a chain failure');
});

test('DT-01: a librarian of the project, once it exists, documents the next terminal task', async () => {
  mkAgent('docs.librarian', PROJECT_DIR, 'librarian', PROJECT);
  const choreId = mkTask('chore');
  await close(choreId, 'ops done');
  assert.equal(docsOf(choreId), 1);
});

test('DT-05: code-self and code-group tasks never get a doc, even when nothing depends on them', async () => {
  const self = mkTask('code', { pipeline: 'code-self', worktree: fixtureRepo().repo });
  await close(self, 'merged myself', 'e'.repeat(40));
  const part = mkTask('code', { pipeline: 'code-group', worktree: fixtureRepo().repo });
  await close(part, 'part committed');
  assert.equal(docsOf(self), 0);
  assert.equal(docsOf(part), 0);
});

test('DT-10: the code-group grouped merge, which carries no pipeline, gets a doc when terminal', async () => {
  const groupId = randomUUID();
  const part = mkTask('code', { pipeline: 'code-group', groupId, worktree: fixtureRepo().repo });
  const merge = mkTask('merge', { deps: [part], groupId });
  await close(part, 'part committed');
  assert.equal(docsOf(part), 0);
  await close(merge, 'merged', 'f'.repeat(40));
  assert.equal(dbApi.getTask(merge)?.pipeline, null);
  assert.equal(docsOf(merge), 1);
});

test('DT-10: a grouped merge something else depends on (the PR task) gets no doc', async () => {
  const groupId = randomUUID();
  const part = mkTask('code', { pipeline: 'code-group', groupId, worktree: fixtureRepo().repo });
  const merge = mkTask('merge', { deps: [part], groupId });
  mkTask('merge', { deps: [merge] });
  await close(part, 'part committed');
  await close(merge, 'merged', 'f'.repeat(40));
  assert.equal(docsOf(merge), 0);
});

test('pins current behaviour: a review BLOCKED on an unreadable verdict gets no doc', async () => {
  // A review is a verdict on work, never landed work itself: no doc after it
  // (upstream 2e90dbbb, #319).
  const root = mkTask('code', { pipeline: 'full' });
  await close(root, 'code done');
  const review = randomUUID();
  dbApi.createTask(review, 'review iter:1', 'docs.reviewer', { type: 'review', deps: [root], project: PROJECT });
  dbApi.setTaskVerificationMeta(review, 1, root);
  await close(review, 'I think it is fine overall.');
  assert.equal(dbApi.getTask(review)?.status, 'BLOCKED');
  assert.equal(docsOf(review), 0, 'no doc on a review');
});

test('pins current behaviour: the review that hits the iteration cap gets no doc', async () => {
  const root = mkTask('code', { pipeline: 'full' });
  await close(root, 'code done');
  const review = randomUUID();
  dbApi.createTask(review, `review iter:${VERIFICATION_MAX_ITERATIONS}`, 'docs.reviewer', { type: 'review', deps: [root], project: PROJECT });
  dbApi.setTaskVerificationMeta(review, VERIFICATION_MAX_ITERATIONS, root);
  await close(review, 'verdict: changes_requested\n{"suggested_fixes":"still wrong"}');
  assert.equal(dbApi.getTask(root)?.status, 'BLOCKED', 'the root carries the cap');
  assert.equal(dbApi.getTask(review)?.status, 'DONE');
  assert.equal(docsOf(review), 0, 'a review is never documented, capped or not');
});

test('DT-12: a full code task with no review gets its doc directly (outside git, empty diff)', async () => {
  const outside = mkTask('code', { pipeline: 'full' });
  await close(outside, 'notes edited');
  const { repo } = fixtureRepo();
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'checkout', '-qb', 'nothing');
  const empty = mkTask('code', { pipeline: 'full' });
  dbApi.setTaskWorktree(empty, repo, 'nothing', 'main');
  await close(empty, 'nothing to commit');
  for (const id of [outside, empty]) {
    assert.equal(childrenOf(id, 'review').length, 0);
    assert.equal(docsOf(id), 1, `doc created directly on ${id}`);
  }
});

test('DT-12: a full code task that got its review gets no doc of its own', async () => {
  const code = mkTask('code', { pipeline: 'full', worktree: fixtureRepo().repo });
  await close(code, 'code done');
  assert.equal(childrenOf(code, 'review').length, 1);
  assert.equal(docsOf(code), 0);
});
