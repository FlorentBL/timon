/**
 * The task that opens a job's pull request (`landing = 'pr'`) never goes DONE
 * before its pull request is open (`docs/KANBAN-PR-PIPELINE.md` §2.4): closed
 * without `timon pr open`, its integration row stayed at 'branch', the poller
 * never read it and the job never landed. Every close door refuses it with
 * `pr_not_opened`; the failed close stays open.
 *
 * `npm test -- src/pr-close-guard.test.ts`
 */
import './test-home.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, test } from 'node:test';
import express from 'express';
import { dbApi, type TaskRow } from './db.js';
import { agentDir } from './paths.js';
import { bus } from './bus.js';
import { pullRequestCloseRefusal } from './code-gate.js';
import { watchMissionComplete } from './dispatcher.js';
import type { ReconcileCandidate } from './host/forge.js';
import { pollOpenIntegrations } from './integration-poller.js';
import { claimIntegrationBusy, reconcilePullRequest, type PrOpenDeps } from './pr-open.js';
import { updateProjectIntegration } from './project-integration.js';
import { notifyIntegrationOutcome } from './wake.js';
import { registerLandingRoutes } from './plugins-bundled/kanban/landing-routes.js';
import { registerPrRoutes } from './plugins-bundled/kanban/pr-routes.js';
import { registerRoutes } from './plugins-bundled/kanban/routes.js';
import { registerRoutes as registerCodeRoutes } from './plugins-bundled/kanban-code/routes.js';
import { createDaemonAuthMiddleware } from './plugins-bundled/http/auth.js';
await import('../tests/helpers/claude-provider.js');

const forgeState = {
  login: 'ai-bot',
  pullRequests: [] as ReconcileCandidate[],
};
const mergedNotices: Array<{ id: string; outcome: string; lines: readonly string[] }> = [];
const reconcileDeps: PrOpenDeps = {
  forge: () => ({
    async login() { return { ok: true, login: forgeState.login }; },
    async createPullRequest() { return { ok: false, code: 'gh_failed', reason: 'not expected' }; },
    async findBranchPullRequests() { return { ok: true, pulls: forgeState.pullRequests }; },
  }),
  transport: () => ({
    async remoteBranchSha() { return { ok: true, sha: null }; },
    async fetchBranch() { return { ok: true }; },
    async pushBranch() { return { ok: true }; },
  }),
  notifyMerged: (id, outcome, lines) => {
    const sent = notifyIntegrationOutcome(id, outcome, lines, () => {});
    if (sent) mergedNotices.push({ id, outcome, lines });
    return sent;
  },
};

const app = express();
// One connection per request: synchronous git calls can hold the server long
// enough for a reused keep-alive socket to be dropped (see merge-close-guard).
app.use((_req, res, next) => { res.setHeader('connection', 'close'); next(); });
app.use(express.json());
app.use(createDaemonAuthMiddleware({ token: 'pr-guard-test', required: true }));
registerRoutes(app);
registerCodeRoutes(app);
registerPrRoutes(app, reconcileDeps);
registerLandingRoutes(app, reconcileDeps);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
after(() => server.close());
const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

type ErrorJson = { error?: string; code?: string; [key: string]: unknown };

