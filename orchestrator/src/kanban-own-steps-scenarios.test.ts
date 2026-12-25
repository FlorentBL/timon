/**
 * A chain never waits for itself: every step the daemon creates can start
 * when its turn comes, as the dispatcher judges it (`taskDepsGate`, asked of
 * each task before it closes, `assertCanStart`), while whatever depends on
 * the chain from outside keeps waiting for its terminal step.
 *
 *   - `double-regard-ux`: two reviews, a person, a merge, a doc. Straight
 *     through, then sent back by each review and by the person;
 *   - a review, doc or merge made by hand, on the root or on a step, waits;
 *     filling the chain's fields in the body of a create or an update does
 *     not make a task one of its steps;
 *   - a chain that goes on past a step a person sent back;
 *   - a merge requeued to repair the files it erased;
 *   - a merge or a doc of a chain whose job ends on a plugin's step.
 *
 * `npm test -- src/kanban-own-steps-scenarios.test.ts`
 */
import './test-home.js';
import '../tests/helpers/isolated-git.js';
import '../tests/helpers/no-load-gate.js';
import '../tests/helpers/paid-license.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { bus } from './bus.js';
import { CHAIN_DONE, dbApi, type TaskRow } from './db.js';
import { writeRoles } from './projects.js';
import { runTaskChain, startTaskChain } from './task-chain.js';
import { recordApprovalDecision } from './chain-approval-flow.js';
import { closeHumanStepWith } from './human-step.js';
import { createKanbanPipeline } from './kanban-pipelines.js';
import { registerPluginStepKind } from './kanban-step-registry.js';
import { startMergeIntegrityCheck } from './merge-integrity.js';
import { advancePluginJob } from './plugin-job-steps.js';
import { pluginJobOf } from './plugin-job-state.js';
import { taskDepsGate } from './task-deps-gate.js';
import { registerRoutes } from './plugins-bundled/kanban/routes.js';
import { createDaemonAuthMiddleware } from './plugins-bundled/http/auth.js';
import { createTestAccount } from '../tests/helpers/accounts.js';
import { assertCanStart, childrenOf, git, mkAgent } from '../tests/helpers/kanban-chain.js';
await import('../tests/helpers/claude-provider.js');

const PROJECT = 'regard';
const REPO = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-own-steps-')));
const WT_ROOT = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-own-steps-wt-')));
git(REPO, 'init', '-q', '-b', 'main');
writeFileSync(join(REPO, 'README.md'), 'regard\n');
git(REPO, 'add', '-A');
git(REPO, 'commit', '-qm', 'base');
git(REPO, 'checkout', '-q', '--detach');

dbApi.upsertProject(PROJECT, { cwd: REPO });
writeRoles(PROJECT, {
  review: { agent: 'regard.reviewer', backend: 'claude', model: 'sonnet' },
  merge: { agent: 'regard.merger', backend: 'claude', model: 'sonnet' },
});
mkAgent('regard.coder', REPO, 'coder', PROJECT);
mkAgent('regard.reviewer', REPO, 'reviewer', PROJECT);
mkAgent('regard.merger', REPO, 'merger', PROJECT);
mkAgent('regard.librarian', REPO, 'librarian', PROJECT);

const owner = createTestAccount(dbApi, { email: 'owner@example.test', name: 'Olivia Owner', passwordHash: 'x', isSuperadmin: false });

const noCatalogue = { checkModels: () => [] };
const verdict = { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } };
const verdictProof = [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }];
const merged = { merged_sha: { type: 'git_sha' } };
const mergedProof = [{ id: 'merged_sha', field: 'merged_sha' }];
const review = (id: string, on: Record<string, string>): Record<string, unknown> => ({
  id, kind: 'review', role: 'review', output: verdict, proof: verdictProof, on,
});
const UX = {
  id: 'ux', kind: 'human', output: { decision: { type: 'enum', values: ['ok', 'redo'] } },
  proof: [{ id: 'review_verdict', field: 'decision', equals: 'ok' }], on: { pass: 'merge', fail: 'code' },
};
const MERGE = { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof };

