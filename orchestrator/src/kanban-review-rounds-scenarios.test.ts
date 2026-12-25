/**
 * Review steps of user pipelines, end to end on a throwaway TIMON_HOME and a
 * real git repository, the way `kanban-user-pipeline-scenarios.test.ts` runs
 * them:
 *
 *   - two code steps and two reviews: each review step counts its own rounds;
 *   - a `strict_agent` chain with two reviews and a person's step keeps the
 *     flag on every task it creates, and seeds no agent;
 *   - a review that cannot be created blocks the chain's root with the reason;
 *   - `maxIterations` counts the times a step itself sent the work back: a
 *     review, a person's step, an agent's step and an approval each block the
 *     chain at their own limit, whatever round the chain reached;
 *   - a merge counts its own repairs, whatever round it was created in;
 *   - a chain the former rule stopped goes on once a person lifts the block.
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
import { CHAIN_DONE, db, dbApi, type TaskRow } from './db.js';
import { writeRoles } from './projects.js';
import { bus } from './bus.js';
import { recordApprovalDecision } from './chain-approval-flow.js';
import { startMergeIntegrityCheck } from './merge-integrity.js';
import { runTaskChain, startTaskChain } from './task-chain.js';
import { chainCapHold, reconcileMissingUserSteps, reviewReachesCap } from './verification-loop.js';
import { daemonMessage, decodeDaemonMessage } from './daemon-message.js';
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
// The other files are there for a merge to erase.
for (const file of ['README.md', 'one.txt', 'two.txt', 'three.txt']) writeFileSync(join(REPO, file), 'rounds\n');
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
mkAgent('duo.researcher', REPO, 'researcher', 'duo');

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

// code → security → review → ux (a person) → merge: each of the three may send
// the work back once, its second time blocks the chain.
const REGARD = createKanbanPipeline({
  id: 'regard', name: 'Two reviews, then a person',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'security' } },
    review('security', { pass: 'review', fail: 'code' }),
    review('review', { pass: 'ux', fail: 'code' }),
    {
      id: 'ux', kind: 'human', maxIterations: 2, output: { decision: { type: 'enum', values: ['ok', 'redo'] } },
      proof: [{ id: 'review_verdict', field: 'decision', equals: 'ok' }], on: { pass: 'merge', fail: 'code' },
    },
    MERGE,
  ],
}, null, noCatalogue).definition.id;

// code → review → audit (an agent that decides) → sealed (approved) → merge.
const SEALED = createKanbanPipeline({
  id: 'sealed', name: 'An agent decides, a person approves',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    review('review', { pass: 'audit', fail: 'code' }),
    {
      id: 'audit', agentType: 'research', repository: 'none', maxIterations: 2,
      output: { call: { type: 'enum', values: ['ship', 'redo'] } },
      passWhen: { rule: 'decision', field: 'call', passing: ['ship'] }, on: { pass: 'sealed', fail: 'code' },
    },
    { ...review('sealed', { pass: 'merge', fail: 'code' }), proof: [...verdictProof, { id: 'approved_by_human' }] },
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
const stopIntegrity = startMergeIntegrityCheck();
after(() => { stopChain(); stopIntegrity(); server.close(); });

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

// ── A step counts its own rounds ─────────────────────────────────────────

type Root = { id: string; wt: string; branch: string };

/** The one task that follows `id` in its chain, standing for `step`. */
const follows = (id: string, type: TaskRow['type'], step: string): TaskRow =>
  only(childrenOf(id, type).filter((t) => t.chain_step_id === step && t.parent_task_id === id), step);

async function answer(id: string, decision: 'ok' | 'redo'): Promise<void> {
  assert.deepEqual(closeHumanStepWith(dbApi.humanStepOfTask(id)!, owner.id, { decision }), { ok: true });
  await chained(id);
}

/** Closes a code round of `regard` with work; returns its security review. */
async function coded(root: Root, codeId: string, label: string): Promise<TaskRow> {
  commitWork(root.wt, label);
  await close(codeId, { comment: `${label} done` });
  return follows(codeId, 'review', 'security');
}

/** The code round a step sent the work back to, at `round` of the chain. */
function repairOf(root: Root, id: string, round: number): TaskRow {
  assert.notEqual(dbApi.getTask(root.id)?.status, 'BLOCKED', `round ${round}: the chain is not blocked`);
  const repair = follows(id, 'code', 'code');
  assert.equal(repair.iteration, round, 'the chain numbers its rounds on');
  return repair;
}

