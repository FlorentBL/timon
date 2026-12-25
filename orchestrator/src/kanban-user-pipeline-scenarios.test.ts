/**
 * User pipelines end to end, on a throwaway TIMON_HOME and a real git
 * repository, the way `kanban-chain-scenarios.test.ts` runs the built-ins:
 * agents commit in their worktree, the merger lands on `main` by reference,
 * every task closes through `POST /api/tasks/close` (the route behind
 * `kanban_mark_as_done`) or `PUT /api/tasks/:id` (behind `timon task done`),
 * and the post-close chain runs on `task_done`.
 *
 *   - `code → review (maxIterations 2) → merge`, no doc step: runs to the end,
 *     and no doc is created although the project has a librarian;
 *   - the review loop capped at 2: the root goes BLOCKED, no third iteration;
 *   - a malformed output is refused with the field named, then accepted;
 *   - `timon task done --merged-sha --output-file` with a refused output
 *     leaves the merge sha unchanged, then closes once the output is right;
 *   - a pipeline with no review merges right after its code step;
 *   - an automatic close cannot satisfy a required field;
 *   - the catch-up rule recreates a lost next step, within its bounds.
 *
 * `npm test -- src/kanban-user-pipeline-scenarios.test.ts`
 */
import './test-home.js';
import '../tests/helpers/isolated-git.js';
import '../tests/helpers/no-load-gate.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { CHAIN_DONE, db, dbApi, type TaskRow } from './db.js';
import { writeRoles } from './projects.js';
import { startTaskChain } from './task-chain.js';
import { reconcileMissingUserSteps } from './verification-loop.js';
import { decodeDaemonMessage } from './daemon-message.js';
import { bus } from './bus.js';
import { resolveTaskRouting, watchMissionComplete } from './dispatcher.js';
import { createKanbanPipeline } from './kanban-pipelines.js';
import { evaluateDeps } from './merge-gate.js';
import { registerRoutes } from './plugins-bundled/kanban/routes.js';
import { createDaemonAuthMiddleware } from './plugins-bundled/http/auth.js';
import { assertCanStart, childrenOf, depsOf, git, mkAgent } from '../tests/helpers/kanban-chain.js';
await import('../tests/helpers/claude-provider.js');

const PROJECT = 'shop';
const REPO = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-user-flow-')));
const WT_ROOT = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-user-flow-wt-')));
git(REPO, 'init', '-q', '-b', 'main');
writeFileSync(join(REPO, 'README.md'), 'shop\n');
git(REPO, 'add', '-A');
git(REPO, 'commit', '-qm', 'base');
git(REPO, 'checkout', '-q', '--detach');

writeRoles(PROJECT, {
  review: { agent: 'shop.reviewer', backend: 'claude', model: 'sonnet' },
  merge: { agent: 'shop.merger', backend: 'claude', model: 'sonnet' },
  research: { agent: 'shop.auditor', backend: 'claude', model: 'sonnet' },
});
mkAgent('shop.coder', REPO, 'coder', PROJECT);
mkAgent('shop.reviewer', REPO, 'reviewer', PROJECT);
mkAgent('shop.merger', REPO, 'merger', PROJECT);
mkAgent('shop.auditor', REPO, 'researcher', PROJECT);
// A librarian exists: a doc would be created if the pipeline had a doc step.
mkAgent('shop.librarian', REPO, 'librarian', PROJECT);

const noCatalogue = { checkModels: () => [] };
const merged = { merged_sha: { type: 'git_sha' } };
const mergedProof = [{ id: 'merged_sha', field: 'merged_sha' }];

// code → review (2 rounds, its own verdict values) → merge, no doc.
const REVIEWED = createKanbanPipeline({
  id: 'reviewed',
  name: 'Reviewed, no doc',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
    {
      id: 'review', kind: 'review', role: 'review', maxIterations: 2,
      output: {
        decision: { type: 'enum', values: ['approve', 'rework'] },
        fixes: { type: 'markdown', required: false },
      },
      proof: [{ id: 'review_verdict', field: 'decision', equals: 'approve' }],
      on: { pass: 'merge', fail: 'code' },
    },
    { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof },
  ],
}, null, noCatalogue).definition.id;

