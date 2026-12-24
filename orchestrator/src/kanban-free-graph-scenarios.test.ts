/**
 * The free graph of a user pipeline end to end, on a throwaway TIMON_HOME and
 * a real git repository, the way `kanban-user-pipeline-scenarios.test.ts`
 * runs a line: agents commit in their worktree, the merger lands on `main` by
 * reference, every task closes through `POST /api/tasks/close`, and the
 * post-close chain runs on `task_done`.
 *
 *   - two reviews in a part: each task records its own step, and the second
 *     review follows the first by step, not by kind;
 *   - a loop past the visit budget of the step it leads back to hands the
 *     chain to the pilot as the review cap does (root BLOCKED);
 *   - a backward `pass` from a merge starts another code round, bounded by
 *     the code step's visit budget;
 *   - a built-in chain records its steps too.
 *
 * `npm test -- src/kanban-free-graph-scenarios.test.ts`
 */
import './test-home.js';
import '../tests/helpers/isolated-git.js';
import '../tests/helpers/no-load-gate.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { CHAIN_DONE, db, dbApi, type TaskRow } from './db.js';
import { writeRoles } from './projects.js';
import { startTaskChain } from './task-chain.js';
import { chainCapHold, reconcileMissingUserSteps, runVerificationChain } from './verification-loop.js';
import { maybeCreateDocTask } from './doc-task.js';
import { taskDepsGate } from './task-deps-gate.js';
import { decodeDaemonMessage } from './daemon-message.js';
import { createKanbanPipeline } from './kanban-pipelines.js';
import { registerRoutes } from './plugins-bundled/kanban/routes.js';
import { createDaemonAuthMiddleware } from './plugins-bundled/http/auth.js';
import { assertCanStart, childrenOf, git, mkAgent } from '../tests/helpers/kanban-chain.js';
await import('../tests/helpers/claude-provider.js');

const PROJECT = 'loops';
const REPO = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-free-graph-')));
const WT_ROOT = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-free-graph-wt-')));
git(REPO, 'init', '-q', '-b', 'main');
writeFileSync(join(REPO, 'README.md'), 'loops\n');
git(REPO, 'add', '-A');
git(REPO, 'commit', '-qm', 'base');
git(REPO, 'checkout', '-q', '--detach');

writeRoles(PROJECT, {
  review: { agent: 'loops.reviewer', backend: 'claude', model: 'sonnet' },
  merge: { agent: 'loops.merger', backend: 'claude', model: 'sonnet' },
});
mkAgent('loops.coder', REPO, 'coder', PROJECT);
mkAgent('loops.reviewer', REPO, 'reviewer', PROJECT);
mkAgent('loops.merger', REPO, 'merger', PROJECT);
mkAgent('loops.librarian', REPO, 'librarian', PROJECT);

const noCatalogue = { checkModels: () => [] };
const verdict = { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } };
const verdictProof = [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }];
const merged = { merged_sha: { type: 'git_sha' } };
const mergedProof = [{ id: 'merged_sha', field: 'merged_sha' }];

// code → review → security (a second review) → merge.
const TWO_REVIEWS = createKanbanPipeline({
  id: 'two-reviews',
  name: 'Two reviews',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    { id: 'review', kind: 'review', role: 'review', output: verdict, proof: verdictProof, on: { pass: 'security', fail: 'code' } },
    { id: 'security', kind: 'review', role: 'review', output: verdict, proof: verdictProof, on: { pass: 'merge', fail: 'code' } },
    { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof },
  ],
}, null, noCatalogue).definition.id;

// The code step may be visited twice; the review allows more rounds than that.
const BUDGETED = createKanbanPipeline({
  id: 'budgeted',
  name: 'Budgeted',
  steps: [
    { id: 'code', kind: 'code', role: 'code', maxVisits: 2, on: { pass: 'review' } },
    { id: 'review', kind: 'review', role: 'review', maxIterations: 5, output: verdict, proof: verdictProof, on: { pass: 'merge', fail: 'code' } },
    { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof },
  ],
}, null, noCatalogue).definition.id;

// After each merge, another code round: a backward pass, bounded by the budget.
const POLISH = createKanbanPipeline({
  id: 'polish',
  name: 'Polish again',
  steps: [
    { id: 'code', kind: 'code', role: 'code', maxVisits: 2, on: { pass: 'review' } },
    { id: 'review', kind: 'review', role: 'review', output: verdict, proof: verdictProof, on: { pass: 'merge', fail: 'code' } },
    { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof, on: { pass: 'code' } },
  ],
}, null, noCatalogue).definition.id;

