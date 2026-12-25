/**
 * The GitHub steps of a job's pipeline (`job-github-steps.ts`): where a job
 * stands, when its dependents are released, and what a failing step does with
 * `onFail`: `repair` asks exactly one repair per head within `REPAIR_CAP` and
 * then tells the job's people once, `ask` never asks one. The forge is a fake:
 * nothing leaves this machine.
 */
import './test-home.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { db, dbApi, type IntegrationRow } from './db.js';
import type { FailedCheckLogOutcome, PullRequestChecks } from './host/forge.js';
import { createKanbanPipeline } from './kanban-pipelines.js';
import { REPAIR_CAP, type RepairDeps } from './landing-repair.js';
import { checksOfCurrentHead, parseStoredChecks, refreshIntegrationChecks, type PreviewDeps } from './integration-preview.js';
import { updateProjectIntegration } from './project-integration.js';
import {
  advanceJobGithubSteps, jobGithubStage, jobGithubSteps, releasedBeforeLanding, type JobGithubSteps,
} from './job-github-steps.js';
import { chainLanding } from './chain-landing.js';
import { freezeSteps, githubPolicyText } from './job-landing-policy.js';

const SLUG = 'gh-steps';
dbApi.upsertProject(SLUG, { cwd: '/nonexistent/gh-steps-repo' });
updateProjectIntegration(SLUG, { mode: 'pr', account: 'ai-bot', remote_url: 'git@github.com:acme/app.git' });

const CHAIN = [
  { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
  {
    id: 'review', kind: 'review', role: 'review',
    output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
    proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
    on: { pass: 'merge', fail: 'code' },
  },
  {
    id: 'merge', kind: 'merge', role: 'merge', terminal: true,
    output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }],
  },
];
const OPEN = { id: 'pr', kind: 'open_pr', role: 'merge', scope: 'job', createdBy: 'pilot' };
const CHECKS = (onFail?: string) => ({ id: 'checks', kind: 'wait_checks', scope: 'job', proof: [{ id: 'checks_green' }], ...(onFail ? { onFail } : {}) });
const REVIEW = (onFail?: string) => ({ id: 'remote-review', kind: 'wait_remote_review', scope: 'job', ...(onFail ? { onFail } : {}) });
const MERGED = { id: 'merged', kind: 'wait_remote_merge', scope: 'job', proof: [{ id: 'pr_merged' }] };

const opts = { checkModels: () => [] };
createKanbanPipeline({ id: 'repairs', name: 'Repairs', steps: [...CHAIN, OPEN, CHECKS('repair'), REVIEW('repair'), MERGED] }, null, opts);
createKanbanPipeline({ id: 'asks', name: 'Asks', steps: [...CHAIN, OPEN, CHECKS(), REVIEW('ask'), MERGED] }, null, opts);
createKanbanPipeline({ id: 'opens-only', name: 'Opens only', steps: [...CHAIN, OPEN, CHECKS()] }, null, opts);
createKanbanPipeline({ id: 'opens-bare', name: 'Opens bare', steps: [...CHAIN, OPEN] }, null, opts);
createKanbanPipeline({ id: 'merges-remote', name: 'Merges remote', steps: [...CHAIN, OPEN, MERGED] }, null, opts);

let jobs = 0;