// code → merge, no review.
const DIRECT = createKanbanPipeline({
  id: 'direct',
  name: 'Straight to merge',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'merge' } },
    { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof },
  ],
}, null, noCatalogue).definition.id;

// code → review run by the project's research role → merge.
const AUDITED = createKanbanPipeline({
  id: 'audited',
  name: 'Audited by research',
  steps: [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'audit' } },
    {
      id: 'audit', kind: 'review', role: 'research',
      output: { decision: { type: 'enum', values: ['approve', 'rework'] } },
      proof: [{ id: 'review_verdict', field: 'decision', equals: 'approve' }],
      on: { pass: 'merge', fail: 'code' },
    },
    { id: 'merge', kind: 'merge', role: 'merge', terminal: true, output: merged, proof: mergedProof },
  ],
}, null, noCatalogue).definition.id;

const app = express();
app.use((_req, res, next) => { res.setHeader('connection', 'close'); next(); });
app.use(express.json());
app.use(createDaemonAuthMiddleware({ token: 'user-flow-test', required: true }));
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const stopChain = startTaskChain();
after(() => { stopChain(); server.close(); });

const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

type CloseBody = { comment: string; verdict?: string; merged_sha?: string; output?: unknown };

async function post(id: string, body: CloseBody): Promise<{ status: number; json: Record<string, unknown> }> {
  const r = await fetch(`${api}/api/tasks/close`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer user-flow-test' },
    body: JSON.stringify({ id, outcome: 'done', ...body }),
  });
  return { status: r.status, json: await r.json() as Record<string, unknown> };
}

async function chained(id: string): Promise<TaskRow> {
  const end = Date.now() + 10_000;
  while (dbApi.getTask(id)?.chain_ran !== CHAIN_DONE && Date.now() < end) await settle(20);
  const task = dbApi.getTask(id)!;
  assert.equal(task.chain_ran, CHAIN_DONE, `chain of ${id} finished`);
  return task;
}

/** Closes DONE as an agent does, asserts it was accepted, waits for its chain. */
async function close(id: string, body: CloseBody): Promise<TaskRow> {
  assertCanStart(id);
  const r = await post(id, body);
  assert.equal(r.status, 200, `close of ${id} refused: ${String(r.json.error ?? '')}`);
  return chained(id);
}

/** A root code task on its own worktree, started: its chain froze the pipeline. */
function mkCode(title: string, pipeline: string): { id: string; wt: string; branch: string } {
  const id = randomUUID();
  dbApi.createTask(id, title, 'shop.coder', { type: 'code', description: `Brief of ${title}.`, project: PROJECT, pipeline, baseBranch: 'main' });
  const branch = `timon/task/${id}`;
  const wt = join(WT_ROOT, id);
  git(REPO, 'worktree', 'add', '-q', '-b', branch, wt, 'main');
  dbApi.setTaskWorktree(id, wt, branch, 'main');
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'shop.coder', title);
  dbApi.assignTaskMission(id, missionId);
  assert.equal(dbApi.getChainPipeline(id)?.pipeline_id, pipeline, 'the root froze its pipeline');
  return { id, wt, branch };
}

function commitWork(wt: string, label: string): string {
  writeFileSync(join(wt, `${label.replace(/\W+/g, '-')}.txt`), `${label} ${randomUUID()}\n`);
  git(wt, 'add', '-A');
  git(wt, 'commit', '-qm', `work: ${label}`);
  return git(wt, 'rev-parse', 'HEAD');
}

function landOnMain(branch: string): string {
  const wt = join(WT_ROOT, `merge-${randomUUID()}`);
  git(REPO, 'worktree', 'add', '-q', '--detach', wt, 'main');
  git(wt, 'merge', '-q', '--no-ff', '-m', 'merge: integrate the task branch into main', branch);
  git(wt, 'push', '-q', '.', 'HEAD:refs/heads/main');
  return git(REPO, 'rev-parse', 'main');
}

const isAncestor = (rev: string, of: string): boolean => {
  try { git(REPO, 'merge-base', '--is-ancestor', rev, of); return true; } catch { return false; }
};

