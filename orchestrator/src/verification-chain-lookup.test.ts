/**
 * `dbApi.listVerificationChain` — what the code-dependency guard (merge-gate.ts)
 * reads to know whether a `code` task's chain has reached its merge.
 *
 * The root code task has no `verification_root_id` and the verification-loop
 * never tags a `merge`: the lookup must still return both.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-chain-lookup-'));
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { dbApi } = await import('./db.js');
const { codeAwaitsMerge, evaluateDeps } = await import('./merge-gate.js');

test('listVerificationChain: root, reviews, iterations and merges (unlabelled)', () => {
  dbApi.createTask('c1', 'feat', 'a', { type: 'code' });
  dbApi.createTask('r1', 'review 1', 'a', { type: 'review', deps: ['c1'] });
  dbApi.setTaskVerificationMeta('r1', 1, 'c1');
  dbApi.createTask('c2', 'feat [iter:2]', 'a', { type: 'code', deps: ['r1'] });
  dbApi.setTaskVerificationMeta('c2', 2, 'c1');
  dbApi.createTask('r2', 'review 2', 'a', { type: 'review', deps: ['c2'] });
  dbApi.setTaskVerificationMeta('r2', 2, 'c1');
  dbApi.createTask('m2', 'merge', 'a', { type: 'merge', deps: ['r2'] });
  // noise: another chain and an unrelated task
  dbApi.createTask('c9', 'autre', 'a', { type: 'code' });
  dbApi.createTask('r9', 'review autre', 'a', { type: 'review', deps: ['c9'] });
  dbApi.setTaskVerificationMeta('r9', 1, 'c9');

  const ids = dbApi.listVerificationChain('c1').map((t) => t.id).sort();
  assert.deepEqual(ids, ['c1', 'c2', 'm2', 'r1', 'r2']);
});

test('listVerificationChain: a review created by hand (unlabelled) attached through deps', () => {
  dbApi.createTask('h1', 'feat', 'a', { type: 'code' });
  dbApi.createTask('hr', 'review', 'a', { type: 'review', deps: ['h1'] });
  const ids = dbApi.listVerificationChain('h1').map((t) => t.id).sort();
  assert.deepEqual(ids, ['h1', 'hr']);
});

test('evaluateDeps on real rows: the dependent waits for the merge, then starts', () => {
  dbApi.createTask('g1', 'feat', 'a', { type: 'code', pipeline: 'full' });
  dbApi.updateTaskStatus('g1', 'DONE');
  dbApi.setTaskWorktree('g1', '/wt/g1', 'timon/task/g1', 'main');
  dbApi.createTask('gr', 'review', 'a', { type: 'review', deps: ['g1'] });
  dbApi.setTaskVerificationMeta('gr', 1, 'g1');
  dbApi.updateTaskStatus('gr', 'DONE', { doneComment: 'verdict: pass' });
  dbApi.createTask('gm', 'merge', 'a', { type: 'merge', deps: ['gr'] });
  dbApi.createTask('next', 'suite', 'a', { type: 'code', deps: ['g1'] });

  const gate = () => {
    const next = dbApi.getTask('next');
    assert.ok(next);
    return evaluateDeps(next, (id) => dbApi.getTask(id), (root) => dbApi.listTasksByVerificationRoot(root), (root) => dbApi.listVerificationChain(root));
  };
  assert.equal(gate().ok, false);
  // A merge only reaches DONE with a full sha (guardMergeDone).
  dbApi.updateTaskStatus('gm', 'DONE', { doneComment: `merged ${'a'.repeat(40)}` });
  assert.deepEqual(gate(), { ok: true });
});

/** The walk as it was written first: one scan of the table per chain member.
 *  Kept here as the reference every lookup must agree with. */
function referenceChain(rootId: string): TaskRow[] {
  const dependents = db.prepare(
    `SELECT * FROM tasks WHERE type IN ('review', 'merge')
       AND EXISTS (SELECT 1 FROM json_each(tasks.deps) WHERE value = ?)
     ORDER BY created_at ASC`,
  );
  const seen = new Map<string, TaskRow>();
  const root = dbApi.getTask(rootId);
  if (root) seen.set(root.id, root);
  for (const t of dbApi.listTasksByVerificationRoot(rootId)) seen.set(t.id, t);
  const frontier = [...seen.keys()];
  while (frontier.length > 0) {
    const id = frontier.pop() as string;
    for (const t of dependents.all(id) as TaskRow[]) {
      if (seen.has(t.id)) continue;
      seen.set(t.id, t);
      frontier.push(t.id);
    }
  }
  return [...seen.values()].sort((a, b) => a.created_at - b.created_at);
}

const { db } = await import('./db.js');
type TaskRow = NonNullable<ReturnType<typeof dbApi.getTask>>;

