/**
 * Which tasks the periodic consistency rules pick up, and in which order.
 *
 * The rules run every 120 s on the daemon's event loop. They used to read the
 * whole task table and filter in JavaScript: on a board of 3,000 tasks each
 * read cost about 145 ms of blocked event loop. The selection now lives in
 * SQL. These tests pin the candidates and their order (priority first, then
 * creation), the 6 h window bound (inclusive), code-only pipelines, a sha
 * already recorded and mirror tasks, then prove the rules no longer read the
 * whole board.
 */
import '../tests/helpers/no-load-gate.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const HOME = mkdtempSync(join(tmpdir(), 'timon-reconcile-selection-test-'));
process.env.TIMON_HOME = HOME;
const { dbApi, db } = await import('./db.js');
await import('../tests/helpers/claude-provider.js');
const {
  reconcileMissingReviews,
  reconcileMissingMerges,
  reconcileMissingChangesRequested,
} = await import('./verification-loop.js');
const { reconcileOrphanedTasks } = await import('./dispatcher.js');

const NOW = 1_900_000_000_000;
const WINDOW_MS = 6 * 60 * 60 * 1000;
const CUTOFF = NOW - WINDOW_MS;

type Type = 'code' | 'review' | 'merge' | 'chore';

/** A task with its order keys and its age set by hand, so the expected order is known. */
function mkTask(type: Type, o: {
  status?: 'PENDING' | 'IN_PROGRESS' | 'DONE' | 'BLOCKED';
  priority?: number;
  createdAt?: number;
  updatedAt?: number;
  deps?: string[];
  comment?: string;
} = {}): string {
  const id = randomUUID();
  dbApi.createTask(id, `${type} sample`, 'p.coder', { type, deps: o.deps ?? [], project: null });
  if (o.status && o.status !== 'PENDING') {
    dbApi.updateTaskStatus(id, o.status, o.comment !== undefined ? { doneComment: o.comment } : {});
  }
  db.prepare('UPDATE tasks SET priority = ?, created_at = ?, updated_at = ? WHERE id = ?')
    .run(o.priority ?? 0, o.createdAt ?? 1, o.updatedAt ?? NOW - 1000, id);
  return id;
}

/** A closed review on a chain of its own (one root each, so a catch-up on one
 *  never hides another through the iteration it creates). */
function mkReview(comment: string, o: Parameters<typeof mkTask>[1] & { iteration?: number; rootStatus?: 'DONE' | 'BLOCKED'; root?: boolean } = {}): string {
  const rootId = mkTask('code', { status: o.rootStatus ?? 'DONE', comment: 'code done', updatedAt: CUTOFF - 60_000 });
  const reviewId = mkTask('review', { ...o, status: 'DONE', comment, deps: [rootId] });
  if (o.root !== false) dbApi.setTaskVerificationMeta(reviewId, o.iteration ?? 1, rootId);
  // `setTaskVerificationMeta` may touch `updated_at`: put the age back.
  db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(o.updatedAt ?? NOW - 1000, reviewId);
  return reviewId;
}

/** Runs a rule at the fixed instant `NOW` and returns the ids its catch-up lines name, in order. */
async function picked(rule: () => Promise<void>, line: RegExp): Promise<string[]> {
  const ids: string[] = [];
  const warn = console.warn;
  const realNow = Date.now;
  console.warn = (...args: unknown[]): void => {
    const m = line.exec(args.map(String).join(' '));
    if (m?.[1]) ids.push(m[1]);
  };
  Date.now = () => NOW;
  try {
    await rule();
  } finally {
    Date.now = realNow;
    console.warn = warn;
  }
  return ids;
}

test('code without review: same candidates, same order, window bound included', async () => {
  const b = mkTask('code', { status: 'DONE', priority: 5, createdAt: 300 });
  const c = mkTask('code', { status: 'DONE', priority: 2, createdAt: 50 });
  const a = mkTask('code', { status: 'DONE', priority: 2, createdAt: 100 });
  const mirror = mkTask('code', { status: 'DONE', priority: 2, createdAt: 150 });
  db.prepare('UPDATE tasks SET mirror = 1 WHERE id = ?').run(mirror);
  const atBound = mkTask('code', { status: 'DONE', priority: 2, createdAt: 200, updatedAt: CUTOFF });
  // Left out: one ms too old, code-only, merged, not closed, already reviewed, not code.
  mkTask('code', { status: 'DONE', priority: 9, updatedAt: CUTOFF - 1 });
  const codeSelf = mkTask('code', { status: 'DONE', priority: 9 });
  db.prepare("UPDATE tasks SET pipeline = 'code-self' WHERE id = ?").run(codeSelf);
  const merged = mkTask('code', { status: 'DONE', priority: 9 });
  dbApi.setTaskMergedSha(merged, 'a'.repeat(40));
  db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(NOW - 1000, merged);
  mkTask('code', { status: 'IN_PROGRESS', priority: 9 });
  const reviewed = mkTask('code', { status: 'DONE', priority: 9 });
  mkTask('review', { deps: [reviewed] });
  mkTask('chore', { status: 'DONE', priority: 9 });

  const ids = await picked(reconcileMissingReviews, /reconcile: code (\S+) DONE with no review/);
  assert.deepEqual(ids, [b, c, a, mirror, atBound]);
});