function descendants(root: string): TaskRow[] {
  const seen = new Set([root]);
  const out: TaskRow[] = [];
  for (let grew = true; grew;) {
    grew = false;
    for (const t of dbApi.listTasks()) {
      if (seen.has(t.id) || !depsOf(t).some((d) => seen.has(d))) continue;
      seen.add(t.id);
      out.push(t);
      grew = true;
    }
  }
  return out;
}

const only = (rows: TaskRow[], label: string): TaskRow => {
  assert.equal(rows.length, 1, `exactly one ${label}`);
  return rows[0]!;
};

test('code → review (2 rounds) → merge with no doc step runs to the end, and creates no doc', async () => {
  const code = mkCode('Add the cart', REVIEWED);
  const head = commitWork(code.wt, 'cart');
  await close(code.id, { comment: 'cart added' });

  const review = only(childrenOf(code.id, 'review'), 'review');
  assert.equal(review.verification_root_id, code.id);
  assert.doesNotMatch(review.description ?? '', /FIRST LINE MANDATORY/, 'a user review gets no built-in verdict format');

  const reviewed = await close(review.id, { comment: 'clean work', output: { decision: 'approve' } });
  assert.match(reviewed.done_comment ?? '', /^verdict: pass\n/, 'the verdict its proof read heads the comment');
  assert.deepEqual(dbApi.getTaskStepOutput(review.id), { step_id: 'review', output: { decision: 'approve', } });

  const merge = only(childrenOf(review.id, 'merge'), 'merge');
  assert.equal(merge.agent_name, 'shop.merger');
  const tip = landOnMain(code.branch);
  const done = await close(merge.id, { comment: 'merged', merged_sha: tip });
  assert.equal(done.merged_commit_sha, tip);
  assert.ok(isAncestor(head, 'main'));

  assert.equal(childrenOf(merge.id, 'doc').length, 0, 'no doc step: no doc, librarian or not');
  assert.deepEqual(descendants(code.id).map((t) => t.type).sort(), ['merge', 'review']);
  assert.deepEqual(descendants(code.id).map((t) => t.status), ['DONE', 'DONE']);
});

test('a step runs on the project role it declares, with its kind\'s behaviour', async () => {
  const code = mkCode('Add the audit log', AUDITED);
  commitWork(code.wt, 'audit');
  await close(code.id, { comment: 'audit log added' });

  const review = only(childrenOf(code.id, 'review'), 'review');
  assert.equal(review.type, 'review', 'still a review: the kind decides what the step is');
  assert.equal(review.agent_name, 'shop.auditor', 'created for the research role, not the review role');
  assert.equal(resolveTaskRouting(review).agent, 'shop.auditor', 'and dispatched to it');

  await close(review.id, { comment: 'fine', output: { decision: 'approve' } });
  const merge = only(childrenOf(review.id, 'merge'), 'merge');
  assert.equal(merge.agent_name, 'shop.merger');
});

test('a code step with no changes creates no review, whatever role runs it', async () => {
  const code = mkCode('Change nothing', AUDITED);
  await close(code.id, { comment: 'nothing to change' });
  assert.equal(childrenOf(code.id, 'review').length, 0);
});

test('the review loop is capped at the step\'s maxIterations: the root goes BLOCKED after 2 rounds', async () => {
  const root = mkCode('Build the checkout', REVIEWED);
  commitWork(root.wt, 'checkout');
  await close(root.id, { comment: 'checkout built' });

  const first = only(childrenOf(root.id, 'review'), 'review 1');
  await close(first.id, { comment: 'not yet', output: { decision: 'rework', fixes: 'Handle an empty cart.' } });
  const iteration = only(childrenOf(first.id, 'code'), 'iteration 2');
  assert.equal(iteration.iteration, 2);
  assert.equal(iteration.pipeline, REVIEWED, 'the iteration names the pipeline its chain follows');
  commitWork(root.wt, 'checkout 2');
  await close(iteration.id, { comment: 'empty cart handled' });

  const second = only(childrenOf(iteration.id, 'review'), 'review 2');
  assert.equal(second.iteration, 2);
  await close(second.id, { comment: 'still not', output: { decision: 'rework', fixes: 'Handle coupons.' } });

  assert.equal(childrenOf(second.id, 'code').length, 0, 'no third iteration');
  assert.equal(childrenOf(second.id, 'merge').length, 0);
  const blocked = dbApi.getTask(root.id)!;
  assert.equal(blocked.status, 'BLOCKED');
  const message = decodeDaemonMessage(blocked.blocked_reason_code);
  assert.equal(message?.code, 'verification_cap_reached');
  assert.equal(message?.params.max, 2);
});