/** A finished part on `pipeline`, its branch's pull request open at `head`. */
function job(pipeline: string, head = 'a'.repeat(40), more: readonly string[] = []): { row: IntegrationRow; code: string } {
  jobs += 1;
  const branch = `feat/steps-${jobs}`;
  const series = randomUUID();
  let code = '';
  // One code root per group, started in the order given: the first freezes first.
  for (const [n, each] of [pipeline, ...more].entries()) {
    const id = randomUUID();
    if (n === 0) code = id;
    dbApi.createTask(id, `Part ${jobs}.${n}`, 'acme.coder', {
      type: 'code', pipeline: each, project: SLUG, baseBranch: branch, integrationMode: 'pr', baseRef: 'origin/main', seriesId: series,
    });
    // The first start freezes the pipeline the chain follows.
    const mission = randomUUID();
    dbApi.createMission(mission, 'acme.coder', 'part');
    dbApi.assignTaskMission(id, mission);
    dbApi.updateTaskStatus(id, 'DONE', { doneComment: 'done' });
  }
  const row = dbApi.recordIntegration({ repo: '/nonexistent/gh-steps-repo', branch, remote: 'origin', target: 'main', mode: 'pr', project: SLUG, seriesId: series });
  dbApi.markIntegrationOpen(row.id, { number: 100 + jobs, url: `https://github.com/acme/app/pull/${100 + jobs}`, headSha: head });
  return { row: dbApi.getIntegrationById(row.id)!, code };
}

function viewOf(extra: Partial<PullRequestChecks> = {}): PullRequestChecks {
  return {
    state: 'open', draft: false, mergeable: 'mergeable', review: null, mergeStateStatus: 'blocked',
    title: 'Job', body: '', labels: [], closingIssues: [], headSha: null,
    checks: [
      { name: 'unit', status: 'fail', url: 'https://github.com/acme/app/actions/runs/1/job/11' },
      { name: 'lint', status: 'pass', url: null },
    ],
    ...extra,
  };
}

let view = viewOf();
let now = 1_000_000;

/** The head the forge reports: the one the job records, unless a test says otherwise. */
const recordedHead = (number: number): string | null =>
  dbApi.listOpenIntegrations().find((r) => r.pr_number === number)?.head_sha ?? null;
let forgeHead: (number: number) => string | null = recordedHead;

const forge = () => ({
  async login() { return { ok: true as const, login: 'ai-bot' }; },
  async createPullRequest(): Promise<never> { throw new Error('the steps never open a pull request'); },
  async pullRequestChecks(_repo: string, number: number) { return { ok: true as const, view: { ...view, headSha: forgeHead(number) } }; },
  async pullRequestReviewThreads() { return { ok: true as const, threads: [], unresolved: 0, truncated: false }; },
  async pullRequestReviews() { return { ok: true as const, reviews: [], truncated: false }; },
  async failedCheckLog(): Promise<FailedCheckLogOutcome> { return { ok: true, log: { tail: 'npm ERR! test failed', truncated: false } }; },
});

const told: string[] = [];
const deps = {
  // Each pass reads the forge again: the clock moves past the shared interval.
  preview: { forge, now: () => (now += 60_000) } as PreviewDeps,
  repairs: { forge } as RepairDeps,
  notify: (row: IntegrationRow) => { told.push(row.branch); },
};

function repairsOf(row: IntegrationRow) {
  return dbApi.listLandingRepairs(row.id);
}

function only(row: IntegrationRow) {
  return async () => {
    const result = await advanceJobGithubSteps(deps);
    return result.get(row.id);
  };
}

/** Closes every running repair of `row`, as the landing does once its chain is pushed. */
function settle(row: IntegrationRow, state: 'pushed' | 'unchanged' = 'unchanged'): void {
  for (const r of repairsOf(row)) if (r.state === 'running') dbApi.finishLandingRepair(r.id, state, { headAfter: null, error: null });
}

