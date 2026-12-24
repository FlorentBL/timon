/**
 * Review steps of user pipelines, end to end on a throwaway TIMON_HOME and a
 * real git repository, the way `kanban-user-pipeline-scenarios.test.ts` runs
 * them:
 *
 *   - two code steps and two reviews: each review step counts its own rounds;
 *   - a `strict_agent` chain with two reviews and a person's step keeps the
 *     flag on every task it creates, and seeds no agent;
 *   - a review that cannot be created blocks the chain's root with the reason.
 *
 * `npm test -- src/kanban-review-rounds-scenarios.test.ts`
 */
import './test-home.js';
import '../tests/helpers/isolated-git.js';
import '../tests/helpers/no-load-gate.js';
import '../tests/helpers/paid-license.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { CHAIN_DONE, dbApi, type TaskRow } from './db.js';
import { writeRoles } from './projects.js';
import { startTaskChain } from './task-chain.js';
import { decodeDaemonMessage } from './daemon-message.js';
import { closeHumanStepWith } from './human-step.js';
import { createKanbanPipeline } from './kanban-pipelines.js';
import { agentDir } from './paths.js';
import { registerRoutes } from './plugins-bundled/kanban/routes.js';
import { createDaemonAuthMiddleware } from './plugins-bundled/http/auth.js';
import { createTestAccount } from '../tests/helpers/accounts.js';
import { assertCanStart, childrenOf, git, mkAgent } from '../tests/helpers/kanban-chain.js';
await import('../tests/helpers/claude-provider.js');

const REPO = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-rounds-')));
const WT_ROOT = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-rounds-wt-')));
git(REPO, 'init', '-q', '-b', 'main');
writeFileSync(join(REPO, 'README.md'), 'rounds\n');
git(REPO, 'add', '-A');
git(REPO, 'commit', '-qm', 'base');
git(REPO, 'checkout', '-q', '--detach');

writeRoles('duo', {
  review: { agent: 'duo.reviewer', backend: 'claude', model: 'sonnet' },
  merge: { agent: 'duo.merger', backend: 'claude', model: 'sonnet' },
});
mkAgent('duo.coder', REPO, 'coder', 'duo');
// Removed by the test that needs a chain with no resolvable reviewer.
mkAgent('duo.ghost', REPO, 'coder', 'duo');
// No project anywhere: no reviewer can be resolved for its tasks.
mkAgent('lost.coder', REPO, 'coder', null);
mkAgent('duo.reviewer', REPO, 'reviewer', 'duo');
mkAgent('duo.merger', REPO, 'merger', 'duo');

// Nobody holds `ops` here: a strict chain must not seed it.
mkAgent('solo.coder', REPO, 'coder', 'solo');
mkAgent('solo.reviewer', REPO, 'reviewer', 'solo');
mkAgent('solo.researcher', REPO, 'researcher', 'solo');
mkAgent('solo.merger', REPO, 'merger', 'solo');

const owner = createTestAccount(dbApi, { email: 'owner@example.test', name: 'Olivia Owner', passwordHash: 'x', isSuperadmin: false });

const noCatalogue = { checkModels: () => [] };
const verdict = { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } };
const verdictProof = [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }];
const MERGE = {
  id: 'merge', kind: 'merge', role: 'merge', terminal: true,
  output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }],
};
const review = (id: string, on: Record<string, string>): Record<string, unknown> => ({
  id, kind: 'review', role: 'review', maxIterations: 2, output: verdict, proof: verdictProof, on,
});

// code → review → code2 → review2 → merge.
const TWICE = createKanbanPipeline({
  id: 'twice', name: 'Two codes, two reviews',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    review('review', { pass: 'code2', fail: 'code' }),
    { id: 'code2', kind: 'code', role: 'code', on: { pass: 'review2' } },
    review('review2', { pass: 'merge', fail: 'code2' }),
    MERGE,
  ],
}, null, noCatalogue).definition.id;

