/**
 * What a user pipeline's line must meet to run (`validateUserPipeline`), and
 * how the dependency gate (`merge-gate.ts`) judges a `code` dependency whose
 * chain follows a user pipeline: on that chain's definition, its terminal
 * step releasing the dependents, with or without a review step.
 *
 * Pure: no database, the definitions are handed in.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TaskRow } from './db.js';

// `kanban-pipelines.ts` reads the database module: a throwaway home.
process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-user-pipeline-gate-'));
const { evaluateDeps } = await import('./merge-gate.js');
const { KanbanPipelineError, validateUserPipeline } = await import('./kanban-pipelines.js');
const { pipelineDefinitionSchema } = await import('./pipeline-definition.js');

const verdict = { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } };
const reviewProof = [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }];
const sha = { merged_sha: { type: 'git_sha' } };
const shaProof = [{ id: 'merged_sha', field: 'merged_sha' }];

function issuesOf(steps: unknown[]): { path: (string | number)[]; message: string }[] {
  try {
    validateUserPipeline({ id: 'flow', name: 'Flow', version: 1, builtin: false, steps }, () => []);
    return [];
  } catch (err) {
    assert.ok(err instanceof KanbanPipelineError);
    return err.issues;
  }
}

test('the kinds run in any order the graph allows: a review after a merge, but never one before any code', () => {
  assert.deepEqual(issuesOf([
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'merge' } },
    { id: 'merge', kind: 'merge', role: 'merge', output: sha, proof: shaProof, on: { pass: 'review' } },
    { id: 'review', kind: 'review', role: 'review', output: verdict, proof: reviewProof, terminal: true },
  ]), []);
  const issues = issuesOf([
    { id: 'review', kind: 'review', role: 'review', output: verdict, proof: reviewProof, on: { pass: 'code' } },
    { id: 'code', kind: 'code', role: 'code', terminal: true },
  ]);
  assert.deepEqual(issues.map((i) => i.path.join('.')), ['steps.0.kind']);
  assert.match(issues[0]!.message, /a step that reads the worktree reads what a step that writes it produced/);
});

test('a review proves its verdict, a merge its sha, only a review fails; a doc step may be terminal', () => {
  const issues = issuesOf([
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    { id: 'review', kind: 'review', role: 'review', output: verdict, on: { pass: 'merge', fail: 'code' } },
    { id: 'merge', kind: 'merge', role: 'merge', output: sha, on: { pass: 'doc', fail: 'code' } },
    { id: 'doc', kind: 'doc', role: 'doc', terminal: true },
  ]);
  assert.deepEqual(issues.map((i) => i.path.join('.')).sort(), [
    'steps.1.proof', 'steps.2.on.fail', 'steps.2.proof',
  ]);
});

test('every built-in still passes the user checks: duplicating one stays possible', async () => {
  const { BUILTIN_PIPELINES } = await import('./pipeline-modes.js');
  for (const def of BUILTIN_PIPELINES) {
    assert.doesNotThrow(() => validateUserPipeline({ ...structuredClone(def), id: `${def.id}-copy`, builtin: false }, () => []), def.id);
  }
});

type DepRow = Pick<TaskRow, 'id' | 'type' | 'status' | 'done_comment'>
  & Partial<Pick<TaskRow, 'iteration' | 'verification_root_id' | 'pipeline' | 'branch_name' | 'deps' | 'merged_commit_sha'>>;

function definition(steps: unknown[]) {
  return pipelineDefinitionSchema.parse({ id: 'flow', name: 'Flow', version: 1, builtin: false, steps });
}

const codeThenMerge = definition([
  { id: 'code', kind: 'code', role: 'code', on: { pass: 'merge' } },
  { id: 'merge', kind: 'merge', role: 'merge', output: sha, proof: shaProof, terminal: true },
]);
const codeThenReview = definition([
  { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
  { id: 'review', kind: 'review', role: 'review', output: verdict, proof: reviewProof, on: { fail: 'code' }, terminal: true },
]);

function gate(chain: DepRow[], def: ReturnType<typeof definition>) {
  const rows = new Map(chain.map((t) => [t.id, t]));
  return evaluateDeps(
    { type: 'code', deps: '["c1"]' },
    (id) => rows.get(id),
    () => chain,
    () => chain,
    () => 'local',
    () => def,
  );
}

const code: DepRow = { id: 'c1', type: 'code', status: 'DONE', done_comment: 'done', pipeline: 'flow', branch_name: 'feat', iteration: 1 };

test('code then merge: a dependent waits for the merge of the code task, then starts', () => {
  const waiting = gate([code], codeThenMerge);
  assert.equal(waiting.ok, false);
  assert.match(waiting.ok ? '' : waiting.waitingFor ?? '', /its merge has not been created yet/);
  const open: DepRow = { id: 'm1', type: 'merge', status: 'PENDING', done_comment: null, deps: '["c1"]' };
  assert.match((g => g.ok ? '' : g.waitingFor ?? '')(gate([code, open], codeThenMerge)), /merge m1 of code c1 is PENDING/);
  assert.deepEqual(gate([code, { ...open, status: 'DONE' }], codeThenMerge), { ok: true });
});

test('a review as terminal step: its pass releases the dependents, with no merge at all', () => {
  const review: DepRow = { id: 'r1', type: 'review', status: 'DONE', done_comment: 'verdict: changes_requested', verification_root_id: 'c1', iteration: 1, deps: '["c1"]' };
  assert.equal(gate([code, review], codeThenReview).ok, false);
  assert.deepEqual(gate([code, { ...review, done_comment: 'verdict: pass' }], codeThenReview), { ok: true });
});

test('two reviews in a part: the dependents wait for the terminal step by its id, not for the first review', () => {
  const twoReviews = definition([
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    { id: 'review', kind: 'review', role: 'review', output: verdict, proof: reviewProof, on: { pass: 'security', fail: 'code' } },
    { id: 'security', kind: 'review', role: 'review', output: verdict, proof: reviewProof, on: { fail: 'code' }, terminal: true },
  ]);
  const first: DepRow & { chain_step_id: string } = {
    id: 'r1', type: 'review', status: 'DONE', done_comment: 'verdict: pass', verification_root_id: 'c1', iteration: 1, deps: '["c1"]', chain_step_id: 'review',
  };
  assert.equal(gate([code, first], twoReviews).ok, false, 'the first review passing is not the terminal step');
  const second = { ...first, id: 'r2', deps: '["r1"]', chain_step_id: 'security', status: 'PENDING' as const, done_comment: null };
  assert.equal(gate([code, first, second], twoReviews).ok, false);
  assert.equal(gate([code, first, { ...second, status: 'DONE', done_comment: 'verdict: changes_requested' }], twoReviews).ok, false);
  assert.deepEqual(gate([code, first, { ...second, status: 'DONE', done_comment: 'verdict: pass' }], twoReviews), { ok: true });
  // A newer code round still running: the terminal step will be reached again.
  const round: DepRow & { chain_step_id: string } = {
    id: 'c2', type: 'code', status: 'IN_PROGRESS', done_comment: null, verification_root_id: 'c1', iteration: 2, deps: '["r2"]', chain_step_id: 'code',
  };
  assert.equal(gate([code, first, { ...second, status: 'DONE', done_comment: 'verdict: pass' }, round], twoReviews).ok, false);
});

// The gate a task the chain created meets on its dependency, with the user
// chain lookup the dispatcher passes (`task-deps-gate.ts`).
type GatedRow = { type: string; deps: string; parent_task_id?: string; verification_root_id?: string; chain_step_id?: string };
function stepGate(task: GatedRow, chain: (DepRow & { chain_step_id?: string; parent_task_id?: string })[], def: ReturnType<typeof definition> | null) {
  const rows = new Map(chain.map((t) => [t.id, t]));
  return evaluateDeps(
    task as never,
    (id) => rows.get(id),
    () => chain.filter((t) => t.verification_root_id === 'c1'),
    () => chain,
    () => 'local',
    () => def ?? codeThenMerge,
    undefined,
    () => (def ? { definition: def, rootId: 'c1' } : null),
  );
}

test('code A → code B: the second code step runs on the first one, while a dependent outside waits for the terminal step', () => {
  const twoCodes = definition([
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'polish' } },
    { id: 'polish', kind: 'code', role: 'code', on: { pass: 'merge' } },
    { id: 'merge', kind: 'merge', role: 'merge', output: sha, proof: shaProof, terminal: true },
  ]);
  const polish: GatedRow = { type: 'code', deps: '["c1"]', parent_task_id: 'c1', verification_root_id: 'c1', chain_step_id: 'polish' };
  assert.deepEqual(stepGate(polish, [code], twoCodes), { ok: true });
  // A code task created by hand on the root, or one claiming a step the
  // root's transition does not lead to, waits like any dependent.
  assert.equal(stepGate({ type: 'code', deps: '["c1"]' }, [code], twoCodes).ok, false);
  assert.equal(stepGate({ ...polish, chain_step_id: 'code' }, [code], twoCodes).ok, false);
  assert.equal(stepGate({ ...polish, parent_task_id: 'elsewhere' }, [code], twoCodes).ok, false);
  // A built-in chain never takes this path.
  assert.equal(stepGate(polish, [{ ...code, pipeline: 'full' }], null).ok, false);
});

test('review A refused, review B passed: the merge B leads to is not held by A, a concurrent review still is', () => {
  const twoReviews = definition([
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review-a' } },
    { id: 'review-a', kind: 'review', role: 'review', output: verdict, proof: reviewProof, on: { pass: 'merge', fail: 'review-b' } },
    { id: 'review-b', kind: 'review', role: 'review', output: verdict, proof: reviewProof, on: { pass: 'merge', fail: 'code' } },
    { id: 'merge', kind: 'merge', role: 'merge', output: sha, proof: shaProof, terminal: true },
  ]);
  const a = { id: 'ra', type: 'review', status: 'DONE' as const, done_comment: 'verdict: changes_requested', verification_root_id: 'c1', iteration: 1, deps: '["c1"]', parent_task_id: 'c1', chain_step_id: 'review-a' };
  const b = { ...a, id: 'rb', done_comment: 'verdict: pass', deps: '["ra"]', parent_task_id: 'ra', chain_step_id: 'review-b' };
  const merge: GatedRow = { type: 'merge', deps: '["rb"]', parent_task_id: 'rb', chain_step_id: 'merge' };
  assert.deepEqual(stepGate(merge, [code, a, b], twoReviews), { ok: true });
  // A review of the same round outside the merge's path still holds it.
  const stray = { ...a, id: 'rx', parent_task_id: 'c1' };
  assert.match(String((stepGate(merge, [code, a, b, stray], twoReviews) as { blockedReason: string }).blockedReason), /review rx/);
  // A merge created by hand after B keeps the guard of the built-in chain.
  assert.match(String((stepGate({ type: 'merge', deps: '["rb"]' }, [code, a, b], twoReviews) as { blockedReason: string }).blockedReason), /review ra/);
});

test('a review whose fail transition leads to a merge: that merge runs on the refusal, one created by hand does not', () => {
  // Written without the run checks (which refuse it today): a frozen copy may hold it.
  const failMerges = definition([
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    { id: 'review', kind: 'review', role: 'review', output: verdict, proof: reviewProof, on: { pass: 'merge', fail: 'merge' } },
    { id: 'merge', kind: 'merge', role: 'merge', output: sha, proof: shaProof, terminal: true },
  ]);
  const refused = { id: 'r1', type: 'review', status: 'DONE' as const, done_comment: 'verdict: changes_requested', verification_root_id: 'c1', iteration: 1, deps: '["c1"]', parent_task_id: 'c1', chain_step_id: 'review' };
  const merge: GatedRow = { type: 'merge', deps: '["r1"]', parent_task_id: 'r1', chain_step_id: 'merge' };
  assert.deepEqual(stepGate(merge, [code, refused], failMerges), { ok: true });
  assert.match(String((stepGate({ type: 'merge', deps: '["r1"]' }, [code, refused], failMerges) as { blockedReason: string }).blockedReason), /changes_requested/);
  // An unreadable verdict selects no transition: held, as always.
  const mute = { ...refused, done_comment: 'looked at it' };
  assert.equal(stepGate(merge, [code, mute], failMerges).ok, false);
});

test('a chain with a person\'s step holds every dependent from outside it until its terminal step; one without keeps its exceptions', () => {
  const signed = definition([
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'sign-off' } },
    { id: 'sign-off', kind: 'human', on: { pass: 'merge' } },
    { id: 'merge', kind: 'merge', role: 'merge', output: sha, proof: shaProof, terminal: true },
  ]);
  const loose: DepRow = { ...code, branch_name: null };
  const landed: DepRow = { ...code, merged_commit_sha: 'a'.repeat(40) };
  const outside = [
    ...(['review', 'doc', 'merge'] as const).map((type) => ({ type, deps: '["c1"]' })),
    { type: 'code', deps: '["c1"]' },
  ];

  // Without a person's step: a review, doc or merge next to the code task,
  // and any dependent of a branchless or merged code task, go as before.
  for (const task of outside.slice(0, 3)) assert.deepEqual(stepGate(task, [code], codeThenMerge), { ok: true }, task.type);
  assert.deepEqual(stepGate({ type: 'code', deps: '["c1"]' }, [loose], codeThenMerge), { ok: true }, 'no branch');
  assert.deepEqual(stepGate({ type: 'code', deps: '["c1"]' }, [landed], codeThenMerge), { ok: true }, 'marked merged');
  assert.equal(stepGate({ type: 'code', deps: '["c1"]' }, [code], codeThenMerge).ok, false, 'a code dependent waits for the merge');

  // With one: every outside dependent waits, whatever its type or the root's branch.
  const person = {
    id: 'h1', type: 'chore' as const, status: 'PENDING' as const, done_comment: null, verification_root_id: 'c1', iteration: 1,
    deps: '["c1"]', parent_task_id: 'c1', chain_step_id: 'sign-off',
  };
  for (const root of [code, loose, landed]) {
    for (const task of outside) {
      const held = stepGate(task, [root, person], signed);
      assert.equal(held.ok, false, `${task.type} after ${root.branch_name ?? 'no branch'}`);
      assert.match(held.ok ? '' : held.waitingFor ?? '', /sign-off \(h1\) of the chain of code c1 waits for a person/);
    }
  }
  // Past the person, still held until the terminal step, a dependent of the
  // person's task included; the chain's own merge goes on.
  const answered = { ...person, status: 'DONE' as const, done_comment: 'Closed by a person through the step\'s form.' };
  const merge = { id: 'm1', type: 'merge', status: 'PENDING' as const, done_comment: null, verification_root_id: 'c1', iteration: 1, deps: '["h1"]', parent_task_id: 'h1', chain_step_id: 'merge' };
  assert.deepEqual(stepGate({ type: 'merge', deps: '["h1"]', parent_task_id: 'h1', chain_step_id: 'merge' }, [loose, answered], signed), { ok: true });
  for (const task of [...outside, { type: 'review', deps: '["h1"]' }]) {
    assert.equal(stepGate(task, [loose, answered, merge], signed).ok, false, `${task.type} before the merge`);
    assert.deepEqual(stepGate(task, [loose, answered, { ...merge, status: 'DONE' }], signed), { ok: true }, `${task.type} after the merge`);
  }
});

test('a second review in a chain with a person\'s step reads the code task without waiting for the chain; anything not led there by its parent waits', () => {
  const signed = definition([
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'security' } },
    { id: 'security', kind: 'review', role: 'review', output: verdict, proof: reviewProof, on: { pass: 'review', fail: 'code' } },
    { id: 'review', kind: 'review', role: 'review', output: verdict, proof: reviewProof, on: { pass: 'ux', fail: 'code' } },
    { id: 'ux', kind: 'human', on: { pass: 'merge' } },
    { id: 'merge', kind: 'merge', role: 'merge', output: sha, proof: shaProof, terminal: true },
  ]);
  const security = {
    id: 'r1', type: 'review', status: 'DONE' as const, done_comment: 'verdict: pass', verification_root_id: 'c1', iteration: 1,
    deps: '["c1"]', parent_task_id: 'c1', chain_step_id: 'security',
  };
  const second: GatedRow = { type: 'review', deps: '["c1","r1"]', parent_task_id: 'r1', verification_root_id: 'c1', chain_step_id: 'review' };
  assert.deepEqual(stepGate(second, [code, security], signed), { ok: true });

  // Each field alone, or a step the parent does not lead to, is a dependent.
  const plain: GatedRow = { type: 'review', deps: '["c1","r1"]' };
  for (const [label, task] of [
    ['made by hand', plain],
    ['the step alone', { ...plain, chain_step_id: 'review' }],
    ['the parent alone', { ...plain, parent_task_id: 'r1' }],
    ['the root alone', { ...plain, verification_root_id: 'c1' }],
    ['a step its parent does not lead to', { ...second, chain_step_id: 'merge' }],
    ['a parent it does not depend on', { ...second, deps: '["c1"]' }],
    ['the root of another chain', { ...second, verification_root_id: 'c9' }],
  ] as [string, GatedRow][]) {
    assert.equal(stepGate(task, [code, security], signed).ok, false, label);
  }
  // The outcome of its parent selects the step: refused, the chain went to a
  // repair round, and this review is not on its path.
  assert.equal(stepGate(second, [code, { ...security, done_comment: 'verdict: changes_requested' }], signed).ok, false);
});

test('without a definition lookup, a user pipeline dependency is held like full, as before', () => {
  const rows = new Map([[code.id, code]]);
  const held = evaluateDeps({ type: 'code', deps: '["c1"]' }, (id) => rows.get(id), () => [code], () => [code]);
  assert.equal(held.ok, false);
  assert.match(held.ok ? '' : held.waitingFor ?? '', /its review has not been created yet/);
});