function blockedAt(root: Root, after: string, step: string, max: number): void {
  assert.equal(childrenOf(after, 'code').length, 0, 'no further round');
  const blocked = dbApi.getTask(root.id)!;
  assert.equal(blocked.status, 'BLOCKED');
  const params = decodeDaemonMessage(blocked.blocked_reason_code)?.params;
  assert.deepEqual([params?.step, params?.max, params?.bound], [step, max, 'rounds'], blocked.blocked_reason ?? '');
  assert.match(blocked.blocked_reason ?? '', new RegExp(`Step ${step} sent the work back ${max} times`));
}

const passSecurity = async (security: TaskRow): Promise<TaskRow> => {
  await approve(security.id);
  return follows(security.id, 'review', 'review');
};
const passReview = async (second: TaskRow): Promise<TaskRow> => {
  await approve(second.id);
  return follows(second.id, 'chore', 'ux');
};

/** Both reviews sent the work back once: the person's step opens at round 3. */
async function bothLooped(root: Root): Promise<TaskRow> {
  const first = await coded(root, root.id, 'first');
  await refuse(first.id);
  const second = await passSecurity(await coded(root, repairOf(root, first.id, 2).id, 'safer'));
  await refuse(second.id);
  return passReview(await passSecurity(await coded(root, repairOf(root, second.id, 3).id, 'clearer')));
}

test('a first review that looped takes no round from the second one', async () => {
  const root = mkCode('Add the shelf', REGARD, { project: 'duo' });
  const security = await coded(root, root.id, 'shelf');
  await refuse(security.id);
  const review1 = await passSecurity(await coded(root, repairOf(root, security.id, 2).id, 'shelf, safer'));
  assert.equal(review1.iteration, 2);
  await refuse(review1.id);
  assert.equal(reviewReachesCap(dbApi.getTask(review1.id)!), null, 'the pilot is not told of a cap');

  const review2 = await passSecurity(await coded(root, repairOf(root, review1.id, 3).id, 'shelf, clearer'));
  await refuse(review2.id);
  blockedAt(root, review2.id, 'review', 2);
  assert.equal(reviewReachesCap(dbApi.getTask(review2.id)!)?.max, 2);
  assert.ok(chainCapHold(dbApi.getTask(root.id)!), 'and the root is not replayed');
});

test('a step that passes counts no round: only what it sent back does', async () => {
  const root = mkCode('Add the drawer', REGARD, { project: 'duo' });
  const review1 = await passSecurity(await coded(root, root.id, 'drawer'));
  await refuse(review1.id);
  const ux = await passReview(await passSecurity(await coded(root, repairOf(root, review1.id, 2).id, 'drawer 2')));
  await answer(ux.id, 'redo');
  // Third run of security, the first time it refuses.
  const security = await coded(root, repairOf(root, ux.id, 3).id, 'drawer 3');
  await refuse(security.id);
  const again = await coded(root, repairOf(root, security.id, 4).id, 'drawer 4');
  await refuse(again.id);
  blockedAt(root, again.id, 'security', 2);
});

test('a person refuses after two reviews that looped: a new round, then the limit is theirs', async () => {
  const root = mkCode('Add the cabinet', REGARD, { project: 'duo' });
  const ux = await bothLooped(root);
  assert.equal(ux.iteration, 3);
  await answer(ux.id, 'redo');
  const again = await passReview(await passSecurity(await coded(root, repairOf(root, ux.id, 4).id, 'cabinet 4')));
  await answer(again.id, 'redo');
  blockedAt(root, again.id, 'ux', 2);
});

test('an agent that decides and an approval each keep their own count', async () => {
  const root = mkCode('Add the wardrobe', SEALED, { project: 'duo' });
  const sendBack = async (sealed: TaskRow): Promise<void> => {
    await approve(sealed.id);
    assert.equal(recordApprovalDecision(dbApi.chainApprovalOfTask(sealed.id)!, 'changes_requested', owner.id, 'Wider.'), true);
    await runTaskChain(sealed.id);
  };
  const toAudit = async (codeId: string, label: string): Promise<TaskRow> => {
    commitWork(root.wt, label);
    await close(codeId, { comment: `${label} done` });
    const first = follows(codeId, 'review', 'review');
    await approve(first.id);
    return follows(first.id, 'chore', 'audit');
  };
  const toSealed = async (audit: TaskRow): Promise<TaskRow> => {
    await close(audit.id, { comment: 'ship it', output: { call: 'ship' } });
    return follows(audit.id, 'review', 'sealed');
  };
  commitWork(root.wt, 'wardrobe');
  await close(root.id, { comment: 'wardrobe done' });
  const first = follows(root.id, 'review', 'review');
  await refuse(first.id);
  const audit = await toAudit(repairOf(root, first.id, 2).id, 'wardrobe 2');
  await close(audit.id, { comment: 'again', output: { call: 'redo' } });
  const sealed = await toSealed(await toAudit(repairOf(root, audit.id, 3).id, 'wardrobe 3'));
  await sendBack(sealed);
  const again = await toSealed(await toAudit(repairOf(root, sealed.id, 4).id, 'wardrobe 4'));
  await sendBack(again);
  blockedAt(root, again.id, 'sealed', 2);
});