// code → review → notes → review2 → sign-off (a person) → merge → record.
const GUARDED = createKanbanPipeline({
  id: 'guarded', name: 'Strict, two reviews and a person',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    review('review', { pass: 'notes', fail: 'code' }),
    { id: 'notes', agentType: 'research', repository: 'none', on: { pass: 'review2' } },
    review('review2', { pass: 'sign-off', fail: 'code' }),
    { id: 'sign-off', kind: 'human', on: { pass: 'merge' } },
    { ...MERGE, on: { pass: 'record' } },
    { id: 'record', kind: 'doc', role: 'chore' },
  ],
}, null, noCatalogue).definition.id;

// code → review → review2 → merge.
const DOUBLE = createKanbanPipeline({
  id: 'double', name: 'Reviewed twice',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    review('review', { pass: 'review2', fail: 'code' }),
    review('review2', { pass: 'merge', fail: 'code' }),
    MERGE,
  ],
}, null, noCatalogue).definition.id;

const app = express();
app.use((_req, res, next) => { res.setHeader('connection', 'close'); next(); });
app.use(express.json());
app.use(createDaemonAuthMiddleware({ token: 'rounds-test', required: true }));
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const stopChain = startTaskChain();
after(() => { stopChain(); server.close(); });

const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function chained(id: string): Promise<TaskRow> {
  const end = Date.now() + 10_000;
  while (dbApi.getTask(id)?.chain_ran !== CHAIN_DONE && Date.now() < end) await settle(20);
  const task = dbApi.getTask(id)!;
  assert.equal(task.chain_ran, CHAIN_DONE, `chain of ${id} finished`);
  return task;
}

function ranMission(taskId: string): void {
  const task = dbApi.getTask(taskId)!;
  if (task.mission_id) return;
  const missionId = randomUUID();
  dbApi.createMission(missionId, task.agent_name, task.title);
  dbApi.assignTaskMission(taskId, missionId);
}

/** Closes DONE as an agent does, asserts it was accepted, waits for its chain.
 *  `alreadyRunning`: it started before the scenario moved what it depends on,
 *  so its gate has nothing left to say. */
async function close(id: string, body: Record<string, unknown>, alreadyRunning = false): Promise<TaskRow> {
  if (!alreadyRunning) assertCanStart(id);
  ranMission(id);
  const r = await fetch(`${api}/api/tasks/close`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer rounds-test' },
    body: JSON.stringify({ id, outcome: 'done', ...body }),
  });
  assert.equal(r.status, 200, `close of ${id} refused: ${await r.text()}`);
  return chained(id);
}

const approve = (id: string): Promise<TaskRow> => close(id, { comment: 'fine', output: { verdict: 'pass' } });
const refuse = (id: string): Promise<TaskRow> => close(id, { comment: 'not yet', output: { verdict: 'changes_requested' } });