// code → security → review → ux (a person) → merge → doc.
const DOUBLE_REGARD_UX = createKanbanPipeline({
  id: 'double-regard-ux', name: 'Two reviews, then a person',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'security' } },
    review('security', { pass: 'review', fail: 'code' }),
    review('review', { pass: 'ux', fail: 'code' }),
    UX,
    { ...MERGE, on: { pass: 'doc' } },
    { id: 'doc', kind: 'doc', role: 'doc' },
  ],
}, null, noCatalogue).definition.id;

// The same, with a person who may ask for the second review again.
const UX_TO_REVIEW = createKanbanPipeline({
  id: 'ux-to-review', name: 'A person asks for another review',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    review('review', { pass: 'ux', fail: 'code' }),
    { ...UX, on: { pass: 'merge', fail: 'review' } },
    MERGE,
  ],
}, null, noCatalogue).definition.id;

// A code step a person approves; sent back, it goes through one more review.
const SENT_BACK = createKanbanPipeline({
  id: 'sent-back', name: 'Sent back to a review',
  steps: [
    { id: 'code', kind: 'code', role: 'code', proof: [{ id: 'approved_by_human' }], on: { pass: 'review', fail: 'security' } },
    review('security', { pass: 'review', fail: 'code' }),
    review('review', { pass: 'merge', fail: 'code' }),
    MERGE,
  ],
}, null, noCatalogue).definition.id;

const app = express();
app.use((_req, res, next) => { res.setHeader('connection', 'close'); next(); });
app.use(express.json());
app.use(createDaemonAuthMiddleware({ token: 'own-steps-test', required: true }));
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const stopChain = startTaskChain();
const stopIntegrity = startMergeIntegrityCheck();
after(() => { stopChain(); stopIntegrity(); server.close(); });

const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(done: () => boolean, label: string): Promise<void> {
  const end = Date.now() + 10_000;
  while (!done() && Date.now() < end) await settle(20);
  assert.ok(done(), label);
}

async function chained(id: string): Promise<TaskRow> {
  await until(() => dbApi.getTask(id)?.chain_ran === CHAIN_DONE, `chain of ${id} finished`);
  return dbApi.getTask(id)!;
}