// Two code steps in a row on the same branch, then a review and the merge.
const CODE_TWICE = createKanbanPipeline({
  id: 'code-twice',
  name: 'Code, then polish',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'polish' } },
    { id: 'polish', kind: 'code', role: 'code', on: { pass: 'review' } },
    { id: 'review', kind: 'review', role: 'review', output: verdict, proof: verdictProof, on: { pass: 'merge', fail: 'code' } },
    { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof },
  ],
}, null, noCatalogue).definition.id;

// A refused first review hands the work to a second opinion, which may merge.
const SECOND_OPINION = createKanbanPipeline({
  id: 'second-opinion',
  name: 'Second opinion',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    { id: 'review', kind: 'review', role: 'review', output: verdict, proof: verdictProof, on: { pass: 'merge', fail: 'second' } },
    { id: 'second', kind: 'review', role: 'review', output: verdict, proof: verdictProof, on: { pass: 'merge', fail: 'code' } },
    { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof },
  ],
}, null, noCatalogue).definition.id;

// review → security (once) → back to review, then forward to security again.
const REENTRY = createKanbanPipeline({
  id: 'reentry',
  name: 'Security once',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    { id: 'review', kind: 'review', role: 'review', output: verdict, proof: verdictProof, on: { pass: 'security', fail: 'code' } },
    { id: 'security', kind: 'review', role: 'review', maxVisits: 1, output: verdict, proof: verdictProof, on: { pass: 'merge', fail: 'review' } },
    { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof },
  ],
}, null, noCatalogue).definition.id;

// The merge documents itself twice: a doc, then release notes.
const TWO_DOCS = createKanbanPipeline({
  id: 'two-docs',
  name: 'Doc and notes',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'merge' } },
    { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof, on: { pass: 'doc' } },
    { id: 'doc', kind: 'doc', role: 'doc', on: { pass: 'notes' } },
    { id: 'notes', kind: 'doc', role: 'doc' },
  ],
}, null, noCatalogue).definition.id;

// The code step runs once; a refused review has nowhere left to go.
const ONE_ROUND_DOC = createKanbanPipeline({
  id: 'one-round-doc',
  name: 'One round, then a doc',
  steps: [
    { id: 'code', kind: 'code', role: 'code', maxVisits: 1, on: { pass: 'review' } },
    { id: 'review', kind: 'review', role: 'review', output: verdict, proof: verdictProof, on: { pass: 'merge', fail: 'code' } },
    { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof, on: { pass: 'doc' } },
    { id: 'doc', kind: 'doc', role: 'doc' },
  ],
}, null, noCatalogue).definition.id;

// The doc step is the terminal step: it releases the chain's dependents.
const DOC_TERMINAL = createKanbanPipeline({
  id: 'doc-terminal',
  name: 'Code, then its doc',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'doc' } },
    { id: 'doc', kind: 'doc', role: 'doc', terminal: true },
  ],
}, null, noCatalogue).definition.id;

// A doc on the way to the terminal merge.
const DOC_THEN_MERGE = createKanbanPipeline({
  id: 'doc-then-merge',
  name: 'Document, then merge',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'doc' } },
    { id: 'doc', kind: 'doc', role: 'doc', on: { pass: 'merge' } },
    { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof },
  ],
}, null, noCatalogue).definition.id;

// Two merges in a loop with no code or review in it: the terminal merge's
// rounds bound it, well before either visit budget.
const MERGE_LOOP = createKanbanPipeline({
  id: 'merge-loop',
  name: 'Stage, then land',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'stage' } },
    { id: 'stage', kind: 'merge', role: 'merge', maxVisits: 5, output: merged, proof: mergedProof, on: { pass: 'land' } },
    { id: 'land', kind: 'merge', role: 'merge', terminal: true, maxIterations: 2, maxVisits: 5, output: merged, proof: mergedProof, on: { pass: 'stage' } },
  ],
}, null, noCatalogue).definition.id;

// setup → polish → review, with polish written last: polish leads back to the
// review, a refused review forward to polish. Polish allows more visits than
// rounds: its round bound must stop the loop first.
const BACK_TO_REVIEW = createKanbanPipeline({
  id: 'back-to-review',
  name: 'Polish until reviewed',
  steps: [
    { id: 'setup', kind: 'code', role: 'code', on: { pass: 'polish' } },
    { id: 'review', kind: 'review', role: 'review', maxVisits: 5, output: verdict, proof: verdictProof, on: { pass: 'merge', fail: 'polish' } },
    { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof },
    { id: 'polish', kind: 'code', role: 'code', maxIterations: 2, maxVisits: 5, on: { pass: 'review' } },
  ],
}, null, noCatalogue).definition.id;