test('the stage follows the steps in order, from the stored checks', () => {
  const steps: JobGithubSteps = jobGithubSteps(job('repairs').row)!;
  const stored = (items: { status: 'pass' | 'fail' | 'pending' | 'skipped' }[], review: 'approved' | 'changes_requested' | null = null) => ({
    read_at: 1, state: 'open' as const, draft: false, mergeable: 'mergeable' as const, review, title: '', body: '',
    items: items.map((i, n) => ({ name: `c${n}`, url: null, ...i })), merge_state: 'clean' as const, labels: [], closing_issues: [], unresolved_threads: null,
  });
  assert.equal(jobGithubStage({ state: 'branch' }, steps, null), 'open_pr');
  assert.equal(jobGithubStage({ state: 'open' }, steps, null), 'wait_checks');
  assert.equal(jobGithubStage({ state: 'open' }, steps, stored([{ status: 'pass' }, { status: 'pending' }])), 'wait_checks');
  assert.equal(jobGithubStage({ state: 'open' }, steps, stored([{ status: 'pass' }, { status: 'skipped' }])), 'wait_remote_review');
  assert.equal(jobGithubStage({ state: 'open' }, steps, stored([{ status: 'pass' }], 'approved')), 'wait_remote_merge');
  assert.equal(jobGithubStage({ state: 'merged' }, steps, null), 'landed');
  assert.equal(jobGithubStage({ state: 'closed' }, steps, null), 'closed');
  // Without the merge step, the job ends once its last step is met.
  const { wait_remote_merge: _merge, ...early } = steps;
  assert.equal(jobGithubStage({ state: 'open' }, early, stored([{ status: 'pass' }], 'approved')), 'released');
  // A job of a built-in has no GitHub step.
  const plain = randomUUID();
  dbApi.createTask(plain, 'plain', 'acme.coder', { type: 'code', pipeline: 'full', project: SLUG, baseBranch: 'feat/plain', integrationMode: 'pr', baseRef: 'origin/main' });
  const plainRow = dbApi.recordIntegration({ repo: '/nonexistent/gh-steps-repo', branch: 'feat/plain', remote: 'origin', target: 'main', mode: 'pr', project: SLUG });
  assert.equal(jobGithubSteps(plainRow), null);
});

test('onFail repair asks exactly one repair per head, then waits for it', async () => {
  view = viewOf();
  const { row } = job('repairs');
  const pass = only(row);
  assert.equal(await pass(), 'requested');
  const asked = repairsOf(row);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.kind, 'checks');
  assert.equal(asked[0]!.created_by, null, 'the pipeline asked it, not a person');
  const task = dbApi.getTask(asked[0]!.task_id)!;
  assert.match(task.description ?? '', /<untrusted-data>/, 'the same brief as a person\'s repair');
  assert.equal(await pass(), 'busy', 'one at a time');
  // The repair ended without changing the head: no second one on the same head.
  settle(row);
  assert.equal(await pass(), 'tried');
  assert.equal(repairsOf(row).length, 1);
  // The branch moved: the checks of the new head failing ask again.
  dbApi.markIntegrationOpen(row.id, { number: row.pr_number!, url: row.pr_url!, headSha: 'b'.repeat(40) });
  db.prepare(`UPDATE integrations SET state = 'open', head_sha = ? WHERE id = ?`).run('b'.repeat(40), row.id);
  assert.equal(await pass(), 'requested');
  assert.equal(repairsOf(row).length, 2);
});

test('a review asking for changes is repaired from its comments once the checks are green', async () => {
  view = viewOf({ checks: [{ name: 'unit', status: 'pass', url: null }], review: 'changes_requested' });
  const { row } = job('repairs');
  assert.equal(await only(row)(), 'requested');
  assert.equal(repairsOf(row)[0]!.kind, 'comments');
  // Approved: the job waits for its merge, nothing more is asked.
  settle(row, 'pushed');
  view = viewOf({ checks: [{ name: 'unit', status: 'pass', url: null }], review: 'approved' });
  assert.equal(await only(row)(), 'wait_remote_merge');
  assert.equal(repairsOf(row).length, 1);
});

test('the cap holds: past it, nothing is asked and the job\'s people are told once', async () => {
  view = viewOf();
  const { row } = job('repairs');
  for (let i = 0; i < REPAIR_CAP; i++) {
    dbApi.insertLandingRepair({ id: randomUUID(), integrationId: row.id, kind: 'checks', taskId: randomUUID(), headBefore: `${i}`.repeat(40), createdBy: 'person' });
  }
  settle(row);
  told.length = 0;
  assert.equal(await only(row)(), 'exhausted');
  assert.equal(await only(row)(), 'exhausted');
  assert.equal(repairsOf(row).length, REPAIR_CAP);
  assert.deepEqual(told, [row.branch], 'told once, across passes');
});