async function call(method: 'POST' | 'PUT', path: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const r = await fetch(`${api}${path}`, {
    method,
    headers: { 'content-type': 'application/json', Authorization: 'Bearer own-steps-test' },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json() as Record<string, unknown> };
}

function ranMission(taskId: string): string {
  const task = dbApi.getTask(taskId)!;
  if (task.mission_id) return task.mission_id;
  const missionId = randomUUID();
  dbApi.createMission(missionId, task.agent_name, task.title);
  dbApi.assignTaskMission(taskId, missionId);
  return missionId;
}

/** Closes DONE as an agent does, once its own gate lets it start. */
async function close(id: string, body: Record<string, unknown>): Promise<TaskRow> {
  assertCanStart(id);
  ranMission(id);
  const r = await call('POST', '/api/tasks/close', { id, outcome: 'done', ...body });
  assert.equal(r.status, 200, `close of ${id} refused: ${JSON.stringify(r.json)}`);
  return chained(id);
}

const approve = (id: string): Promise<TaskRow> => close(id, { comment: 'fine', output: { verdict: 'pass' } });
const refuse = (id: string): Promise<TaskRow> => close(id, { comment: 'not yet', output: { verdict: 'changes_requested' } });

/** The person answers the step that waits for them. */
async function answer(id: string, decision: 'ok' | 'redo'): Promise<TaskRow> {
  assert.deepEqual(closeHumanStepWith(dbApi.humanStepOfTask(id)!, owner.id, { decision }), { ok: true });
  return chained(id);
}

function mkCode(title: string, pipeline: string): { id: string; wt: string; branch: string } {
  const id = randomUUID();
  dbApi.createTask(id, title, 'regard.coder', {
    type: 'code', description: `Brief of ${title}.`, project: PROJECT, pipeline, baseBranch: 'main', ownerUserId: owner.id,
  });
  const branch = `timon/task/${id}`;
  const wt = join(WT_ROOT, id);
  git(REPO, 'worktree', 'add', '-q', '-b', branch, wt, 'main');
  dbApi.setTaskWorktree(id, wt, branch, 'main');
  ranMission(id);
  return { id, wt, branch };
}

function commitWork(wt: string, label: string): void {
  writeFileSync(join(wt, `${label.replace(/\W+/g, '-')}.txt`), `${label} ${randomUUID()}\n`);
  git(wt, 'add', '-A');
  git(wt, 'commit', '-qm', `work: ${label}`);
}

/** Merges `branch` into main; `erase`: a file the merge takes away on the way. */
function landOnMain(branch: string, erase?: string): string {
  const wt = join(WT_ROOT, `merge-${randomUUID()}`);
  git(REPO, 'worktree', 'add', '-q', '--detach', wt, 'main');
  git(wt, 'merge', '-q', '--no-ff', '--no-commit', branch);
  if (erase) git(wt, 'rm', '-q', erase);
  git(wt, 'commit', '-qm', 'merge: integrate the task branch into main');
  git(wt, 'push', '-q', '.', 'HEAD:refs/heads/main');
  return git(REPO, 'rev-parse', 'main');
}

const only = (rows: TaskRow[], label: string): TaskRow => {
  assert.equal(rows.length, 1, `exactly one ${label}`);
  return rows[0]!;
};

const startable = (id: string): boolean => taskDepsGate(dbApi.getTask(id)!).ok;

/** A task of `type` made by hand after `dep`. */
function outsider(dep: string, type: TaskRow['type']): string {
  const id = randomUUID();
  dbApi.createTask(id, `${type} after ${dep}`, 'regard.coder', { type, project: PROJECT, deps: [dep], ownerUserId: owner.id });
  return id;
}

/** Closes a code round of `double-regard-ux` with work, up to its first review. */
async function toSecurity(root: { wt: string }, codeId: string, label: string): Promise<TaskRow> {
  commitWork(root.wt, label);
  await close(codeId, { comment: `${label} done` });
  const security = only(childrenOf(codeId, 'review').filter((t) => t.chain_step_id === 'security'), 'security review');
  return security;
}

/** From the security review to the person, both reviews passing. */
async function toPerson(security: TaskRow): Promise<TaskRow> {
  await approve(security.id);
  const second = only(childrenOf(security.id, 'review'), 'second review');
  assert.equal(second.chain_step_id, 'review');
  await approve(second.id);
  const ux = only(childrenOf(second.id, 'chore'), 'person\'s step');
  assert.equal(ux.chain_step_id, 'ux');
  return ux;
}

/** From the person's agreement to the end of the chain. */
async function toEnd(root: { id: string; branch: string }, ux: TaskRow): Promise<void> {
  const outside = outsider(root.id, 'code');
  await answer(ux.id, 'ok');
  const merge = only(childrenOf(ux.id, 'merge'), 'merge');
  assert.equal(merge.chain_step_id, 'merge');
  assert.equal(startable(outside), false, 'a dependent outside waits for the merge');
  await close(merge.id, { comment: 'merged', merged_sha: landOnMain(root.branch) });
  assert.equal(startable(outside), true, 'the merge released it');
  const doc = only(childrenOf(merge.id, 'doc'), 'doc');
  assert.equal(doc.chain_step_id, 'doc');
  await close(doc.id, { comment: 'documented' });
  assert.equal(dbApi.getTask(root.id)?.status, 'DONE', 'the chain ended without a block');
}

test('double-regard-ux, straight through: each step can start, the second review first', async () => {
  const root = mkCode('Add the inbox', DOUBLE_REGARD_UX);
  const security = await toSecurity(root, root.id, 'inbox');
  const logged: string[] = [];
  const real = console.log;
  console.log = (...args: unknown[]) => { logged.push(args.join(' ')); real(...args); };
  try { await approve(security.id); } finally { console.log = real; }
  const second = only(childrenOf(security.id, 'review'), 'second review');
  assert.ok(logged.some((l) => l.includes(`review ${security.id} passed → review ${second.id}`)), 'the log says it passed, not that it was sent back');
  assert.deepEqual(taskDepsGate(dbApi.getTask(second.id)!), { ok: true }, 'it does not wait for itself');
  await approve(second.id);
  await toEnd(root, only(childrenOf(second.id, 'chore'), 'person\'s step'));
});

test('double-regard-ux, refused by security: the next round goes to the end', async () => {
  const root = mkCode('Add the outbox', DOUBLE_REGARD_UX);
  const security = await toSecurity(root, root.id, 'outbox');
  await refuse(security.id);
  const round = only(childrenOf(security.id, 'code'), 'code round 2');
  await toEnd(root, await toPerson(await toSecurity(root, round.id, 'outbox, safer')));
});

test('double-regard-ux, refused by the second review: the next round goes to the end', async () => {
  const root = mkCode('Add the drafts', DOUBLE_REGARD_UX);
  const security = await toSecurity(root, root.id, 'drafts');
  await approve(security.id);
  const second = only(childrenOf(security.id, 'review'), 'second review');
  await refuse(second.id);
  const round = only(childrenOf(second.id, 'code'), 'code round 2');
  await toEnd(root, await toPerson(await toSecurity(root, round.id, 'drafts, clearer')));
});

test('double-regard-ux, refused by the person: the next round goes to the end', async () => {
  const root = mkCode('Add the folders', DOUBLE_REGARD_UX);
  const ux = await toPerson(await toSecurity(root, root.id, 'folders'));
  await answer(ux.id, 'redo');
  const round = only(childrenOf(ux.id, 'code'), 'code round 2');
  await toEnd(root, await toPerson(await toSecurity(root, round.id, 'folders, simpler')));
});

test('a person who sends the work back to a review: that review can start', async () => {
  const root = mkCode('Add the labels', UX_TO_REVIEW);
  commitWork(root.wt, 'labels');
  await close(root.id, { comment: 'labels done' });
  const first = only(childrenOf(root.id, 'review'), 'review');
  await approve(first.id);
  const ux = only(childrenOf(first.id, 'chore'), 'person\'s step');
  await answer(ux.id, 'redo');
  const again = only(childrenOf(ux.id, 'review'), 'review again');
  await approve(again.id);
  const second = only(childrenOf(again.id, 'chore'), 'person\'s step again');
  await answer(second.id, 'ok');
  await close(only(childrenOf(second.id, 'merge'), 'merge').id, { comment: 'merged', merged_sha: landOnMain(root.branch) });
});

test('a review, doc, merge or code made by hand waits for the terminal step, on the root as on a step', async () => {
  const root = mkCode('Add the search', DOUBLE_REGARD_UX);
  const security = await toSecurity(root, root.id, 'search');
  const beside = (['review', 'doc', 'merge', 'code'] as const).map((type) => ({ type, id: outsider(root.id, type) }));
  await approve(security.id);
  const second = only(childrenOf(security.id, 'review').filter((t) => t.chain_step_id), 'second review');
  beside.push(...(['review', 'merge'] as const).map((type) => ({ type, id: outsider(security.id, type) })));
  assert.equal(startable(second.id), true);
  for (const { type, id } of beside) assert.equal(startable(id), false, `a ${type} made by hand is held`);

  // Two chains side by side: the step of one is an outsider to the other.
  const other = mkCode('Add the replies', DOUBLE_REGARD_UX);
  const theirs = await toSecurity(other, other.id, 'replies');
  assert.equal(startable(theirs.id), true);
  dbApi.updateTask(theirs.id, { deps: [other.id, root.id] });
  assert.equal(startable(theirs.id), false, 'a step of another chain waits for this one');
});

test('the chain\'s fields in a create or an update body make no task a step of the chain', async () => {
  const root = mkCode('Add the export', DOUBLE_REGARD_UX);
  const security = await toSecurity(root, root.id, 'export');
  await approve(security.id);
  const claims = {
    chain_step_id: 'review', chainStepId: 'review',
    parent_task_id: security.id, parentTaskId: security.id,
    verification_root_id: root.id, verificationRootId: root.id, iteration: 1,
  };
  for (const type of ['review', 'doc', 'merge', 'code']) {
    const plain = { title: `${type} by hand`, agent_name: 'regard.reviewer', project: PROJECT, type, deps: [root.id, security.id] };
    const created = await call('POST', '/api/tasks', { ...plain, ...claims });
    // Refused as unknown fields, or created without them: never a step.
    let id = String((created.json.task as { id?: string } | undefined)?.id ?? created.json.id ?? '');
    if (created.status !== 201) {
      const accepted = await call('POST', '/api/tasks', plain);
      assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
      id = String((accepted.json.task as { id?: string } | undefined)?.id ?? accepted.json.id);
    }
    await call('PUT', `/api/tasks/${id}`, claims);
    const row = dbApi.getTask(id)!;
    assert.deepEqual([row.chain_step_id ?? null, row.parent_task_id, row.verification_root_id], [null, null, null], type);
    assert.equal(startable(id), false, `the ${type} still waits`);
  }
});

test('a code step sent back to a review: the review after that one can start too', async () => {
  const root = mkCode('Add the billing', SENT_BACK);
  commitWork(root.wt, 'billing');
  await close(root.id, { comment: 'billing done' });
  assert.equal(recordApprovalDecision(dbApi.chainApprovalOfTask(root.id)!, 'changes_requested', owner.id, 'Check the rounding.'), true);
  await runTaskChain(root.id);
  const security = only(childrenOf(root.id, 'review'), 'security review');
  assert.equal(security.chain_step_id, 'security');
  const beside = outsider(root.id, 'review');
  await approve(security.id);
  const second = only(childrenOf(security.id, 'review'), 'second review');
  assert.equal(second.chain_step_id, 'review');
  assert.equal(startable(beside), false, 'a review made by hand on the step sent back is held');
  await approve(second.id);
  await close(only(childrenOf(second.id, 'merge'), 'merge').id, { comment: 'merged', merged_sha: landOnMain(root.branch) });
});

test('a merge requeued to repair the files it erased is still the chain\'s merge', async () => {
  const root = mkCode('Add the archive', DOUBLE_REGARD_UX);
  const ux = await toPerson(await toSecurity(root, root.id, 'archive'));
  await answer(ux.id, 'ok');
  const merge = only(childrenOf(ux.id, 'merge'), 'merge');
  // The merge takes away a file the branch never touched.
  await close(merge.id, { comment: 'merged', merged_sha: landOnMain(root.branch, 'README.md') });
  const missionId = dbApi.getTask(merge.id)!.mission_id!;
  dbApi.setMissionLineage(missionId, { taskId: merge.id });
  bus.publish({ kind: 'mission_complete', missionId, status: 'completed', exitCode: 0 });
  await until(() => dbApi.getTask(merge.id)?.status === 'PENDING', 'requeued for repair');
  assert.deepEqual(taskDepsGate(dbApi.getTask(merge.id)!), { ok: true }, 'the repair can start');
  assert.equal(dbApi.chainDefinitionOf(dbApi.getTask(merge.id)!).rootId, root.id, 'and stays in its chain');
});

test('a chain whose job ends on a plugin\'s step: its merge and its doc run before that step', async () => {
  registerPluginStepKind('acme-notes', '1.0.0', {
    id: 'post_summary', label: 'Post a summary', scope: 'job', outputFields: { posted: { type: 'boolean' } },
  }, async () => ({ outcome: 'pass', output: { posted: true } }));
  const pipeline = createKanbanPipeline({
    id: 'announced', name: 'Merged, then announced',
    steps: [
      { id: 'code', kind: 'code', role: 'code', on: { pass: 'doc' } },
      { id: 'doc', kind: 'doc', role: 'doc', on: { pass: 'merge' } },
      MERGE,
      { id: 'summary', kind: 'acme-notes:post_summary', scope: 'job', output: { posted: { type: 'boolean' } } },
    ],
  }, null, noCatalogue).definition.id;
  const root = mkCode('Add the news', pipeline);
  const outside = outsider(root.id, 'code');
  commitWork(root.wt, 'news');
  await close(root.id, { comment: 'news done' });
  const doc = only(childrenOf(root.id, 'doc'), 'doc');
  await close(doc.id, { comment: 'documented' });
  const merge = only(childrenOf(doc.id, 'merge'), 'merge');
  await close(merge.id, { comment: 'merged', merged_sha: landOnMain(root.branch) });
  assert.equal(startable(outside), false, 'a dependent outside waits for the plugin\'s step');
  assert.equal(await advancePluginJob(pluginJobOf(dbApi.getTask(root.id)!)), 'passed');
  assert.equal(startable(outside), true);
});