const app = express();
app.use((_req, res, next) => { res.setHeader('connection', 'close'); next(); });
app.use(express.json());
app.use(createDaemonAuthMiddleware({ token: 'free-graph-test', required: true }));
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const stopChain = startTaskChain();
after(() => { stopChain(); server.close(); });

const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

type CloseBody = { comment: string; merged_sha?: string; output?: unknown };

/** Closes DONE as an agent does, asserts it was accepted, waits for its chain.
 *  The task ran a mission, as a dispatched one does (a doc follows only that). */
async function close(id: string, body: CloseBody): Promise<TaskRow> {
  assertCanStart(id);
  if (!dbApi.getTask(id)?.mission_id) {
    const missionId = randomUUID();
    dbApi.createMission(missionId, dbApi.getTask(id)!.agent_name, 'exec');
    dbApi.assignTaskMission(id, missionId);
  }
  const r = await fetch(`${api}/api/tasks/close`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer free-graph-test' },
    body: JSON.stringify({ id, outcome: 'done', ...body }),
  });
  assert.equal(r.status, 200, `close of ${id} refused: ${await r.text()}`);
  const end = Date.now() + 10_000;
  while (dbApi.getTask(id)?.chain_ran !== CHAIN_DONE && Date.now() < end) await settle(20);
  const task = dbApi.getTask(id)!;
  assert.equal(task.chain_ran, CHAIN_DONE, `chain of ${id} finished`);
  return task;
}

/** A root code task on its own worktree, started: its chain froze the pipeline. */
function mkCode(title: string, pipeline: string, integrationMode: string | null = null): { id: string; wt: string; branch: string } {
  const id = randomUUID();
  dbApi.createTask(id, title, 'loops.coder', {
    type: 'code', description: `Brief of ${title}.`, project: PROJECT, pipeline, baseBranch: 'main', integrationMode,
  });
  const branch = `timon/task/${id}`;
  const wt = join(WT_ROOT, id);
  git(REPO, 'worktree', 'add', '-q', '-b', branch, wt, 'main');
  dbApi.setTaskWorktree(id, wt, branch, 'main');
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'loops.coder', title);
  dbApi.assignTaskMission(id, missionId);
  assert.equal(dbApi.getChainPipeline(id)?.pipeline_id, pipeline, 'the root froze its pipeline');
  return { id, wt, branch };
}

function commitWork(wt: string, label: string): void {
  writeFileSync(join(wt, `${label.replace(/\W+/g, '-')}.txt`), `${label} ${randomUUID()}\n`);
  git(wt, 'add', '-A');
  git(wt, 'commit', '-qm', `work: ${label}`);
}

function landOnMain(branch: string): string {
  const wt = join(WT_ROOT, `merge-${randomUUID()}`);
  git(REPO, 'worktree', 'add', '-q', '--detach', wt, 'main');
  git(wt, 'merge', '-q', '--no-ff', '-m', 'merge: integrate the task branch into main', branch);
  git(wt, 'push', '-q', '.', 'HEAD:refs/heads/main');
  return git(REPO, 'rev-parse', 'main');
}

const only = (rows: TaskRow[], label: string): TaskRow => {
  assert.equal(rows.length, 1, `exactly one ${label}`);
  return rows[0]!;
};

