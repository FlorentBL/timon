/**
 * A merge of a user pipeline reaches its own chain's code whatever step comes
 * before it: a person's, an agent's, a documentation step, or a repair round.
 * Its only dependency then carries no branch and no TO DO idea, so reading the
 * direct dependencies lost the merge guard's source and left the idea open.
 *
 * End to end on a throwaway TIMON_HOME and a real git repository: agents close
 * through `POST /api/tasks/close`, the post-close chain runs on `task_done`, a
 * person answers their step through `/api/kanban/human-steps`.
 *
 * `npm test -- src/kanban-merge-after-step-scenarios.test.ts`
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
import { CHAIN_DONE, dbApi, type TaskRow } from './db.js';
import { writeRoles } from './projects.js';
import { startTaskChain } from './task-chain.js';
import { createKanbanPipeline } from './kanban-pipelines.js';
import { openPersonEntry } from './dispatcher.js';
import { chainSettled } from './worktree-gc.js';
import { registerRoutes } from './plugins-bundled/kanban/routes.js';
import { registerHumanStepRoutes } from './plugins-bundled/kanban/human-step-routes.js';
import { createDaemonAuthMiddleware } from './plugins-bundled/http/auth.js';
import type { RequestAuth } from './users/identity.js';
import { createTestAccount } from '../tests/helpers/accounts.js';
import { assertCanStart, childrenOf, git, mkAgent } from '../tests/helpers/kanban-chain.js';
await import('../tests/helpers/claude-provider.js');

const PROJECT = 'verger';
const REPO = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-merge-after-')));
const WT_ROOT = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-merge-after-wt-')));
git(REPO, 'init', '-q', '-b', 'main');
writeFileSync(join(REPO, 'README.md'), 'verger\n');
git(REPO, 'add', '-A');
git(REPO, 'commit', '-qm', 'base');
git(REPO, 'checkout', '-q', '--detach');
dbApi.upsertProject(PROJECT, { cwd: REPO });

writeRoles(PROJECT, {
  review: { agent: 'verger.reviewer', backend: 'claude', model: 'sonnet' },
  merge: { agent: 'verger.merger', backend: 'claude', model: 'sonnet' },
});
mkAgent('verger.coder', REPO, 'coder', PROJECT);
mkAgent('verger.reviewer', REPO, 'reviewer', PROJECT);
mkAgent('verger.merger', REPO, 'merger', PROJECT);
mkAgent('verger.librarian', REPO, 'librarian', PROJECT);
mkAgent('verger.checker', REPO, 'research', PROJECT);

// A superadmin: the system pipelines below are then theirs to start a chain on.
const owner = createTestAccount(dbApi, { email: 'owner@example.test', name: 'Olivia Owner', passwordHash: 'x', isSuperadmin: true });

const noCatalogue = { checkModels: () => [] };
const proofOfMerge = { output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }] };
const MERGE = { id: 'merge', kind: 'merge', role: 'merge', terminal: true, ...proofOfMerge };
const DOC = { id: 'doc', kind: 'doc', role: 'doc' };
const reviewStep = {
  id: 'review', kind: 'review', role: 'review',
  output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
  proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
};
const signOff = (extra: Record<string, unknown>): Record<string, unknown> => ({
  id: 'sign-off', kind: 'human', instructions: 'Read the change and decide.',
  output: { decision: { type: 'enum', values: ['ok', 'redo'] } },
  proof: [{ id: 'review_verdict', field: 'decision', equals: 'ok' }], ...extra,
});
const code = (next: string): Record<string, unknown> => ({ id: 'code', kind: 'code', role: 'code', on: { pass: next } });

const pipeline = (id: string, steps: unknown[]): string =>
  createKanbanPipeline({ id, name: id, steps }, null, noCatalogue).definition.id;

// code → review → person → merge → doc.
const DOUBLE_LOOK = pipeline('double-look', [
  code('review'), { ...reviewStep, on: { pass: 'sign-off', fail: 'code' } },
  signOff({ on: { pass: 'merge', fail: 'code' } }), { ...MERGE, on: { pass: 'doc' } }, DOC,
]);
// code → an agent's step → merge.
const CHECKED = pipeline('checked', [
  code('check'), { id: 'check', agentType: 'research', repository: 'none', on: { pass: 'merge' } }, MERGE,
]);
// code → doc → merge.
const NOTED = pipeline('noted', [code('notes'), { id: 'notes', kind: 'doc', role: 'doc', on: { pass: 'merge' } }, MERGE]);
// code → person, who ends the chain: nothing merges.
const UNMERGED = pipeline('unmerged', [code('sign-off'), signOff({ terminal: true, on: { fail: 'code' } })]);
// person → code → merge.
const BRIEFED = pipeline('briefed', [
  { id: 'brief', kind: 'human', output: { scope: { type: 'markdown' } }, on: { pass: 'code' } }, code('merge'), MERGE,
]);
// person → person: no code at all.
const PAPERWORK = pipeline('paperwork', [
  { id: 'brief', kind: 'human', output: { scope: { type: 'markdown' } }, on: { pass: 'seal' } },
  { id: 'seal', kind: 'human', terminal: true },
]);

const agentApp = express();
agentApp.use((_req, res, next) => { res.setHeader('connection', 'close'); next(); });
agentApp.use(express.json());
agentApp.use(createDaemonAuthMiddleware({ token: 'merge-after-test', required: true }));
registerRoutes(agentApp);
const agentServer = agentApp.listen(0, '127.0.0.1');
await once(agentServer, 'listening');
const agentApi = `http://127.0.0.1:${(agentServer.address() as AddressInfo).port}`;

const peopleApp = express();
peopleApp.use((_req, res, next) => { res.setHeader('connection', 'close'); next(); });
peopleApp.use(express.json());
peopleApp.use((req, _res, next) => {
  req.auth = { kind: 'session', user: owner, isSuperadmin: false } satisfies RequestAuth;
  next();
});
registerHumanStepRoutes(peopleApp);
registerRoutes(peopleApp);
const peopleServer = peopleApp.listen(0, '127.0.0.1');
await once(peopleServer, 'listening');
const peopleApi = `http://127.0.0.1:${(peopleServer.address() as AddressInfo).port}`;

const stopChain = startTaskChain();
after(() => { stopChain(); agentServer.close(); peopleServer.close(); });

/** Every warning of the daemon, to assert the merge guard verified the merge. */
const warnings: string[] = [];
const warn = console.warn;
console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')); warn(...args); };
after(() => { console.warn = warn; });