async function call(method: string, path: string, body: unknown, authenticated = true): Promise<{ status: number; json: ErrorJson }> {
  const r = await fetch(`${api}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(authenticated ? { Authorization: 'Bearer pr-guard-test' } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json() as ErrorJson };
}

const SLUG = 'prguard';
const AGENT = 'prguard.merger';
const LIBRARIAN = 'prguard.librarian';
const REMOTE_URL = 'git@github.com:acme/app.git';
const repo = join(process.env.TIMON_HOME!, `repo-${randomUUID()}`);
mkdirSync(repo, { recursive: true });
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.email', 't@example.invalid');
git('config', 'user.name', 'T');
git('config', 'commit.gpgsign', 'false');
writeFileSync(join(repo, 'a.txt'), `init ${randomUUID()}\n`);
git('add', 'a.txt');
git('commit', '-q', '-m', 'init');
git('remote', 'add', 'origin', REMOTE_URL);
git('update-ref', 'refs/remotes/origin/main', 'main');
dbApi.upsertProject(SLUG, { cwd: repo });
updateProjectIntegration(SLUG, { mode: 'pr', account: 'ai-bot', remote_url: REMOTE_URL });
mkdirSync(agentDir(AGENT), { recursive: true });
writeFileSync(join(agentDir(AGENT), 'config.json'), JSON.stringify({ cwd: repo, role: 'merger', project: SLUG }));
writeFileSync(join(agentDir(AGENT), 'system-prompt.md'), 'Test');
mkdirSync(agentDir(LIBRARIAN), { recursive: true });
writeFileSync(join(agentDir(LIBRARIAN), 'config.json'), JSON.stringify({ cwd: repo, role: 'librarian', project: SLUG }));
writeFileSync(join(agentDir(LIBRARIAN), 'system-prompt.md'), 'Test librarian');

type Job = { task: TaskRow; branch: string; tip: string; integrationId: string | null; seriesId: string };

/** An integration branch one commit ahead of main, and the job's PR task on it. */
function prJob(opts: { record?: boolean; landing?: string | undefined; prefix?: string } = {}): Job {
  const branch = `${opts.prefix ?? 'feat/topic-'}${randomUUID().slice(0, 8)}`;
  git('checkout', '-q', '-b', branch, 'main');
  writeFileSync(join(repo, `${branch.replace('/', '-')}.txt`), 'work\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'the work');
  git('checkout', '-q', 'main');
  const tip = git('rev-parse', branch);
  const id = randomUUID();
  const seriesId = `series-${randomUUID()}`;
  dbApi.createTask(id, 'open the pull request', AGENT, {
    type: 'merge', project: SLUG, baseBranch: branch, landing: 'landing' in opts ? opts.landing : 'pr',
    integrationMode: 'pr', baseRef: 'origin/main', seriesId,
  });
  const row = opts.record === false
    ? null
    : dbApi.recordIntegration({ repo, branch, remote: 'origin', target: 'main', mode: 'pr', project: SLUG, seriesId });
  return { task: dbApi.getTask(id)!, branch, tip, integrationId: row?.id ?? null, seriesId };
}

function open(job: Job): void {
  assert.ok(job.integrationId);
  assert.equal(dbApi.markIntegrationOpen(job.integrationId, { number: 7, url: 'https://github.com/acme/app/pull/7', headSha: job.tip }), true);
}

const closeDone = (job: Job) =>
  call('POST', '/api/tasks/close', { id: job.task.id, outcome: 'done', comment: 'pull request opened', merged_sha: job.tip });

test('closing the PR task DONE before its pull request is open is refused, and nothing is written', async () => {
  const job = prJob();
  const r = await closeDone(job);
  assert.equal(r.status, 409);
  assert.equal(r.json.code, 'pr_not_opened');
  assert.match(r.json.error ?? '', /timon pr open/);
  const after = dbApi.getTask(job.task.id)!;
  assert.notEqual(after.status, 'DONE');
  assert.equal(after.merged_commit_sha, null);
});

test('the CLI path (sha recorded first, then PUT DONE) is refused at both steps', async () => {
  const job = prJob();
  const sha = await call('POST', `/api/tasks/${job.task.id}/merged-sha`, { sha: job.tip });
  assert.equal(sha.status, 409);
  assert.equal(sha.json.code, 'pr_not_opened');
  assert.equal(dbApi.getTask(job.task.id)!.merged_commit_sha, null);
  const put = await call('PUT', `/api/tasks/${job.task.id}`, { status: 'DONE', done_comment: 'done' });
  assert.equal(put.status, 409);
  assert.equal(put.json.code, 'pr_not_opened');
  assert.notEqual(dbApi.getTask(job.task.id)!.status, 'DONE');
});

test('a PR task whose integration branch Timon never recorded is refused too', async () => {
  const job = prJob({ record: false });
  const r = await closeDone(job);
  assert.equal(r.status, 409);
  assert.equal(r.json.code, 'pr_not_opened');
});

test('once the pull request is open, the PR task closes DONE with its tip', async () => {
  const job = prJob();
  open(job);
  const r = await closeDone(job);
  assert.equal(r.status, 200, r.json.error);
  const after = dbApi.getTask(job.task.id)!;
  assert.equal(after.status, 'DONE');
  assert.equal(after.merged_commit_sha, job.tip);
});

test('the CLI path is accepted once the pull request is open', async () => {
  const job = prJob();
  open(job);
  assert.equal((await call('POST', `/api/tasks/${job.task.id}/merged-sha`, { sha: job.tip })).status, 200);
  const put = await call('PUT', `/api/tasks/${job.task.id}`, { status: 'DONE', done_comment: 'done' });
  assert.equal(put.status, 200, put.json.error);
  assert.equal(dbApi.getTask(job.task.id)!.status, 'DONE');
});

test('a pull request already merged, or closed, lets the PR task close DONE', async () => {
  const merged = prJob();
  open(merged);
  assert.equal(dbApi.markIntegrationMerged(merged.integrationId!, null), true);
  const r = await closeDone(merged);
  assert.equal(r.status, 200, r.json.error);
  assert.equal(dbApi.getTask(merged.task.id)!.status, 'DONE');

  const closed = prJob();
  open(closed);
  assert.equal(dbApi.markIntegrationClosed(closed.integrationId!), true);
  assert.equal(pullRequestCloseRefusal(dbApi.getTask(closed.task.id)!), null);
});

test('marking the PR task failed stays possible without a pull request', async () => {
  const job = prJob();
  const r = await call('POST', '/api/tasks/close', { id: job.task.id, outcome: 'failed', reason: 'gh is signed in as the wrong account' });
  assert.equal(r.status, 200, r.json.error);
  const after = dbApi.getTask(job.task.id)!;
  assert.equal(after.status, 'BLOCKED');
  assert.match(after.blocked_reason ?? '', /wrong account/);
});

test('an automatic close of the PR task without a pull request goes BLOCKED, not DONE', () => {
  const job = prJob();
  dbApi.setTaskMergedSha(job.task.id, job.tip);
  const missionId = randomUUID();
  dbApi.createMission(missionId, AGENT, job.task.title);
  dbApi.assignTaskMission(job.task.id, missionId);
  const stop = watchMissionComplete();
  try {
    bus.publish({ kind: 'mission_complete', missionId, status: 'completed', exitCode: 0 });
    const after = dbApi.getTask(job.task.id)!;
    assert.equal(after.status, 'BLOCKED');
    assert.match(after.blocked_reason ?? '', /Pull request guard/);
  } finally { stop(); }
});

test('only the PR task is concerned: an ordinary merge on the same branch is not', () => {
  const job = prJob({ landing: undefined });
  assert.equal(pullRequestCloseRefusal(job.task), null);
});

function candidateFor(job: Job, overrides: Partial<ReconcileCandidate> = {}): ReconcileCandidate {
  const row = dbApi.getIntegrationById(job.integrationId!)!;
  const number = overrides.number ?? 42;
  return {
    number,
    url: `https://github.com/acme/app/pull/${number}`,
    state: 'open',
    headRefName: job.branch,
    baseRefName: 'main',
    headRefOid: job.tip,
    mergeSha: null,
    isCrossRepository: false,
    headRepository: 'acme/app',
    createdAt: new Date(row.created_at + 1_000).toISOString(),
    ...overrides,
  };
}