let clock = 1_700_000_000_000;
/** Distinct creation times: the order under test is the walk's, not SQLite's tie-break. */
function make(id: string, type: string, deps: unknown, owner: string | null = null): string {
  dbApi.createTask(id, id, 'a', { type: type as 'code' });
  db.prepare('UPDATE tasks SET created_at = ?, deps = ?, owner_user_id = ? WHERE id = ?')
    .run(clock++, typeof deps === 'string' ? deps : JSON.stringify(deps), owner, id);
  return id;
}

function doneCode(id: string, deps: unknown = [], owner: string | null = null): string {
  make(id, 'code', deps, owner);
  dbApi.setTaskWorktree(id, '/nowhere', `timon/task/${id}`, 'main'); // portability: a stored path, never opened
  dbApi.updateTaskStatus(id, 'DONE', { doneComment: 'done' });
  return id;
}

// Every shape a chain takes on a board.
const roots: string[] = [];
// Two iterations, then a merge carrying no root tag.
roots.push(doneCode('k1'));
make('k1r1', 'review', ['k1']); dbApi.setTaskVerificationMeta('k1r1', 1, 'k1');
dbApi.updateTaskStatus('k1r1', 'DONE', { doneComment: 'verdict: changes_requested' });
roots.push(doneCode('k1c2', ['k1r1'])); dbApi.setTaskVerificationMeta('k1c2', 2, 'k1');
make('k1r2', 'review', ['k1c2']); dbApi.setTaskVerificationMeta('k1r2', 2, 'k1');
dbApi.updateTaskStatus('k1r2', 'DONE', { doneComment: 'verdict: pass' });
make('k1m', 'merge', ['k1r2']);
// A merge with no root at all, hanging off a review made by hand.
roots.push(doneCode('k2'));
make('k2r', 'review', ['k2']);
dbApi.updateTaskStatus('k2r', 'DONE', { doneComment: 'verdict: pass' });
make('k2m', 'merge', ['k2r']);
dbApi.updateTaskStatus('k2m', 'DONE', { doneComment: `merged ${'b'.repeat(40)}` });
// Linked by hand: one review over two codes, repeated deps, deps as an object.
roots.push(doneCode('k3'));
roots.push(doneCode('k4'));
make('k34r', 'review', ['k3', 'k4', 'k3']);
make('k4m', 'merge', { first: 'k34r' });
// Neither a doc nor a number nor a malformed list links anything.
roots.push(doneCode('k5'));
make('k5d', 'doc', ['k5']);
make('k5n', 'review', [5]);
make('k5bad', 'code', 'not json k5');
// Two accounts: a chain reads across owners, as the gate always did.
roots.push(doneCode('k6', [], 'user-a'));
make('k6r', 'review', ['k6'], 'user-b');
dbApi.updateTaskStatus('k6r', 'DONE', { doneComment: 'verdict: pass' });
make('k6m', 'merge', ['k6r'], 'user-b');
// A root nobody reviewed, and an id that is not a task.
roots.push(doneCode('k7'));
roots.push('missing-root');

test('every chain is the one the per-member walk returned, row for row and in order', () => {
  for (const root of roots) {
    assert.deepEqual(dbApi.listVerificationChain(root), referenceChain(root), root);
  }
});

test('one board reply: each code card gets the awaiting-merge flag the per-member walk gave', () => {
  const lookup = dbApi.verificationChainLookup();
  for (const root of roots) {
    const task = dbApi.getTask(root);
    if (!task) continue;
    assert.equal(codeAwaitsMerge(task, lookup), codeAwaitsMerge(task, referenceChain), root);
  }
  // Asked twice in one reply: the same answer, and a copy the caller may change.
  const first = lookup('k1');
  first.pop();
  assert.deepEqual(lookup('k1'), referenceChain('k1'));
  assert.deepEqual(
    roots.flatMap((r) => (dbApi.getTask(r) && codeAwaitsMerge(dbApi.getTask(r)!, lookup) ? [r] : [])),
    ['k1', 'k1c2', 'k3', 'k4', 'k5', 'k6', 'k7'],
  );
});

test('a reply reads the links once, however many chains it walks', () => {
  // 60 finished code tasks, each with its review and merge, as on a busy board.
  const many: string[] = [];
  for (let i = 0; i < 60; i++) {
    const code = doneCode(`bulk${i}`);
    make(`bulk${i}r`, 'review', [code]); dbApi.setTaskVerificationMeta(`bulk${i}r`, 1, code);
    make(`bulk${i}m`, 'merge', [`bulk${i}r`]);
    many.push(code);
  }
  const elapsed = (walk: (root: string) => TaskRow[]): number => {
    const start = performance.now();
    for (let round = 0; round < 3; round++) for (const root of many) walk(root);
    return performance.now() - start;
  };
  const before = elapsed(referenceChain);
  const after = elapsed(dbApi.verificationChainLookup());
  // Each reference walk scans the table three times (code, review, merge);
  // the lookup scans it once for all 180 walks.
  assert.ok(after * 2 < before, `lookup ${after.toFixed(1)} ms, per-member walk ${before.toFixed(1)} ms`);
  console.log(`# 180 chain walks: per-member ${before.toFixed(1)} ms, one lookup ${after.toFixed(1)} ms`);
});