test('review pass without merge: same candidates, same order, window bound included', async () => {
  const first = mkReview('verdict: pass', { priority: 4, createdAt: 20 });
  const second = mkReview('verdict: pass', { priority: 1, createdAt: 10 });
  const atBound = mkReview('verdict: pass', { priority: 1, createdAt: 30, updatedAt: CUTOFF });
  // Left out: too old, other verdict, no chain, code-only, merge already there.
  mkReview('verdict: pass', { priority: 9, updatedAt: CUTOFF - 1 });
  mkReview('verdict: changes_requested', { priority: 9 });
  mkReview('verdict: pass', { priority: 9, root: false });
  const codeOnly = mkReview('verdict: pass', { priority: 9 });
  db.prepare("UPDATE tasks SET pipeline = 'code-group' WHERE id = ?").run(codeOnly);
  const withMerge = mkReview('verdict: pass', { priority: 9 });
  mkTask('merge', { deps: [withMerge] });

  const ids = await picked(reconcileMissingMerges, /reconcile: review (\S+) pass with no merge/);
  // Earlier tests left their own reviews behind: only this test's count.
  const mine = new Set([first, second, atBound]);
  assert.deepEqual(ids.filter((id) => mine.has(id)), [first, second, atBound]);
  assert.equal(ids.length, 3, `unexpected catch-ups: ${ids.join(', ')}`);
});

test('changes requested without iteration: same candidates, same order', async () => {
  const early = mkReview('verdict: changes_requested', { priority: 3, createdAt: 5 });
  const late = mkReview('verdict: changes_requested', { priority: 3, createdAt: 40 });
  const atBound = mkReview('verdict: changes_requested', { priority: 0, createdAt: 1, updatedAt: CUTOFF });
  // Left out: at the iteration cap, root blocked, too old, a pass verdict.
  mkReview('verdict: changes_requested', { priority: 9, iteration: 3 });
  mkReview('verdict: changes_requested', { priority: 9, rootStatus: 'BLOCKED' });
  mkReview('verdict: changes_requested', { priority: 9, updatedAt: CUTOFF - 1 });
  mkReview('verdict: pass', { priority: 9 });

  const ids = await picked(
    reconcileMissingChangesRequested,
    /reconcile: review (\S+) changes_requested with no iteration/,
  );
  const mine = new Set([early, late, atBound]);
  assert.deepEqual(ids.filter((id) => mine.has(id)), [early, late, atBound]);
  // The earlier test left exactly one `changes_requested` review in the window.
  assert.equal(ids.length, 4, `unexpected catch-ups: ${ids.join(', ')}`);
});

test('orphaned tasks: only IN_PROGRESS tasks whose mission ended are handled', async () => {
  const mission = (status: 'failed' | 'running'): string => {
    const id = randomUUID();
    dbApi.createMission(id, 'p.coder', 'exec', { channel: 'dispatcher' });
    db.prepare('UPDATE missions SET status = ?, ended_at = ? WHERE id = ?')
      .run(status, status === 'running' ? null : 1, id);
    return id;
  };
  const orphan = mkTask('chore');
  dbApi.assignTaskMission(orphan, mission('failed'));
  dbApi.updateTaskStatus(orphan, 'IN_PROGRESS');
  const live = mkTask('chore');
  dbApi.assignTaskMission(live, mission('running'));
  dbApi.updateTaskStatus(live, 'IN_PROGRESS');
  const blocked = mkTask('chore', { status: 'BLOCKED' });
  dbApi.assignTaskMission(blocked, mission('failed'));
  db.prepare("UPDATE tasks SET status = 'BLOCKED', interrupted_reason = NULL WHERE id = ?").run(blocked);
  const before = dbApi.getTask(blocked);

  await reconcileOrphanedTasks(0);
  // Interrupted (requeued or blocked, depending on the cause): no longer IN_PROGRESS.
  assert.notEqual(dbApi.getTask(orphan)?.status, 'IN_PROGRESS');
  assert.equal(dbApi.getTask(live)?.status, 'IN_PROGRESS');
  assert.deepEqual(dbApi.getTask(blocked), before, 'a task not IN_PROGRESS is never touched');
});

test('the periodic rules no longer read the whole board', async () => {
  const reads: string[] = [];
  const listTasks = dbApi.listTasks;
  dbApi.listTasks = ((...args: Parameters<typeof listTasks>) => {
    reads.push(args[0] ?? 'ALL');
    return listTasks.apply(dbApi, args);
  }) as typeof listTasks;
  try {
    await reconcileOrphanedTasks(0);
    await picked(reconcileMissingReviews, /^$/);
    await picked(reconcileMissingMerges, /^$/);
    await picked(reconcileMissingChangesRequested, /^$/);
  } finally {
    dbApi.listTasks = listTasks;
  }
  // Only the IN_PROGRESS read of the orphan rule is left: no full table, no
  // whole DONE history.
  assert.deepEqual(reads, ['IN_PROGRESS']);
});