test('onFail ask never asks a repair', async () => {
  view = viewOf({ review: 'changes_requested' });
  const { row } = job('asks');
  assert.equal(await only(row)(), 'wait_checks');
  view = viewOf({ checks: [{ name: 'unit', status: 'pass', url: null }], review: 'changes_requested' });
  assert.equal(await only(row)(), 'wait_remote_review');
  assert.equal(repairsOf(row).length, 0);
});

test('with wait_remote_merge the dependents wait for the merge; without it, for the last step', async () => {
  view = viewOf({ checks: [{ name: 'unit', status: 'pass', url: null }], review: 'approved' });
  const held = job('repairs');
  await advanceJobGithubSteps(deps);
  const heldRow = dbApi.getIntegrationById(held.row.id)!;
  assert.equal(releasedBeforeLanding(heldRow), false, 'wait_remote_merge holds them until the merge');
  assert.equal(chainLanding(dbApi.getTask(held.code)!), 'integrated');

  view = viewOf({ checks: [{ name: 'unit', status: 'pending', url: null }] });
  const early = job('opens-only');
  await advanceJobGithubSteps(deps);
  assert.equal(releasedBeforeLanding(dbApi.getIntegrationById(early.row.id)!), false, 'its checks still run');
  view = viewOf({ checks: [{ name: 'unit', status: 'pass', url: null }] });
  await advanceJobGithubSteps(deps);
  assert.equal(releasedBeforeLanding(dbApi.getIntegrationById(early.row.id)!), true, 'its last step is met');
  // A closed pull request never releases anything.
  dbApi.markIntegrationClosed(early.row.id);
  assert.equal(releasedBeforeLanding(dbApi.getIntegrationById(early.row.id)!), false);
});

test('a job whose groups disagree on their GitHub steps follows none of them, in either order: its dependents wait for the merge', async () => {
  // Checks green and approved: a job ending at its opening would be released.
  view = viewOf({ checks: [{ name: 'unit', status: 'pass', url: null }], review: 'approved' });
  for (const order of [['opens-bare', 'merges-remote'], ['merges-remote', 'opens-bare']]) {
    const { row } = job(order[0]!, 'a'.repeat(40), order.slice(1));
    assert.equal(jobGithubSteps(row), null, order.join(' then '));
    await advanceJobGithubSteps(deps);
    assert.equal(releasedBeforeLanding(dbApi.getIntegrationById(row.id)!), false, order.join(' then '));
  }
});

test('the planner\'s frozen steps decide for the job, whatever order its groups start in', async () => {
  view = viewOf({ checks: [{ name: 'unit', status: 'pass', url: null }], review: 'approved' });
  const merging = jobGithubSteps(job('merges-remote').row)!;
  const opening = jobGithubSteps(job('opens-bare').row)!;
  for (const [frozen, released] of [[merging, false], [opening, true]] as const) {
    for (const order of [['opens-bare', 'merges-remote'], ['merges-remote', 'opens-bare']]) {
      const { row } = job(order[0]!, 'a'.repeat(40), order.slice(1));
      dbApi.setJobPullRequestPlan({
        project: SLUG, branch: row.branch, repo: row.repo, series_id: row.series_id, base_ref: 'origin/main', forced: 0,
        github_steps: freezeSteps(frozen),
      });
      assert.equal(githubPolicyText(jobGithubSteps(row)!), githubPolicyText(frozen), order.join(' then '));
      await advanceJobGithubSteps(deps);
      assert.equal(releasedBeforeLanding(dbApi.getIntegrationById(row.id)!), released, `${githubPolicyText(frozen)}: ${order.join(' then ')}`);
    }
  }
});