test('a malformed output is refused with the field named, the task untouched, then accepted', async () => {
  const code = mkCode('Add the wishlist', REVIEWED);
  commitWork(code.wt, 'wishlist');
  await close(code.id, { comment: 'wishlist added' });
  const review = only(childrenOf(code.id, 'review'), 'review');

  const wrong = await post(review.id, { comment: 'ok', output: { decision: 'maybe', reviewer_token: 'x' } });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.json.code, 'step_output_invalid');
  const issues = (wrong.json.issues as { path: string[] }[]).map((i) => i.path.join('.'));
  assert.deepEqual(issues.sort(), ['output', 'output.decision']);
  assert.match(String(wrong.json.error), /step "review"/);
  assert.ok(!JSON.stringify(wrong.json).includes('maybe') && !JSON.stringify(wrong.json).includes('reviewer_token'), 'values and stray keys are not repeated');
  assert.equal(dbApi.getTask(review.id)?.status, 'PENDING', 'a refused closing changes nothing');

  const missing = await post(review.id, { comment: 'ok' });
  assert.equal(missing.status, 400);
  assert.deepEqual((missing.json.issues as { path: string[] }[]).map((i) => i.path.join('.')), ['output.decision']);

  // The CLI path (`timon task done --output-file`): PUT with the output.
  const r = await fetch(`${api}/api/tasks/${review.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer user-flow-test' },
    body: JSON.stringify({ status: 'DONE', done_comment: 'looks right', output: { decision: 'approve' } }),
  });
  assert.equal(r.status, 200);
  const closed = await chained(review.id);
  assert.match(closed.done_comment ?? '', /^verdict: pass\n\nlooks right/);
  only(childrenOf(review.id, 'merge'), 'merge after the fixed closing');
});

test('a review closed by PUT with its typed verdict and no comment states the verdict', async () => {
  const code = mkCode('Add the gift card', REVIEWED);
  commitWork(code.wt, 'gift card');
  await close(code.id, { comment: 'gift card added' });
  const review = only(childrenOf(code.id, 'review'), 'review');

  const r = await fetch(`${api}/api/tasks/${review.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer user-flow-test' },
    body: JSON.stringify({ status: 'DONE', output: { decision: 'approve' } }),
  });
  assert.equal(r.status, 200);
  const closed = await chained(review.id);
  assert.equal(closed.status, 'DONE', 'an accepted approval never blocks');
  assert.equal(closed.done_comment, 'verdict: pass');
  only(childrenOf(review.id, 'merge'), 'merge after an approval with no comment');
});

test('a built-in task refuses an output: built-in closings are unchanged', async () => {
  const id = randomUUID();
  dbApi.createTask(id, 'chore', 'shop.coder', { type: 'chore' });
  const r = await post(id, { comment: 'done', output: { anything: 1 } });
  assert.equal(r.status, 400);
  assert.equal(r.json.code, 'step_output_unexpected');
});

const CLI = fileURLToPath(new URL('../bin/timon', import.meta.url));

/** Runs the real `timon` CLI against the test routes, as the agent token. */
async function runCli(argv: string[]): Promise<{ code: number; err: string }> {
  const env: NodeJS.ProcessEnv = {
    ...process.env, TIMON_HOME: mkdtempSync(join(tmpdir(), 'timon-user-flow-cli-')), TIMON_API: api, TIMON_API_TOKEN: 'user-flow-test',
  };
  for (const key of ['TIMON_MISSION_ID', 'TIMON_TRACE_ID', 'TIMON_AGENT', 'TIMON_PROJECT']) delete env[key];
  const child = spawn(process.execPath, [CLI, ...argv], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  child.stderr.on('data', (c: Buffer) => { err += String(c); });
  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('CLI timeout')); }, 15_000);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code: code ?? 0, err }); });
  });
}

