/**
 * Rules of the verification loop and its catch-up nets that no suite covered,
 * pinned as they behave today, before the "custom Kanban pipelines" refactor
 * moves them into pipeline definitions.
 *
 *   RC-02  `reconcileMissingMerges`: a `pass` review with no merge gets one,
 *          once, inside its bounds.
 *   RC-04  the three catch-up rules ignore `CHAIN_FAILED`.
 *   VL-05  one live review per chain: a BLOCKED review still holds the slot.
 *   VL-08  no worktree, no base, or a git error: no review.
 *   VL-21  `verdict: pass` creates the merge even for a root outside git.
 *   VL-22  a code task re-dispatched after its review gets no new review.
 *   VL-15 / VL-17  the review (unreadable verdict) or the root (cap) goes
 *          BLOCKED and loses its `done_comment`.
 *
 * Tests whose name starts with "pins current behaviour" fix something that
 * looks like a bug: they say what happens today, not what should. A fix
 * changes them on purpose, in its own change.
 *
 * `npm test -- src/verification-loop-rules.test.ts`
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
import { CHAIN_FAILED, db, dbApi, type TaskRow } from './db.js';
import { writeRoles } from './projects.js';
import { MAX_CHAIN_ATTEMPTS, runTaskChain } from './task-chain.js';
import {
  VERIFICATION_MAX_ITERATIONS,
  reconcileMissingChangesRequested,
  reconcileMissingMerges,
  reconcileMissingReviews,
  runVerificationChain,
} from './verification-loop.js';
import { childrenOf, fixtureRepo, git, mkAgent } from '../tests/helpers/kanban-chain.js';
await import('../tests/helpers/claude-provider.js');

const PROJECT = 'rules';
const PROJECT_DIR = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-kanban-rules-')));
writeRoles(PROJECT, {
  review: { agent: 'rules.reviewer', backend: 'claude', model: 'sonnet' },
  merge: { agent: 'rules.merger', backend: 'claude', model: 'sonnet' },
});
mkAgent('rules.coder', PROJECT_DIR, 'coder', PROJECT);
mkAgent('rules.reviewer', PROJECT_DIR, 'reviewer', PROJECT);
mkAgent('rules.merger', PROJECT_DIR, 'merger', PROJECT);

const SEVEN_HOURS = 7 * 60 * 60 * 1000;

function mkCode(opts: { worktree?: string | null; branch?: string } = {}): string {
  const id = randomUUID();
  dbApi.createTask(id, 'code — rule fixture', 'rules.coder', {
    type: 'code', project: PROJECT, pipeline: 'full', baseBranch: 'main',
  });
  const wt = opts.worktree === undefined ? fixtureRepo().repo : opts.worktree;
  if (wt) dbApi.setTaskWorktree(id, wt, opts.branch ?? 'feat', 'main');
  return id;
}

/** A review of `codeId` on the chain of `rootId`, closed with `comment`. */
function mkReview(codeId: string, rootId: string, iteration: number, comment: string | null): string {
  const id = randomUUID();
  dbApi.createTask(id, `review iter:${iteration}`, 'rules.reviewer', { type: 'review', deps: [codeId], project: PROJECT });
  dbApi.setTaskVerificationMeta(id, iteration, rootId);
  if (comment !== null) dbApi.updateTaskStatus(id, 'DONE', { doneComment: comment });
  return id;
}

function done(id: string, comment = 'done'): TaskRow {
  dbApi.updateTaskStatus(id, 'DONE', { doneComment: comment });
  return dbApi.getTask(id)!;
}

function age(id: string, ms: number): void {
  db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(Date.now() - ms, id);
}

/** Drives the chain into CHAIN_FAILED the way the cap does it. */
async function failChain(id: string): Promise<void> {
  db.prepare('UPDATE tasks SET chain_attempts = ? WHERE id = ?').run(MAX_CHAIN_ATTEMPTS, id);
  await runTaskChain(id);
  assert.equal(dbApi.getTask(id)?.chain_ran, CHAIN_FAILED);
}

function redispatch(id: string): void {
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'rules.coder', 'exec', { channel: 'dispatcher' });
  dbApi.assignTaskMission(id, missionId);
}

// ── RC-02 ─────────────────────────────────────────────────────────────────

test('RC-02: a pass review whose merge never came gets exactly one, replay included', async () => {
  const rootId = mkCode();
  done(rootId);
  const reviewId = mkReview(rootId, rootId, 1, 'verdict: pass');
  assert.equal(childrenOf(reviewId, 'merge').length, 0);

  await reconcileMissingMerges();
  const merges = childrenOf(reviewId, 'merge');
  assert.equal(merges.length, 1);
  assert.equal(merges[0]!.agent_name, 'rules.merger');

  await reconcileMissingMerges();
  assert.equal(childrenOf(reviewId, 'merge').length, 1, 'idempotent');
});