/** With no `project`, the task's project is whatever its agent's config says. */
function mkCode(
  title: string, pipeline: string, opts: { project: string | null; agent?: string; strict?: boolean },
): { id: string; wt: string; branch: string } {
  const id = randomUUID();
  const agent = opts.agent ?? `${opts.project}.coder`;
  dbApi.createTask(id, title, agent, {
    type: 'code', description: `Brief of ${title}.`, project: opts.project, pipeline, baseBranch: 'main',
    ownerUserId: owner.id, strictAgent: opts.strict === true,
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

test('the second review step starts at round 1, and its first refusal does not block the root', async () => {
  const root = mkCode('Add the basket', TWICE, { project: 'duo' });
  commitWork(root.wt, 'basket');
  await close(root.id, { comment: 'basket added' });
  const first = only(childrenOf(root.id, 'review'), 'review');
  await approve(first.id);

  const second = only(childrenOf(first.id, 'code'), 'code2');
  commitWork(root.wt, 'basket totals');
  await close(second.id, { comment: 'totals added' });
  const other = only(childrenOf(second.id, 'review'), 'review2');
  assert.equal(other.chain_step_id, 'review2');
  assert.equal(other.iteration, 1, 'the first review step\'s round does not count');

  await refuse(other.id);
  assert.notEqual(dbApi.getTask(root.id)?.status, 'BLOCKED');
  const repair = only(childrenOf(other.id, 'code'), 'code2 round 2');
  assert.equal(repair.iteration, 2);
  commitWork(root.wt, 'basket rounding');
  await close(repair.id, { comment: 'rounding fixed' });
  const again = only(childrenOf(repair.id, 'review'), 'review2 round 2');
  assert.equal(again.iteration, 2);
  await approve(again.id);
  only(childrenOf(again.id, 'merge'), 'merge');
});

test('a strict chain keeps the flag on every task it creates, and seeds no agent', async () => {
  const root = mkCode('Add the invoice', GUARDED, { project: 'solo', strict: true });
  const strict = (task: TaskRow, label: string): TaskRow => {
    assert.equal(task.strict_agent, 1, `${label} is strict`);
    return task;
  };
  commitWork(root.wt, 'invoice');
  await close(root.id, { comment: 'invoice added' });
  const first = strict(only(childrenOf(root.id, 'review'), 'review'), 'review');
  await approve(first.id);
  const notes = strict(only(childrenOf(first.id, 'chore'), 'notes'), 'notes');
  await close(notes.id, { comment: 'noted' });
  const second = strict(only(childrenOf(notes.id, 'review'), 'review2'), 'review2');
  assert.equal(second.agent_name, 'solo.reviewer');
  await approve(second.id);

  const signOff = strict(only(childrenOf(second.id, 'chore'), 'sign-off'), 'sign-off');
  const row = dbApi.humanStepOfTask(signOff.id)!;
  assert.deepEqual(closeHumanStepWith(row, owner.id, {}), { ok: true });
  await chained(signOff.id);

  const merge = strict(only(childrenOf(signOff.id, 'merge'), 'merge'), 'merge');
  await close(merge.id, { comment: 'merged', merged_sha: landOnMain(root.branch) });
  const doc = strict(only(childrenOf(merge.id, 'doc'), 'record'), 'record');
  assert.equal(doc.agent_name, 'solo.ops', 'named after the post nobody holds');
  assert.equal(existsSync(agentDir('solo.ops')), false, 'and not created');
});

test('a review with no finished code task to read blocks the root with the reason', async () => {
  const root = mkCode('Add the receipt', DOUBLE, { project: 'duo' });
  commitWork(root.wt, 'receipt');
  await close(root.id, { comment: 'receipt added' });
  const first = only(childrenOf(root.id, 'review'), 'review');
  assertCanStart(first.id);
  // Put back in the queue by hand while its review runs.
  dbApi.updateTaskStatus(root.id, 'PENDING', {});
  await close(first.id, { comment: 'fine', output: { verdict: 'pass' } }, true);

  assert.equal(childrenOf(first.id, 'review').length, 0);
  const blocked = dbApi.getTask(root.id)!;
  assert.equal(blocked.status, 'BLOCKED');
  const message = decodeDaemonMessage(blocked.blocked_reason_code);
  assert.equal(message?.code, 'chain_review_no_code');
  assert.deepEqual(message?.params, { step: 'review2', taskId: first.id });
});

test('a review with no reviewer to resolve blocks the root with the reason', async () => {
  const root = mkCode('Add the refund', DOUBLE, { project: null, agent: 'duo.ghost' });
  commitWork(root.wt, 'refund');
  await close(root.id, { comment: 'refund added' });
  const first = only(childrenOf(root.id, 'review'), 'review');
  // The code task's agent is gone: its project, hence its reviewer, is unknown.
  rmSync(agentDir('duo.ghost'), { recursive: true, force: true });
  await approve(first.id);

  assert.equal(childrenOf(first.id, 'review').length, 0);
  const blocked = dbApi.getTask(root.id)!;
  assert.equal(blocked.status, 'BLOCKED');
  assert.equal(decodeDaemonMessage(blocked.blocked_reason_code)?.code, 'chain_review_no_reviewer');
});

test('a first review with no reviewer to resolve blocks the root too', async () => {
  const root = mkCode('Add the voucher', DOUBLE, { project: null, agent: 'lost.coder' });
  commitWork(root.wt, 'voucher');
  await close(root.id, { comment: 'voucher added' });

  assert.equal(childrenOf(root.id, 'review').length, 0);
  const blocked = dbApi.getTask(root.id)!;
  assert.equal(blocked.status, 'BLOCKED');
  assert.deepEqual(decodeDaemonMessage(blocked.blocked_reason_code)?.params, { step: 'review', taskId: root.id });
});