test('timon task done --merged-sha with a refused output records no sha, then a valid closing does', async () => {
  const code = mkCode('Fix the header', DIRECT);
  commitWork(code.wt, 'header');
  await close(code.id, { comment: 'header fixed' });
  const merge = only(childrenOf(code.id, 'merge'), 'merge on the code task');
  const tip = landOnMain(code.branch);
  const dir = mkdtempSync(join(tmpdir(), 'timon-user-flow-output-'));
  const bad = join(dir, 'bad.json');
  const good = join(dir, 'good.json');
  writeFileSync(bad, JSON.stringify({ merged_sha: tip, landed_by: 'me' }));
  writeFileSync(good, JSON.stringify({ merged_sha: tip }));

  const refused = await runCli(['task', 'done', merge.id, '--comment', 'merged', '--merged-sha', tip, '--output-file', bad]);
  assert.notEqual(refused.code, 0, 'the CLI reports the refusal');
  assert.match(refused.err, /step_output_invalid/);
  const untouched = dbApi.getTask(merge.id)!;
  assert.equal(untouched.merged_commit_sha, null, 'a contract refusal leaves the merge proof unchanged');
  assert.equal(untouched.status, 'PENDING', 'nor the status');

  const accepted = await runCli(['task', 'done', merge.id, '--comment', 'merged', '--merged-sha', tip, '--output-file', good]);
  assert.equal(accepted.code, 0, accepted.err);
  const closed = await chained(merge.id);
  assert.equal(closed.status, 'DONE');
  assert.equal(closed.merged_commit_sha, tip);
});

test('a pipeline with no review merges right after the code step, and releases a dependent at the merge', async () => {
  const code = mkCode('Fix the footer', DIRECT);
  commitWork(code.wt, 'footer');
  const dependent = randomUUID();
  dbApi.createTask(dependent, 'after the footer', 'shop.coder', { type: 'code', deps: [code.id], project: PROJECT, baseBranch: 'main' });
  await close(code.id, { comment: 'footer fixed' });

  assert.equal(childrenOf(code.id, 'review').length, 0, 'no review step: no review');
  const merge = only(childrenOf(code.id, 'merge'), 'merge on the code task');
  assert.match(merge.description ?? '', /its pipeline merges with no review before/);
  // The dependency gate, wired as the dispatcher wires it.
  const gate = () => evaluateDeps(
    dbApi.getTask(dependent)!,
    (id) => dbApi.getTask(id),
    (rootId) => dbApi.listTasksByVerificationRoot(rootId),
    (rootId) => dbApi.listVerificationChain(rootId),
    () => 'local',
    (dep) => dbApi.gateDefinitionOf(dep),
  );
  const waiting = gate();
  assert.equal(waiting.ok, false);
  assert.match(waiting.ok ? '' : waiting.waitingFor ?? '', new RegExp(`merge ${merge.id} of code ${code.id} is PENDING`));

  const tip = landOnMain(code.branch);
  await close(merge.id, { comment: 'merged', output: { merged_sha: tip } });
  assert.equal(dbApi.getTask(merge.id)?.merged_commit_sha, tip, 'the contract\'s sha is recorded as the merge sha');
  assert.equal(childrenOf(merge.id, 'doc').length, 0);
  assert.deepEqual(gate(), { ok: true }, 'the terminal merge releases the dependent');
});

test('an automatic close cannot satisfy a required field: the step goes BLOCKED with the field named', async () => {
  const code = mkCode('Add the search', REVIEWED);
  commitWork(code.wt, 'search');
  await close(code.id, { comment: 'search added' });
  const review = only(childrenOf(code.id, 'review'), 'review');
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'shop.reviewer', 'review');
  dbApi.assignTaskMission(review.id, missionId);

  const stop = watchMissionComplete();
  try {
    bus.publish({ kind: 'mission_complete', missionId, status: 'completed', exitCode: 0 });
    const task = dbApi.getTask(review.id)!;
    assert.equal(task.status, 'BLOCKED');
    assert.match(task.blocked_reason ?? '', /output\.decision: required by the step's contract/);
  } finally { stop(); }
});