test('RC-02 bounds: older than 6 h, no chain root, not pass, or a next iteration → no merge', async () => {
  const oldRoot = mkCode();
  done(oldRoot);
  const old = mkReview(oldRoot, oldRoot, 1, 'verdict: pass');
  age(old, SEVEN_HOURS);

  const orphan = randomUUID();
  dbApi.createTask(orphan, 'hand-made review', 'rules.reviewer', { type: 'review', project: PROJECT });
  done(orphan, 'verdict: pass');

  const changesRoot = mkCode();
  done(changesRoot);
  const changes = mkReview(changesRoot, changesRoot, 1, 'verdict: changes_requested');

  const movedRoot = mkCode();
  done(movedRoot);
  const moved = mkReview(movedRoot, movedRoot, 1, 'verdict: pass');
  const iter2 = randomUUID();
  dbApi.createTask(iter2, 'code — rule fixture [iter:2]', 'rules.coder', { type: 'code', deps: [moved], project: PROJECT });
  dbApi.setTaskVerificationMeta(iter2, 2, movedRoot);

  await reconcileMissingMerges();
  for (const id of [old, orphan, changes, moved]) {
    assert.equal(childrenOf(id, 'merge').length, 0, `no catch-up merge for ${id}`);
  }
});

// ── RC-04 ─────────────────────────────────────────────────────────────────

test('pins current behaviour: the catch-up rules still create the follow-up after CHAIN_FAILED', async () => {
  // The abandon notification says the follow-up "will no longer be created
  // automatically"; for 6 h the three reconcile rules create it anyway.
  const passRoot = mkCode();
  done(passRoot);
  const passReview = mkReview(passRoot, passRoot, 1, 'verdict: pass');
  await failChain(passReview);
  assert.equal(childrenOf(passReview, 'merge').length, 0, 'the abandoned chain created nothing');

  const codeId = mkCode();
  done(codeId);
  await failChain(codeId);
  assert.equal(childrenOf(codeId, 'review').length, 0);

  const crRoot = mkCode();
  done(crRoot);
  const crReview = mkReview(crRoot, crRoot, 1, 'verdict: changes_requested\n{"suggested_fixes":"x"}');
  await failChain(crReview);
  assert.equal(childrenOf(crReview, 'code').length, 0);

  await reconcileMissingMerges();
  await reconcileMissingReviews();
  await reconcileMissingChangesRequested();

  assert.equal(childrenOf(passReview, 'merge').length, 1, 'merge created despite CHAIN_FAILED');
  assert.equal(childrenOf(codeId, 'review').length, 1, 'review created despite CHAIN_FAILED');
  assert.equal(childrenOf(crReview, 'code').length, 1, 'iteration created despite CHAIN_FAILED');
  assert.equal(dbApi.getTask(passReview)?.chain_ran, CHAIN_FAILED, 'the chain state is left as is');
});

// ── VL-05 ─────────────────────────────────────────────────────────────────

test('VL-05: a live review on the chain, BLOCKED included, stops a second review', async () => {
  for (const status of ['BLOCKED', 'PENDING', 'IN_PROGRESS'] as const) {
    const rootId = mkCode();
    done(rootId);
    const live = mkReview(rootId, rootId, 1, null);
    if (status !== 'PENDING') dbApi.updateTaskStatus(live, status, status === 'BLOCKED' ? { blockedReason: 'stuck' } : {});
    // A second code task of the same chain (an iteration born by hand) closes.
    const iter = randomUUID();
    dbApi.createTask(iter, 'code — rule fixture [iter:2]', 'rules.coder', { type: 'code', project: PROJECT, baseBranch: 'main' });
    dbApi.setTaskVerificationMeta(iter, 2, rootId);
    dbApi.setTaskWorktree(iter, dbApi.getTask(rootId)!.worktree_path!, 'feat', 'main');
    const closed = done(iter);
    // A BLOCKED review cannot progress: the closure fails so that task-chain
    // retries and escalates, instead of treating the code as terminal.
    if (status === 'BLOCKED') await assert.rejects(runVerificationChain(closed), /BLOCKED/);
    else await runVerificationChain(closed);
    assert.equal(childrenOf(iter, 'review').length, 0, `a ${status} review holds the chain's review slot`);
  }
});

// ── VL-06 / VL-08 ─────────────────────────────────────────────────────────