test('an agent that decides blocks the chain at its own limit', async () => {
  const root = mkCode('Add the mirror', SEALED, { project: 'duo' });
  let codeId = root.id;
  for (const round of [1, 2]) {
    commitWork(root.wt, `mirror ${round}`);
    await close(codeId, { comment: 'done' });
    const first = follows(codeId, 'review', 'review');
    await approve(first.id);
    const audit = follows(first.id, 'chore', 'audit');
    await close(audit.id, { comment: 'again', output: { call: 'redo' } });
    if (round === 2) blockedAt(root, audit.id, 'audit', 2);
    else codeId = repairOf(root, audit.id, 2).id;
  }
});

/** Closes the merge on a commit that erases `file`, then its mission ends. */
async function mergeErasing(root: Root, mergeId: string, file: string): Promise<void> {
  commitWork(root.wt, `before ${file}`);
  await close(mergeId, { comment: 'merged', merged_sha: landOnMain(root.branch, file) });
  const missionId = dbApi.getTask(mergeId)!.mission_id!;
  dbApi.setMissionLineage(missionId, { taskId: mergeId });
  bus.publish({ kind: 'mission_complete', missionId, status: 'completed', exitCode: 0 });
}

async function requeued(mergeId: string, attempt: string): Promise<void> {
  const end = Date.now() + 10_000;
  while (dbApi.getTask(mergeId)?.status !== 'PENDING' && Date.now() < end) await settle(20);
  const merge = dbApi.getTask(mergeId)!;
  assert.equal(merge.status, 'PENDING', `requeued for attempt ${attempt}`);
  assert.ok(merge.description?.includes(`Merge to repair (attempt ${attempt})`), merge.description ?? '');
}

test('a merge at a high round has its own repairs, then stops', async () => {
  const root = mkCode('Add the ladder', REGARD, { project: 'duo' });
  const ux = await bothLooped(root);
  await answer(ux.id, 'ok');
  const merge = follows(ux.id, 'merge', 'merge');
  assert.equal(merge.iteration, 3);

  await mergeErasing(root, merge.id, 'one.txt');
  await requeued(merge.id, '2/3');
  await mergeErasing(root, merge.id, 'two.txt');
  await requeued(merge.id, '3/3');
  await mergeErasing(root, merge.id, 'three.txt');
  await settle(500);
  assert.equal(dbApi.getTask(merge.id)?.status, 'DONE', 'no fourth attempt');
});

test('a chain the former rule blocked goes on once a person lifts the block', async () => {
  const root = mkCode('Add the bench', REGARD, { project: 'duo' });
  const security = await coded(root, root.id, 'bench');
  await refuse(security.id);
  const second = await passSecurity(await coded(root, repairOf(root, security.id, 2).id, 'bench 2'));
  await refuse(second.id);
  // What the daemon left before: no round 3, and the root blocked. The row
  // only: the repair shares its worktree with the root.
  for (const t of childrenOf(second.id, 'code')) db.prepare('DELETE FROM tasks WHERE id = ?').run(t.id);
  dbApi.updateTaskStatus(root.id, 'BLOCKED', {
    blockedReason: 'Verification loop: cap of 2 iterations reached',
    blockedReasonCode: daemonMessage('verification_cap_reached', { max: 2, reviewId: second.id, feedback: 'none' }),
  });
  await reconcileMissingUserSteps();
  assert.equal(childrenOf(second.id, 'code').length, 0, 'a blocked root is left alone');

  dbApi.setTaskStatusOnly(root.id, 'DONE');
  await reconcileMissingUserSteps();
  const repair = follows(second.id, 'code', 'code');
  assert.equal(repair.iteration, 3);
  const ux = await passReview(await passSecurity(await coded(root, repair.id, 'bench 3')));
  await answer(ux.id, 'ok');
  follows(ux.id, 'merge', 'merge');
});