test('the catch-up rule recreates a lost next step, and leaves a BLOCKED root alone', async () => {
  const code = mkCode('Add the reviews', REVIEWED);
  commitWork(code.wt, 'reviews');
  await close(code.id, { comment: 'reviews added' });
  const review = only(childrenOf(code.id, 'review'), 'review');
  await close(review.id, { comment: 'fine', output: { decision: 'approve' } });
  const lost = only(childrenOf(review.id, 'merge'), 'merge');
  // The merge is lost (deleted by hand, a crash between the close and its creation).
  dbApi.deleteTask(lost.id);
  assert.equal(childrenOf(review.id, 'merge').length, 0);

  dbApi.updateTaskStatus(code.id, 'BLOCKED', { blockedReason: 'held by a person' });
  await reconcileMissingUserSteps();
  assert.equal(childrenOf(review.id, 'merge').length, 0, 'a BLOCKED root is left alone');

  dbApi.updateTaskStatus(code.id, 'DONE', { doneComment: 'reviews added' });
  await reconcileMissingUserSteps();
  only(childrenOf(review.id, 'merge'), 'merge recreated');
  await reconcileMissingUserSteps();
  only(childrenOf(review.id, 'merge'), 'still one merge: the rule is idempotent');
});

test('the catch-up rule never replays a loop at its bound', async () => {
  const root = mkCode('Add the ratings', REVIEWED);
  commitWork(root.wt, 'ratings');
  await close(root.id, { comment: 'ratings' });
  const first = only(childrenOf(root.id, 'review'), 'review 1');
  await close(first.id, { comment: 'no', output: { decision: 'rework' } });
  const iteration = only(childrenOf(first.id, 'code'), 'iteration 2');
  commitWork(root.wt, 'ratings 2');
  await close(iteration.id, { comment: 'again' });
  const second = only(childrenOf(iteration.id, 'review'), 'review 2');
  await close(second.id, { comment: 'no', output: { decision: 'rework' } });
  assert.equal(dbApi.getTask(root.id)?.status, 'BLOCKED');

  // A person unblocks the root: the capped review must not start a third round.
  dbApi.updateTaskStatus(root.id, 'DONE', { doneComment: 'unblocked by a person' });
  await reconcileMissingUserSteps();
  assert.equal(childrenOf(second.id, 'code').length, 0);
});

test('a catch-up pass over complete chains never reads the whole task table', async (t) => {
  // Only complete chains: what the earlier tests left unfinished is aged past
  // the catch-up window.
  db.prepare('UPDATE tasks SET updated_at = 0').run();
  for (const name of ['wishlist', 'coupons', 'returns']) {
    const code = mkCode(`Add the ${name}`, REVIEWED);
    commitWork(code.wt, name);
    await close(code.id, { comment: name });
    const review = only(childrenOf(code.id, 'review'), 'review');
    await close(review.id, { comment: 'fine', output: { decision: 'approve' } });
    const merge = only(childrenOf(review.id, 'merge'), 'merge');
    assert.equal(dbApi.hasStepChild(code.id, 'review'), true);
    assert.equal(dbApi.hasStepChild(review.id, merge.chain_step_id!), true);
    assert.equal(dbApi.hasStepChild(code.id, merge.chain_step_id!), false);
  }
  const ids = (): string[] => dbApi.listTasks().map((task) => task.id).sort();
  const before = ids();

  const scans = t.mock.method(dbApi, 'listTasks');
  const walks = t.mock.method(dbApi, 'listChainSteps');
  await reconcileMissingUserSteps();
  assert.equal(scans.mock.callCount(), 0);
  assert.equal(walks.mock.callCount(), 0, 'an existing step costs no chain walk');
  scans.mock.restore();
  assert.deepEqual(ids(), before, 'no existing step is created again');
});