test('VL-08: no worktree, no base, a folder git cannot read, or an empty diff → no review', async () => {
  const noWorktree = mkCode({ worktree: null });
  // A real worktree with a non-empty diff, only its base cleared: the base
  // guard alone stands between this task and a review. `setTaskWorktree`
  // always writes a base, so the fixture clears it afterwards.
  const noBase = mkCode();
  db.prepare('UPDATE tasks SET base_branch = NULL WHERE id = ?').run(noBase);
  const noBaseRow = dbApi.getTask(noBase)!;
  assert.ok(noBaseRow.worktree_path, 'the no-base case has its worktree');
  assert.equal(noBaseRow.branch_name, 'feat');
  assert.equal(noBaseRow.base_branch, null);
  assert.notEqual(git(noBaseRow.worktree_path, 'diff', '--name-only', 'main...feat'), '', 'and a non-empty diff');
  const notGit = mkCode({ worktree: realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-kanban-not-git-'))) });
  // A branch with no commit of its own: `main...HEAD` is empty and there is
  // no integrated work to review either.
  const { repo } = fixtureRepo();
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'checkout', '-qb', 'empty');
  const emptyDiff = mkCode({ worktree: repo, branch: 'empty' });
  for (const id of [noWorktree, noBase, notGit, emptyDiff]) {
    await runVerificationChain(done(id));
    assert.equal(childrenOf(id, 'review').length, 0, `no review for ${id}`);
  }
  await reconcileMissingReviews();
  for (const id of [noWorktree, noBase, notGit, emptyDiff]) {
    assert.equal(childrenOf(id, 'review').length, 0, `the catch-up creates none either for ${id}`);
  }
  // Control: the same fixture with its base gets its review, so the no-base
  // case above is held back by the missing base and nothing else.
  const withBase = mkCode();
  await runVerificationChain(done(withBase));
  assert.equal(childrenOf(withBase, 'review').length, 1, 'the same worktree with a base is reviewed');
});

// ── VL-21 ─────────────────────────────────────────────────────────────────

test('VL-21: verdict pass creates the merge even when the root has no branch (outside git)', async () => {
  const rootId = mkCode({ worktree: null });
  done(rootId);
  const reviewId = mkReview(rootId, rootId, 1, 'verdict: pass');
  await runVerificationChain(dbApi.getTask(reviewId)!);
  const merges = childrenOf(reviewId, 'merge');
  assert.equal(merges.length, 1, 'the merge is created; only the dispatcher may hold it back');
  assert.match(merges[0]!.description ?? '', /\*\*Branch to integrate\*\*: `\?` → `main`/);
});

// ── VL-22 ─────────────────────────────────────────────────────────────────

test('a code task re-dispatched after its review closes again gets a fresh review', async () => {
  // Typical path: the root is unblocked after the iteration cap and sent back
  // to the coder. Its new closure re-arms the chain (TC-08), and the review of
  // its first run no longer covers the new run (`reviewIteration`).
  const rootId = mkCode();
  await runTaskChain(done(rootId).id);
  const first = childrenOf(rootId, 'review');
  assert.equal(first.length, 1);
  dbApi.updateTaskStatus(first[0]!.id, 'DONE', { doneComment: 'verdict: changes_requested' });

  redispatch(rootId);
  assert.equal(dbApi.getTask(rootId)?.status, 'IN_PROGRESS');
  await runTaskChain(done(rootId, 'second run').id);
  assert.equal(childrenOf(rootId, 'review').length, 2, 'the second run is reviewed too');
});

test('VL-22: a pass review re-dispatched and closed pass again keeps its single merge', async () => {
  const rootId = mkCode();
  done(rootId);
  const reviewId = mkReview(rootId, rootId, 1, 'verdict: pass');
  await runTaskChain(reviewId);
  assert.equal(childrenOf(reviewId, 'merge').length, 1);
  redispatch(reviewId);
  await runTaskChain(done(reviewId, 'verdict: pass').id);
  assert.equal(childrenOf(reviewId, 'merge').length, 1);
});

// ── VL-15 / VL-17: the done_comment kept on a block (upstream 2372a370) ──────

test('pins current behaviour: an unreadable verdict moves the review to BLOCKED and keeps its done_comment', async () => {
  const rootId = mkCode();
  done(rootId);
  const prose = 'Looks mostly fine to me, a few nits here and there.';
  const reviewId = mkReview(rootId, rootId, 1, prose);
  await runTaskChain(reviewId);
  const review = dbApi.getTask(reviewId)!;
  assert.equal(review.status, 'BLOCKED');
  assert.equal(review.done_comment, prose, 'the reviewer\'s comment stays on the row');
  assert.ok(review.blocked_reason?.includes(prose), 'its excerpt is also in the blocked reason');
  assert.equal(childrenOf(reviewId, 'merge').length + childrenOf(reviewId, 'code').length, 0);
});

test('pins current behaviour: the iteration cap moves the root to BLOCKED and keeps its done_comment', async () => {
  const rootId = mkCode();
  done(rootId, 'root work summary');
  const reviewId = mkReview(rootId, rootId, VERIFICATION_MAX_ITERATIONS, 'verdict: changes_requested\n{"suggested_fixes":"again"}');
  await runTaskChain(reviewId);
  const root = dbApi.getTask(rootId)!;
  assert.equal(root.status, 'BLOCKED');
  assert.equal(root.done_comment, 'root work summary', 'the coder\'s closing comment stays on the root');
  assert.equal(childrenOf(reviewId, 'code').length, 0);
});