test('reconciling a branch row with an open pull request records it and unblocks closing the PR task DONE', async () => {
  const job = prJob();
  assert.equal((await closeDone(job)).json.code, 'pr_not_opened');

  forgeState.login = 'ai-bot';
  forgeState.pullRequests = [candidateFor(job, { number: 81 })];

  const reconciled = await call('POST', `/api/tasks/${job.task.id}/pull-request/reconcile`, {});
  assert.equal(reconciled.status, 200, reconciled.json.error);
  assert.equal(reconciled.json.state, 'open');
  assert.equal(reconciled.json.existing, false);
  assert.deepEqual(reconciled.json.pr, { number: 81, url: 'https://github.com/acme/app/pull/81' });

  const row = dbApi.getIntegrationById(job.integrationId!)!;
  assert.equal(row.state, 'open');
  assert.equal(row.pr_number, 81);
  assert.equal(row.pr_url, 'https://github.com/acme/app/pull/81');
  assert.equal(row.head_sha, job.tip);

  const replay = await call('POST', `/api/series/${job.seriesId}/pull-request/reconcile`, {});
  assert.equal(replay.status, 200);
  assert.equal(replay.json.existing, true);

  const closed = await closeDone(job);
  assert.equal(closed.status, 200, closed.json.error);
  assert.equal(dbApi.getTask(job.task.id)!.status, 'DONE');
  assert.equal(dbApi.getTask(job.task.id)!.merged_commit_sha, job.tip);
});