test('two reviews in a part: each task records its step, and the second review follows the first', async () => {
  const code = mkCode('Add the payments', TWO_REVIEWS);
  commitWork(code.wt, 'payments');
  await close(code.id, { comment: 'payments added' });

  const first = only(childrenOf(code.id, 'review'), 'first review');
  assert.equal(first.chain_step_id, 'review');
  await close(first.id, { comment: 'fine', output: { verdict: 'pass' } });

  const second = only(childrenOf(first.id, 'review'), 'second review');
  assert.equal(second.chain_step_id, 'security', 'a review after a review: its own step');
  assert.equal(second.verification_root_id, code.id);
  assert.match(second.description ?? '', /the review step before this one, task \[/);
  assert.equal(childrenOf(first.id, 'merge').length, 0, 'the first review does not merge');

  await close(second.id, { comment: 'secure', output: { verdict: 'pass' } });
  const merge = only(childrenOf(second.id, 'merge'), 'merge');
  assert.equal(merge.chain_step_id, 'merge');
  const done = await close(merge.id, { comment: 'merged', merged_sha: landOnMain(code.branch) });
  assert.equal(done.status, 'DONE');
  assert.equal(dbApi.getTask(code.id)?.status, 'DONE', 'the chain ended without a block');
});

test('a refused second review loops to the code step, and the next round reviews again from the first', async () => {
  const code = mkCode('Add the refunds', TWO_REVIEWS);
  commitWork(code.wt, 'refunds');
  await close(code.id, { comment: 'refunds added' });
  const first = only(childrenOf(code.id, 'review'), 'first review');
  await close(first.id, { comment: 'fine', output: { verdict: 'pass' } });
  const second = only(childrenOf(first.id, 'review'), 'second review');
  await close(second.id, { comment: 'unsafe', output: { verdict: 'changes_requested' } });

  const round = only(childrenOf(second.id, 'code'), 'code round 2');
  assert.equal(round.chain_step_id, 'code');
  assert.equal(round.iteration, 2);
  commitWork(code.wt, 'refunds 2');
  await close(round.id, { comment: 'made safe' });
  const again = only(childrenOf(round.id, 'review'), 'review round 2');
  assert.equal(again.chain_step_id, 'review', 'the code step leads to the first review again');
});

test('a loop past the visit budget of the step it leads back to blocks the root, as the review cap does', async () => {
  const root = mkCode('Build the ledger', BUDGETED);
  commitWork(root.wt, 'ledger');
  await close(root.id, { comment: 'ledger built' });
  const first = only(childrenOf(root.id, 'review'), 'review 1');
  await close(first.id, { comment: 'not yet', output: { verdict: 'changes_requested' } });
  const round = only(childrenOf(first.id, 'code'), 'code round 2');
  commitWork(root.wt, 'ledger 2');
  await close(round.id, { comment: 'reworked' });
  const second = only(childrenOf(round.id, 'review'), 'review 2');
  await close(second.id, { comment: 'still not', output: { verdict: 'changes_requested' } });

  // The review allows 5 rounds, but the code step was visited twice already.
  assert.equal(childrenOf(second.id, 'code').length, 0, 'no third code round');
  const blocked = dbApi.getTask(root.id)!;
  assert.equal(blocked.status, 'BLOCKED');
  const message = decodeDaemonMessage(blocked.blocked_reason_code);
  assert.equal(message?.code, 'verification_cap_reached');
  assert.equal(message?.params.max, 2);
  // The hold the pilot meets if it requeues the last code round.
  assert.ok(chainCapHold(dbApi.getTask(round.id)!));
});

test('a backward pass from the merge starts another code round, then stops at the code step\'s budget', async () => {
  const root = mkCode('Polish the docs site', POLISH);
  commitWork(root.wt, 'site');
  await close(root.id, { comment: 'site built' });
  const review = only(childrenOf(root.id, 'review'), 'review 1');
  await close(review.id, { comment: 'ok', output: { verdict: 'pass' } });
  const merge = only(childrenOf(review.id, 'merge'), 'merge 1');
  await close(merge.id, { comment: 'merged', merged_sha: landOnMain(root.branch) });

  const round = only(childrenOf(merge.id, 'code'), 'code round after the merge');
  assert.equal(round.chain_step_id, 'code');
  assert.equal(round.iteration, 2, 'a loop counts one more round');
  assert.equal(round.worktree_path, root.wt, 'on the same branch and worktree');

  commitWork(root.wt, 'site 2');
  await close(round.id, { comment: 'polished' });
  const review2 = only(childrenOf(round.id, 'review'), 'review 2');
  await close(review2.id, { comment: 'ok', output: { verdict: 'pass' } });
  const merge2 = only(childrenOf(review2.id, 'merge'), 'merge 2');
  await close(merge2.id, { comment: 'merged again', merged_sha: landOnMain(root.branch) });

  assert.equal(childrenOf(merge2.id, 'code').length, 0, 'the code step\'s budget (2) is spent');
  const blocked = dbApi.getTask(root.id)!;
  assert.equal(blocked.status, 'BLOCKED');
  assert.deepEqual(decodeDaemonMessage(blocked.blocked_reason_code), {
    code: 'chain_loop_bound_reached', params: { step: 'code', max: 2, bound: 'visits', taskId: merge2.id },
  });
  const hold = chainCapHold(dbApi.getTask(round.id)!);
  assert.equal(hold?.code.code, 'chain_loop_bound_reached');
});

/** The dispatcher's own gate on a task the chain created: may it start now? */
const startable = (task: TaskRow): boolean => taskDepsGate(dbApi.getTask(task.id)!).ok;

/** A task created by hand that depends on `rootId`, outside its chain. */
function dependentOf(rootId: string): TaskRow {
  const id = randomUUID();
  dbApi.createTask(id, 'Uses the work', 'loops.coder', { type: 'code', description: 'Next part.', project: PROJECT, deps: [rootId], baseBranch: 'main' });
  return dbApi.getTask(id)!;
}

test('code → code: the second code step passes the dispatcher gate, a dependent outside waits for the merge', async () => {
  const root = mkCode('Draft the invoices', CODE_TWICE);
  const outside = dependentOf(root.id);
  commitWork(root.wt, 'invoices');
  await close(root.id, { comment: 'drafted' });

  const polish = only(childrenOf(root.id, 'code').filter((t) => t.id !== outside.id), 'polish step');
  assert.equal(polish.chain_step_id, 'polish');
  assert.equal(polish.worktree_path, root.wt, 'on the same branch and worktree');
  assert.equal(startable(polish), true, 'the chain goes on: no wait for its own terminal step');
  assert.equal(startable(outside), false, 'a dependent outside the chain still waits');

  commitWork(root.wt, 'invoices polished');
  await close(polish.id, { comment: 'polished' });
  const review = only(childrenOf(polish.id, 'review'), 'review');
  assert.equal(startable(review), true);
  await close(review.id, { comment: 'ok', output: { verdict: 'pass' } });
  const merge = only(childrenOf(review.id, 'merge'), 'merge');
  assert.equal(startable(merge), true);
  assert.equal(startable(outside), false);
  await close(merge.id, { comment: 'merged', merged_sha: landOnMain(root.branch) });
  assert.equal(startable(outside), true, 'the terminal step released the dependent');
});

test('a refused review, then a second review that passes: the merge it leads to passes the dispatcher gate', async () => {
  const root = mkCode('Rework the cart', SECOND_OPINION);
  commitWork(root.wt, 'cart');
  await close(root.id, { comment: 'cart reworked' });
  const first = only(childrenOf(root.id, 'review'), 'first review');
  await close(first.id, { comment: 'not convinced', output: { verdict: 'changes_requested' } });

  const second = only(childrenOf(first.id, 'review'), 'second opinion');
  assert.equal(second.chain_step_id, 'second');
  assert.equal(childrenOf(first.id, 'code').length, 0, 'the refusal goes to the second review, not to a repair');
  assert.equal(startable(second), true);
  await close(second.id, { comment: 'fine by me', output: { verdict: 'pass' } });

  const merge = only(childrenOf(second.id, 'merge'), 'merge');
  assert.equal(merge.chain_step_id, 'merge');
  assert.deepEqual(taskDepsGate(dbApi.getTask(merge.id)!), { ok: true }, 'the first review is behind it, not beside it');
});

test('a forward arrow re-entering a step is bounded by its visit budget', async () => {
  const root = mkCode('Harden the login', REENTRY);
  commitWork(root.wt, 'login');
  await close(root.id, { comment: 'login hardened' });
  const review1 = only(childrenOf(root.id, 'review'), 'review 1');
  await close(review1.id, { comment: 'ok', output: { verdict: 'pass' } });
  const security = only(childrenOf(review1.id, 'review'), 'security 1');
  assert.equal(security.chain_step_id, 'security');
  await close(security.id, { comment: 'look again', output: { verdict: 'changes_requested' } });
  const review2 = only(childrenOf(security.id, 'review'), 'review 2');
  assert.equal(review2.chain_step_id, 'review');
  await close(review2.id, { comment: 'ok again', output: { verdict: 'pass' } });

  assert.equal(childrenOf(review2.id, 'review').length, 0, 'security may run once');
  const blocked = dbApi.getTask(root.id)!;
  assert.equal(blocked.status, 'BLOCKED');
  assert.deepEqual(decodeDaemonMessage(blocked.blocked_reason_code), {
    code: 'chain_loop_bound_reached', params: { step: 'security', max: 1, bound: 'visits', taskId: review2.id },
  });
});

test('a replay after the next step was created charges no second visit', async () => {
  const root = mkCode('Polish the blog', POLISH);
  commitWork(root.wt, 'blog');
  await close(root.id, { comment: 'blog built' });
  const review = only(childrenOf(root.id, 'review'), 'review 1');
  await close(review.id, { comment: 'ok', output: { verdict: 'pass' } });
  const merge = only(childrenOf(review.id, 'merge'), 'merge 1');
  await close(merge.id, { comment: 'merged', merged_sha: landOnMain(root.branch) });
  // The round after the merge is the code step's last visit (2).
  only(childrenOf(merge.id, 'code'), 'code round 2');

  // The chain of the merge runs again (a restart, the catch-up sweep).
  const again = dbApi.getTask(merge.id)!;
  await runVerificationChain(again);
  await maybeCreateDocTask(again);
  assert.equal(childrenOf(merge.id, 'code').length, 1, 'no second round');
  assert.equal(dbApi.getTask(root.id)!.status, 'DONE', 'the replay did not take the existing round for a third visit');
});

test('two doc steps in a row: each doc follows the transition that leads to it', async () => {
  const root = mkCode('Ship the export', TWO_DOCS);
  commitWork(root.wt, 'export');
  await close(root.id, { comment: 'export shipped' });
  assert.equal(childrenOf(root.id, 'doc').length, 0, 'the code step leads to the merge, not to a doc');
  const merge = only(childrenOf(root.id, 'merge'), 'merge');
  await close(merge.id, { comment: 'merged', merged_sha: landOnMain(root.branch) });

  const doc = only(childrenOf(merge.id, 'doc'), 'doc');
  assert.equal(doc.chain_step_id, 'doc');
  assert.equal(doc.agent_name, 'loops.librarian');
  assert.equal(startable(doc), true);
  await close(doc.id, { comment: 'documented' });

  const notes = only(childrenOf(doc.id, 'doc'), 'release notes');
  assert.equal(notes.chain_step_id, 'notes');
  assert.equal(startable(notes), true);
  await close(notes.id, { comment: 'notes written' });
  assert.equal(childrenOf(notes.id, 'doc').length, 0, 'the last doc leads nowhere');
});

test('a step whose transition does not lead to a doc gets none, even when it ends the chain\'s run', async () => {
  const root = mkCode('Tidy the settings', ONE_ROUND_DOC);
  commitWork(root.wt, 'settings');
  await close(root.id, { comment: 'tidied' });
  const review = only(childrenOf(root.id, 'review'), 'review');
  await close(review.id, { comment: 'no', output: { verdict: 'changes_requested' } });

  // Its fail leads back to the code step, past its budget: the root is handed
  // to the pilot, and the review that stopped there is not documented.
  assert.equal(dbApi.getTask(root.id)!.status, 'BLOCKED');
  assert.equal(childrenOf(review.id, 'code').length, 0);
  assert.equal(childrenOf(review.id, 'doc').length, 0, 'the doc step is reached from the merge only');
});

test('a terminal doc step: created although a dependent waits, it holds the dependent until it is DONE', async () => {
  const root = mkCode('Write the guide', DOC_TERMINAL);
  const outside = dependentOf(root.id);
  commitWork(root.wt, 'guide');
  await close(root.id, { comment: 'guide written' });

  // The dependent outside waits for the doc: the doc must not wait for it.
  const doc = only(childrenOf(root.id, 'doc'), 'terminal doc');
  assert.equal(doc.chain_step_id, 'doc');
  assert.equal(startable(doc), true, 'the doc is the chain going on');
  assert.equal(startable(outside), false, 'the terminal step is not reached yet');

  await close(doc.id, { comment: 'documented' });
  assert.equal(startable(outside), true, 'the terminal doc released the dependent');
});

test('a doc on the way to the terminal merge is created though a dependent waits, and the merge follows it', async () => {
  const root = mkCode('Describe the API', DOC_THEN_MERGE);
  const outside = dependentOf(root.id);
  commitWork(root.wt, 'api');
  await close(root.id, { comment: 'api described' });

  const doc = only(childrenOf(root.id, 'doc'), 'doc');
  assert.equal(doc.chain_step_id, 'doc');
  assert.equal(startable(outside), false);
  await close(doc.id, { comment: 'documented' });

  const merge = only(childrenOf(doc.id, 'merge'), 'merge after the doc');
  assert.equal(merge.chain_step_id, 'merge');
  assert.equal(startable(merge), true);
  assert.equal(startable(outside), false, 'the doc is not the terminal step');
  await close(merge.id, { comment: 'merged', merged_sha: landOnMain(root.branch) });
  assert.equal(startable(outside), true);
});

test('the catch-up rule crosses an intermediate doc: a lost doc, then a lost merge after it, are recreated', async () => {
  const root = mkCode('Describe the webhooks', DOC_THEN_MERGE);
  const outside = dependentOf(root.id);
  commitWork(root.wt, 'webhooks');
  await close(root.id, { comment: 'webhooks described' });

  // The doc the code step leads to is lost (a crash between the close and its creation).
  dbApi.deleteTask(only(childrenOf(root.id, 'doc'), 'doc').id);
  await reconcileMissingUserSteps();
  const doc = only(childrenOf(root.id, 'doc'), 'doc recreated');
  assert.equal(doc.chain_step_id, 'doc');
  await reconcileMissingUserSteps();
  only(childrenOf(root.id, 'doc'), 'still one doc: the rule is idempotent');

  // The doc closes, and the merge it leads to is lost in turn.
  await close(doc.id, { comment: 'documented' });
  dbApi.deleteTask(only(childrenOf(doc.id, 'merge'), 'merge').id);
  await reconcileMissingUserSteps();
  const merge = only(childrenOf(doc.id, 'merge'), 'merge recreated after the doc');
  assert.equal(merge.chain_step_id, 'merge');
  await reconcileMissingUserSteps();
  only(childrenOf(doc.id, 'merge'), 'still one merge');

  assert.equal(startable(outside), false, 'the dependent waits for the terminal merge');
  await close(merge.id, { comment: 'merged', merged_sha: landOnMain(root.branch) });
  assert.equal(startable(outside), true, 'the terminal merge released the dependent');
});

test('a doc on the way to the terminal step does not wait for the work to land', async () => {
  // A chain landing through a pull request: nothing has landed, and the
  // landing waits for the terminal step, which is this doc.
  const root = mkCode('Explain the release', DOC_TERMINAL, 'pr');
  commitWork(root.wt, 'release');
  await close(root.id, { comment: 'release explained' });
  const doc = only(childrenOf(root.id, 'doc'), 'terminal doc');
  assert.equal(doc.chain_step_id, 'doc');
});

test('a doc past the terminal step keeps the guards of the documentation that ends a chain', async () => {
  const root = mkCode('Ship the import', TWO_DOCS);
  commitWork(root.wt, 'import');
  await close(root.id, { comment: 'import shipped' });
  const merge = only(childrenOf(root.id, 'merge'), 'merge');
  // A task created by hand after the merge: the merge is not the end any more.
  const next = randomUUID();
  dbApi.createTask(next, 'After the import', 'loops.coder', { type: 'code', description: 'Next.', project: PROJECT, deps: [merge.id], baseBranch: 'main' });
  await close(merge.id, { comment: 'merged', merged_sha: landOnMain(root.branch) });
  assert.equal(childrenOf(merge.id, 'doc').length, 0, 'documented after what depends on it, as always');
});

test('a loop of two merges counts its rounds: the terminal merge\'s bound stops it', async () => {
  const root = mkCode('Stage the theme', MERGE_LOOP);
  commitWork(root.wt, 'theme');
  await close(root.id, { comment: 'theme ready' });

  // Each merge integrates a commit of its own: one sha proves one merge.
  const integrate = (label: string): string => { commitWork(root.wt, label); return landOnMain(root.branch); };

  const stage1 = only(childrenOf(root.id, 'merge'), 'stage 1');
  assert.equal(stage1.chain_step_id, 'stage');
  assert.equal(stage1.iteration, 1);
  await close(stage1.id, { comment: 'staged', merged_sha: integrate('stage 1') });
  const land1 = only(childrenOf(stage1.id, 'merge'), 'land 1');
  assert.equal(land1.chain_step_id, 'land');
  assert.equal(land1.iteration, 1);
  await close(land1.id, { comment: 'landed', merged_sha: integrate('land 1') });

  const stage2 = only(childrenOf(land1.id, 'merge'), 'stage 2');
  assert.equal(stage2.chain_step_id, 'stage');
  assert.equal(stage2.iteration, 2, 'the loop back counts one more round on the merge itself');
  await close(stage2.id, { comment: 'staged again', merged_sha: integrate('stage 2') });
  const land2 = only(childrenOf(stage2.id, 'merge'), 'land 2');
  assert.equal(land2.iteration, 2);
  await close(land2.id, { comment: 'landed again', merged_sha: integrate('land 2') });

  // The terminal merge led back once already (maxIterations 2); each step was
  // visited twice of its five.
  assert.equal(childrenOf(land2.id, 'merge').length, 0, 'no third round');
  const blocked = dbApi.getTask(root.id)!;
  assert.equal(blocked.status, 'BLOCKED');
  assert.deepEqual(decodeDaemonMessage(blocked.blocked_reason_code), {
    code: 'chain_loop_bound_reached', params: { step: 'land', max: 2, bound: 'rounds', taskId: land2.id },
  });
});

test('a code step leading back to a review records the round on it: the code step\'s round bound stops the loop', async () => {
  const root = mkCode('Shape the onboarding', BACK_TO_REVIEW);
  commitWork(root.wt, 'onboarding');
  await close(root.id, { comment: 'set up' });

  const polish1 = only(childrenOf(root.id, 'code'), 'polish 1');
  assert.equal(polish1.chain_step_id, 'polish');
  assert.equal(polish1.iteration, 1);
  commitWork(root.wt, 'onboarding polish 1');
  await close(polish1.id, { comment: 'polished' });

  const review1 = only(childrenOf(polish1.id, 'review'), 'review 1');
  assert.equal(review1.chain_step_id, 'review');
  assert.equal(review1.iteration, 2, 'back to the review: one more round, recorded on it');
  await close(review1.id, { comment: 'not yet', output: { verdict: 'changes_requested' } });

  const polish2 = only(childrenOf(review1.id, 'code'), 'polish 2');
  assert.equal(polish2.chain_step_id, 'polish');
  assert.equal(polish2.iteration, 2, 'forward to polish: the review\'s round');
  commitWork(root.wt, 'onboarding polish 2');
  await close(polish2.id, { comment: 'polished again' });

  // Polish led back once already (maxIterations 2), well before any visit
  // budget (5): the rounds of the step that loops back stop it.
  assert.equal(childrenOf(polish2.id, 'review').length, 0, 'no third round');
  const blocked = dbApi.getTask(root.id)!;
  assert.equal(blocked.status, 'BLOCKED');
  assert.deepEqual(decodeDaemonMessage(blocked.blocked_reason_code), {
    code: 'chain_loop_bound_reached', params: { step: 'polish', max: 2, bound: 'rounds', taskId: polish2.id },
  });
  // The pilot meets the same hold as at the review cap if it requeues polish.
  assert.ok(chainCapHold(dbApi.getTask(polish2.id)!));
});

test('a chain frozen before the free graph documents its terminal merge, as it did', async () => {
  const LEGACY = createKanbanPipeline({
    id: 'legacy-doc',
    name: 'Legacy doc',
    steps: [
      { id: 'code', kind: 'code', role: 'code', on: { pass: 'merge' } },
      { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof },
    ],
  }, null, noCatalogue).definition;
  const root = mkCode('Archive the logs', LEGACY.id);
  // The copy as a version before the free graph froze it: a doc step no
  // transition leads to, which followed the end of the chain.
  const frozen = { ...LEGACY, steps: [...LEGACY.steps, { ...LEGACY.steps[0]!, id: 'doc', kind: 'doc', role: 'doc', on: {}, output: {} }] };
  db.prepare('UPDATE chain_pipelines SET definition = ? WHERE root_task_id = ?').run(JSON.stringify(frozen), root.id);
  const outside = dependentOf(root.id);

  commitWork(root.wt, 'logs');
  await close(root.id, { comment: 'logs archived' });
  const merge = only(childrenOf(root.id, 'merge'), 'merge');
  assert.equal(dbApi.chainDefinitionOf(dbApi.getTask(merge.id)!).source, 'frozen', 'the copy is still followed');
  assert.equal(startable(merge), true);
  await close(merge.id, { comment: 'merged', merged_sha: landOnMain(root.branch) });
  assert.equal(startable(outside), true, 'the terminal merge released the dependent');

  const doc = only(childrenOf(merge.id, 'doc'), 'doc after the terminal merge');
  assert.equal(doc.chain_step_id, 'doc');
  assert.equal(doc.agent_name, 'loops.librarian');
});

test('a built-in chain records its steps on the tasks the daemon creates', async () => {
  const code = mkCode('Fix the footer', 'full');
  commitWork(code.wt, 'footer');
  await close(code.id, { comment: 'footer fixed' });
  const review = only(childrenOf(code.id, 'review'), 'review');
  assert.equal(review.chain_step_id, 'review');
  await close(review.id, { comment: 'verdict: pass' });
  const merge = only(childrenOf(review.id, 'merge'), 'merge');
  assert.equal(merge.chain_step_id, 'merge');
});