test('a reading that straddles a repair push is dropped: the old head\'s green checks never release a dependent', async () => {
  view = viewOf({ checks: [{ name: 'unit', status: 'pass', url: null }] });
  const { row } = job('opens-only', 'a'.repeat(40));
  // The forge answers the checks of head a, then the review threads only once
  // the test lets it: meanwhile a repair pushes head b.
  let threadsAsked!: () => void;
  const asked = new Promise<void>((resolve) => { threadsAsked = resolve; });
  let answerThreads!: () => void;
  const answered = new Promise<void>((resolve) => { answerThreads = resolve; });
  const slow = () => ({
    ...forge(),
    async pullRequestReviewThreads() {
      threadsAsked();
      await answered;
      return { ok: true as const, threads: [], unresolved: 0, truncated: false };
    },
  });
  const reading = refreshIntegrationChecks(row, { forge: slow, now: () => (now += 60_000) });
  await asked;
  assert.equal(dbApi.setIntegrationHead(row.id, 'b'.repeat(40)), true, 'the repair pushed');
  answerThreads();
  const out = await reading;
  assert.ok(out.ok);
  assert.equal(out.fresh, false, 'the reading of head a is not written');
  const after = dbApi.getIntegrationById(row.id)!;
  assert.equal(after.checks, null, 'the copy the push cleared stays cleared');
  assert.equal(releasedBeforeLanding(after), false, 'no dependent released on the old head');

  // The next reading describes head b: green there, the dependents go.
  await advanceJobGithubSteps(deps);
  const read = dbApi.getIntegrationById(row.id)!;
  assert.equal(checksOfCurrentHead(read)?.head_sha, 'b'.repeat(40));
  assert.equal(releasedBeforeLanding(read), true);
});

test('a stored reading of another head or pull request releases nothing and asks no repair', async () => {
  // The forge answers for a head the job does not record (a stale or foreign reading).
  forgeHead = () => 'c'.repeat(40);
  try {
    view = viewOf({ checks: [{ name: 'unit', status: 'pass', url: null }] });
    const green = job('opens-only');
    await advanceJobGithubSteps(deps);
    const greenRow = dbApi.getIntegrationById(green.row.id)!;
    assert.equal(parseStoredChecks(greenRow.checks)?.head_sha, 'c'.repeat(40), 'shown on the board as read');
    assert.equal(checksOfCurrentHead(greenRow), null);
    assert.equal(releasedBeforeLanding(greenRow), false);

    view = viewOf();
    const failing = job('repairs');
    assert.equal(await only(failing.row)(), 'wait_checks', 'failing checks of another head ask no repair');
    assert.equal(repairsOf(failing.row).length, 0);
  } finally {
    forgeHead = recordedHead;
  }
  // A copy stored for the right head but another pull request number counts for nothing either.
  view = viewOf({ checks: [{ name: 'unit', status: 'pass', url: null }] });
  const other = job('opens-only');
  await advanceJobGithubSteps(deps);
  const stored = parseStoredChecks(dbApi.getIntegrationById(other.row.id)!.checks)!;
  assert.equal(releasedBeforeLanding(dbApi.getIntegrationById(other.row.id)!), true);
  db.prepare('UPDATE integrations SET checks = ? WHERE id = ?').run(JSON.stringify({ ...stored, pr_number: 1 }), other.row.id);
  assert.equal(releasedBeforeLanding(dbApi.getIntegrationById(other.row.id)!), false);
  // A copy stored before the head was kept counts for nothing.
  const { pr_number: _n, head_sha: _h, ...legacy } = stored;
  db.prepare('UPDATE integrations SET checks = ? WHERE id = ?').run(JSON.stringify(legacy), other.row.id);
  assert.equal(releasedBeforeLanding(dbApi.getIntegrationById(other.row.id)!), false);
});