test('reconciling an already-merged pull request lands the job once, closes ideas, creates the doc task, and unblocks DONE', async () => {
  const job = prJob();
  const pilotId = `pilot-${randomUUID()}`;
  dbApi.createMission(pilotId, AGENT, 'pilot the series');
  dbApi.attachTasksToSeries([job.task.id], job.seriesId, pilotId);

  const todo = dbApi.insertProjectTodo({ text: `reconcile merged ${randomUUID()}`, project: SLUG, ownerUserId: 'user-ada' });
  const codeId = randomUUID();
  dbApi.createTask(codeId, 'implement reconciliation', AGENT, {
    type: 'code', project: SLUG, baseBranch: job.branch, integrationMode: 'pr', baseRef: 'origin/main',
    seriesId: job.seriesId,
  });
  dbApi.setTaskTodoId(codeId, todo.id);
  dbApi.updateTaskStatus(codeId, 'DONE', { doneComment: 'implemented feature' });
  const chainMergeId = randomUUID();
  const mergeMissionId = randomUUID();
  dbApi.createMission(mergeMissionId, AGENT, 'merge into integration branch');
  dbApi.createTask(chainMergeId, 'merge slice into integration branch', AGENT, {
    type: 'merge', project: SLUG, baseBranch: job.branch, integrationMode: 'pr', baseRef: 'origin/main',
    seriesId: job.seriesId, deps: [codeId],
  });
  dbApi.assignTaskMission(chainMergeId, mergeMissionId);
  dbApi.setTaskMergedSha(chainMergeId, job.tip);
  dbApi.updateTaskStatus(chainMergeId, 'DONE', { doneComment: 'integrated into branch' });

  // Merge commit on origin/main simulating a pull request merged on GitHub.
  const forgeBranch = `forge-merge-${randomUUID().slice(0, 8)}`;
  git('checkout', '-q', '-b', forgeBranch, 'main');
  git('merge', '-q', '--no-ff', '-m', 'Merge pull request #88', job.branch);
  const prMergeSha = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  git('update-ref', 'refs/remotes/origin/main', prMergeSha);

  assert.notEqual(dbApi.getProjectTodo(todo.id)?.status, 'done');
  assert.equal(dbApi.listTasksByBaseBranch(job.branch).filter((t) => t.type === 'doc').length, 0);
  assert.equal((await closeDone(job)).status, 409);

  forgeState.login = 'ai-bot';
  forgeState.pullRequests = [candidateFor(job, { number: 88, state: 'merged', mergeSha: prMergeSha })];

  const first = await call('POST', `/api/kanban/landings/${job.integrationId!}/reconcile`, {});
  assert.equal(first.status, 200, first.json.error);
  assert.equal(first.json.state, 'merged');
  assert.equal(first.json.existing, false);
  assert.equal(first.json.merge_sha, prMergeSha);

  const row = dbApi.getIntegrationById(job.integrationId!)!;
  assert.equal(row.state, 'merged');
  assert.equal(row.pr_number, 88);
  assert.equal(row.pr_url, 'https://github.com/acme/app/pull/88');
  assert.equal(row.merge_sha, prMergeSha);
  assert.ok(row.landed_at !== null);
  assert.equal(dbApi.getProjectTodo(todo.id)?.status, 'done');
  assert.equal(dbApi.listTasksByBaseBranch(job.branch).filter((t) => t.type === 'doc').length, 1);
  const jobNotices = () => mergedNotices.filter((n) => n.id === job.integrationId);
  assert.equal(jobNotices().length, 1);
  assert.equal(jobNotices()[0]?.outcome, 'merged');

  // Repeating reconciliation and running the poller afterwards fire no duplicate side effects.
  const second = await reconcilePullRequest({ target: 'integration', id: job.integrationId! }, reconcileDeps);
  assert.equal(second.ok, true);
  if (second.ok) {
    assert.equal(second.state, 'merged');
    assert.equal(second.existing, true);
  }
  await pollOpenIntegrations({
    transport: reconcileDeps.transport,
    forge: () => ({
      async pullRequest() { return { ok: true, state: { state: 'merged', mergeSha: prMergeSha } }; },
    }),
    notify: reconcileDeps.notifyMerged,
  });
  assert.equal(dbApi.listTasksByBaseBranch(job.branch).filter((t) => t.type === 'doc').length, 1);
  assert.equal(jobNotices().length, 1);

  const closed = await closeDone(job);
  assert.equal(closed.status, 200, closed.json.error);
  assert.equal(dbApi.getTask(job.task.id)!.status, 'DONE');
});