const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function chained(id: string): Promise<TaskRow> {
  const end = Date.now() + 10_000;
  while (dbApi.getTask(id)?.chain_ran !== CHAIN_DONE && Date.now() < end) await settle(20);
  const task = dbApi.getTask(id)!;
  assert.equal(task.chain_ran, CHAIN_DONE, `chain of ${id} finished`);
  return task;
}

function ranMission(taskId: string): void {
  if (dbApi.getTask(taskId)?.mission_id) return;
  const missionId = `mission-${taskId}`;
  dbApi.createMission(missionId, dbApi.getTask(taskId)!.agent_name, 'exec', { channel: 'dispatcher' });
  dbApi.assignTaskMission(taskId, missionId);
}

function agentClose(id: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${agentApi}/api/tasks/close`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer merge-after-test' },
    body: JSON.stringify({ id, outcome: 'done', ...body }),
  });
}

async function close(id: string, body: Record<string, unknown>): Promise<TaskRow> {
  assertCanStart(id);
  ranMission(id);
  const r = await agentClose(id, body);
  assert.equal(r.status, 200, `close of ${id} refused: ${await r.text()}`);
  return chained(id);
}

const only = (rows: TaskRow[], label: string): TaskRow => {
  assert.equal(rows.length, 1, `exactly one ${label}`);
  return rows[0]!;
};

/** The task standing for step `stepId` in the chain of `rootId`, the latest one. */
function stepTask(rootId: string, stepId: string): TaskRow {
  const found = dbApi.listChainSteps(rootId).filter((t) => t.chain_step_id === stepId);
  assert.ok(found.length > 0, `the chain has a ${stepId} task`);
  return found[found.length - 1]!;
}

async function answer(taskId: string, output: Record<string, unknown>): Promise<TaskRow> {
  const stepId = dbApi.humanStepOfTask(taskId)!.id;
  const r = await fetch(`${peopleApi}/api/kanban/human-steps/${stepId}/close`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ output }),
  });
  assert.equal(r.status, 200, await r.text());
  return chained(taskId);
}

function idea(): number {
  return dbApi.insertProjectTodo({ text: `idea ${randomUUID()}`, ownerUserId: owner.id }).id;
}

const progressOf = (todoId: number): string | null => dbApi.getProjectTodo(todoId)!.progress;
const isDone = (todoId: number): boolean => dbApi.getProjectTodo(todoId)!.status === 'done';

function worktree(taskId: string): string {
  const branch = `timon/task/${taskId}`;
  const wt = join(WT_ROOT, taskId);
  git(REPO, 'worktree', 'add', '-q', '-b', branch, wt, 'main');
  dbApi.setTaskWorktree(taskId, wt, branch, 'main');
  return wt;
}

function createRoot(type: 'code' | 'chore', pipelineId: string, todoId?: number): string {
  const id = randomUUID();
  dbApi.createTask(id, `Grow ${id.slice(0, 6)}`, 'verger.coder', {
    type, description: 'Grow it.', project: PROJECT, pipeline: pipelineId, baseBranch: 'main', ownerUserId: owner.id,
  });
  if (todoId) dbApi.setTaskTodoId(id, todoId);
  return id;
}

/** A code task (root or repair) commits in its worktree and closes. */
async function codeClose(taskId: string): Promise<string> {
  const current = dbApi.getTask(taskId)!;
  const wt = current.worktree_path ?? worktree(taskId);
  const label = randomUUID();
  writeFileSync(join(wt, `${label}.txt`), `${label}\n`);
  git(wt, 'add', '-A');
  git(wt, 'commit', '-qm', `work ${label}`);
  ranMission(taskId);
  await close(taskId, { comment: `grew ${taskId}` });
  return dbApi.getTask(taskId)!.branch_name!;
}

async function codeRoot(pipelineId: string, todoId?: number): Promise<{ id: string; branch: string }> {
  const id = createRoot('code', pipelineId, todoId);
  return { id, branch: await codeClose(id) };
}

/** Merges `branch` into main as a merger does, and returns main's new sha. */
function integrate(branch: string): string {
  git(REPO, 'checkout', '-q', 'main');
  git(REPO, 'merge', '-q', '--no-ff', '-m', `merge: integrate ${randomUUID()}`, branch);
  const sha = git(REPO, 'rev-parse', 'HEAD');
  git(REPO, 'checkout', '-q', '--detach');
  return sha;
}

/** Closes the chain's merge after a real merge: the guard must have verified it. */
async function land(rootId: string, branch: string): Promise<TaskRow> {
  const merge = stepTask(rootId, 'merge');
  const closed = await close(merge.id, { comment: 'merged', merged_sha: integrate(branch) });
  assert.equal(closed.status, 'DONE');
  assert.deepEqual(warnings.filter((w) => w.includes(merge.id) && w.includes('not fully verified')), []);
  return closed;
}

/** A merge closed on a new commit of main that leaves the chain's branch out. */
async function refusedOutside(rootId: string, branch: string): Promise<void> {
  const merge = stepTask(rootId, 'merge');
  ranMission(merge.id);
  git(REPO, 'checkout', '-q', 'main');
  git(REPO, 'commit', '-qm', `unrelated ${randomUUID()}`, '--allow-empty');
  const sha = git(REPO, 'rev-parse', 'HEAD');
  git(REPO, 'checkout', '-q', '--detach');
  const r = await agentClose(merge.id, { comment: 'merged', merged_sha: sha });
  const body = await r.text();
  assert.notEqual(r.status, 200, `a merge without its branch is refused: ${body}`);
  assert.ok(body.includes(branch), `the refusal names the branch: ${body}`);
  assert.notEqual(dbApi.getTask(merge.id)?.status, 'DONE');
}

async function toSignOff(todoId?: number): Promise<{ id: string; branch: string }> {
  const root = await codeRoot(DOUBLE_LOOK, todoId);
  await close(stepTask(root.id, 'review').id, { comment: 'fine', output: { verdict: 'pass' } });
  return root;
}

test('after a person\'s step, the merge proves the code branch, closes the idea and its doc quotes the code', async () => {
  const todo = idea();
  const root = await toSignOff(todo);
  await answer(stepTask(root.id, 'sign-off').id, { decision: 'ok' });
  assert.equal(isDone(todo), false, 'signed off is not merged');
  await refusedOutside(root.id, root.branch);
  await land(root.id, root.branch);
  assert.equal(isDone(todo), true);
  const doc = stepTask(root.id, 'doc');
  assert.match(doc.description ?? '', /What the coder reported/);
  assert.match(doc.description ?? '', /\*\*Commits\*\*/);
});

test('after a repair round, the merge proves the same branch and closes the idea', async () => {
  const todo = idea();
  const root = await toSignOff(todo);
  await answer(stepTask(root.id, 'sign-off').id, { decision: 'redo' });
  const repair = stepTask(root.id, 'code');
  assert.notEqual(repair.id, root.id);
  await codeClose(repair.id);
  await close(stepTask(root.id, 'review').id, { comment: 'better', output: { verdict: 'pass' } });
  await answer(stepTask(root.id, 'sign-off').id, { decision: 'ok' });
  await refusedOutside(root.id, root.branch);
  await land(root.id, root.branch);
  assert.equal(isDone(todo), true);
});

test('after an agent\'s step, the merge proves the code branch and closes the idea', async () => {
  const todo = idea();
  const root = await codeRoot(CHECKED, todo);
  await close(stepTask(root.id, 'check').id, { comment: 'checked' });
  await refusedOutside(root.id, root.branch);
  await land(root.id, root.branch);
  assert.equal(isDone(todo), true);
});

test('after a doc step, the merge proves the code branch, counts for its idea and settles the chain', async () => {
  const todo = idea();
  const first = await codeRoot(NOTED, todo);
  const second = await codeRoot(CHECKED, todo);
  await close(stepTask(first.id, 'notes').id, { comment: 'noted' });
  await refusedOutside(first.id, first.branch);
  await land(first.id, first.branch);
  assert.equal(progressOf(todo), 'partial', 'the other chain of the idea has not landed');
  assert.equal(chainSettled(dbApi.getTask(first.id)!), true, 'the worktree cleanup sees the merge');
  const board = await (await fetch(`${peopleApi}/api/tasks`)).json() as { tasks: { id: string; awaiting_merge?: boolean }[] };
  assert.equal(board.tasks.find((t) => t.id === first.id)?.awaiting_merge, undefined);
  await close(stepTask(second.id, 'check').id, { comment: 'checked' });
  await land(second.id, second.branch);
  assert.equal(isDone(todo), true, 'the merge behind the doc step counts as landed');
});

test('a dependency on another job neither becomes a source of the merge nor closes that job\'s idea', async () => {
  const [mine, theirs] = [idea(), idea()];
  const other = await codeRoot(CHECKED, theirs);
  const root = await toSignOff(mine);
  await answer(stepTask(root.id, 'sign-off').id, { decision: 'ok' });
  const merge = stepTask(root.id, 'merge');
  dbApi.updateTask(merge.id, { deps: [other.id, ...JSON.parse(merge.deps) as string[]] });
  await land(root.id, root.branch);
  assert.equal(isDone(mine), true);
  assert.equal(isDone(theirs), false, 'the other job has not landed');
});

test('a chain that starts on a person\'s step closes its idea at its merge, never at its first step', async () => {
  const todo = idea();
  const id = createRoot('chore', BRIEFED, todo);
  assert.equal(openPersonEntry(dbApi.getTask(id)!), true);
  await answer(id, { scope: 'the pears' });
  assert.equal(isDone(todo), false, 'no code is written yet');
  assert.equal(progressOf(todo), 'todo');
  const branch = await codeClose(only(childrenOf(id, 'code'), 'code step').id);
  await refusedOutside(id, branch);
  await land(id, branch);
  assert.equal(isDone(todo), true);
});

test('an unmerged chain still counts against its idea while another one lands', async () => {
  const todo = idea();
  const id = createRoot('chore', BRIEFED, todo);
  assert.equal(openPersonEntry(dbApi.getTask(id)!), true);
  await answer(id, { scope: 'the plums' });
  const other = await codeRoot(CHECKED, todo);
  await close(stepTask(other.id, 'check').id, { comment: 'checked' });
  await land(other.id, other.branch);
  assert.equal(isDone(todo), false);
  assert.equal(progressOf(todo), 'partial');
});

test('a chain with no merge step closes its idea on its terminal step only once its work is in the base', async () => {
  const waiting = idea();
  const left = await codeRoot(UNMERGED, waiting);
  await answer(stepTask(left.id, 'sign-off').id, { decision: 'ok' });
  assert.equal(isDone(waiting), false, 'nothing merged the branch');

  const todo = idea();
  const root = await codeRoot(UNMERGED, todo);
  integrate(root.branch);
  assert.equal(isDone(todo), false, 'the person has not signed off');
  await answer(stepTask(root.id, 'sign-off').id, { decision: 'ok' });
  assert.equal(isDone(todo), true);
});

test('a chain with no code closes its idea on its terminal step', async () => {
  const todo = idea();
  const id = createRoot('chore', PAPERWORK, todo);
  assert.equal(openPersonEntry(dbApi.getTask(id)!), true);
  await answer(id, { scope: 'the deed' });
  assert.equal(isDone(todo), false);
  await answer(stepTask(id, 'seal').id, {});
  assert.equal(isDone(todo), true);
});