test('reconcile refuses fail-closed when no matching pull request exists or repository, base, age or commits mismatch', async () => {
  const job = prJob();
  const rowBefore = dbApi.getIntegrationById(job.integrationId!)!;

  // Unrelated commit on main's side that does not descend from job.tip.
  git('checkout', '-q', '-b', `unrelated-${randomUUID().slice(0, 8)}`, 'main');
  writeFileSync(join(repo, `unrelated-${randomUUID().slice(0, 8)}.txt`), 'other\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'unrelated work');
  const unrelatedSha = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');

  const rejectedSets: Array<[string, ReconcileCandidate[]]> = [
    ['empty list', []],
    ['closed without merge', [candidateFor(job, { state: 'closed', mergeSha: null })]],
    ['wrong base branch', [candidateFor(job, { baseRefName: 'develop' })]],
    ['wrong head branch', [candidateFor(job, { headRefName: 'feat/other' })]],
    ['cross-repository fork', [candidateFor(job, { isCrossRepository: true, headRepository: 'fork/app' })]],
    ['mismatched head repository', [candidateFor(job, { headRepository: 'other/app' })]],
    ['url on another repository', [candidateFor(job, { url: 'https://github.com/other/app/pull/42' })]],
    ['older than integration row', [candidateFor(job, { createdAt: new Date(rowBefore.created_at - 60_000).toISOString() })]],
    ['unrelated commit history', [candidateFor(job, { headRefOid: unrelatedSha })]],
  ];

  forgeState.login = 'ai-bot';
  for (const [label, candidates] of rejectedSets) {
    forgeState.pullRequests = candidates;
    const res = await call('POST', `/api/tasks/${job.task.id}/pull-request/reconcile`, {});
    assert.equal(res.status, 409, label);
    assert.equal(res.json.code, 'pr_refused', label);
    assert.equal(dbApi.getIntegrationById(job.integrationId!)!.state, 'branch', label);
  }

  // Account mismatch, busy lock, and sec/ embargo branches also fail closed.
  forgeState.login = 'intruder';
  forgeState.pullRequests = [candidateFor(job)];
  const wrongAccount = await call('POST', `/api/tasks/${job.task.id}/pull-request/reconcile`, {});
  assert.equal(wrongAccount.status, 409);
  assert.equal(wrongAccount.json.code, 'pr_refused');
  forgeState.login = 'ai-bot';

  const release = claimIntegrationBusy(repo, job.branch);
  assert.ok(release);
  try {
    const busy = await call('POST', `/api/tasks/${job.task.id}/pull-request/reconcile`, {});
    assert.equal(busy.status, 409);
    assert.equal(busy.json.code, 'pr_open_busy');
  } finally {
    release();
  }

  const embargo = prJob({ prefix: 'sec/embargo-' });
  forgeState.pullRequests = [candidateFor(embargo)];
  const secRes = await call('POST', `/api/tasks/${embargo.task.id}/pull-request/reconcile`, {});
  assert.equal(secRes.status, 409);
  assert.equal(secRes.json.code, 'pr_refused');

  // And pullRequestCloseRefusal still blocks closing the un-reconciled PR task.
  assert.equal((await closeDone(job)).status, 409);
  assert.equal(dbApi.getIntegrationById(job.integrationId!)!.state, 'branch');
});

test('anonymous callers are refused on every HTTP reconcile endpoint without changing integration state', async () => {
  const job = prJob();
  forgeState.login = 'ai-bot';
  forgeState.pullRequests = [candidateFor(job)];

  for (const path of [
    `/api/tasks/${job.task.id}/pull-request/reconcile`,
    `/api/series/${job.seriesId}/pull-request/reconcile`,
    `/api/kanban/landings/${job.integrationId!}/reconcile`,
  ]) {
    const res = await call('POST', path, {}, false);
    assert.equal(res.status, 401, path);
  }
  assert.equal(dbApi.getIntegrationById(job.integrationId!)!.state, 'branch');
});

