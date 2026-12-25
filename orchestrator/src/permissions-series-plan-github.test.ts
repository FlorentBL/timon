/**
 * A Kanban pipeline with an `open_pr` step lands its job through a pull
 * request (slice 4 of the custom pipelines): the planner gives the job its
 * integration branch and the pull request task even in a project that merges
 * locally, refuses the plan when the project names no forge setting, records
 * the choice for the dispatcher and the pull request opening, and leaves the
 * built-ins' plans exactly as they were.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeHomeOnExit } from '../tests/helpers/test-home.js';

const TMP_HOME = mkdtempSync(join(tmpdir(), 'timon-series-plan-github-test-'));
process.env.TIMON_HOME = TMP_HOME;
removeHomeOnExit(TMP_HOME);

const { requestPermission, listPending, resolvePermission } = await import('./permissions.js');
const { dbApi } = await import('./db.js');
const { agentDir } = await import('./paths.js');
const { updateProjectIntegration } = await import('./project-integration.js');
const { seriesPlanCommands, planPartPipelineIds } = await import('./series-plan.js');
const { createKanbanPipeline } = await import('./kanban-pipelines.js');
const { plannedLanding, projectLanding } = await import('./dispatcher.js');
const { pullRequestSetting } = await import('./pr-open.js');
const { planLandingForm } = await import('./plan-landing.js');
const { prepareSeriesBranch } = await import('./series-integration.js');

const repo = mkdtempSync(join(tmpdir(), 'timon-plan-github-'));

function mkAgent(name: string, project: string): void {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify({ cwd: repo, role: 'orchestrator', project }));
  writeFileSync(join(agentDir(name), 'system-prompt.md'), 'Test');
}

/** code → review → merge, then the job opens its pull request and waits for its merge. */
function forgeSteps(): unknown[] {
  return [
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
    { id: 'pr', kind: 'open_pr', role: 'merge', scope: 'job', createdBy: 'pilot' },
    { id: 'merged', kind: 'wait_remote_merge', scope: 'job', proof: [{ id: 'pr_merged' }] },
  ];
}

const anyModel = () => [];
createKanbanPipeline({ id: 'to-forge', name: 'To the forge', steps: forgeSteps() }, null, { checkModels: anyModel });
createKanbanPipeline({ id: 'stays-here', name: 'Stays here', steps: forgeSteps().slice(0, 3) }, null, { checkModels: anyModel });
// Opens its pull request and ends there: another set of GitHub steps.
createKanbanPipeline({ id: 'opens-only', name: 'Opens only', steps: forgeSteps().slice(0, 4) }, null, { checkModels: anyModel });

// A project that merges locally but names its forge; another that names none.
dbApi.upsertProject('gh-ready', { cwd: repo });
updateProjectIntegration('gh-ready', { account: 'octocat', remote_url: 'https://github.com/acme/app.git' });
dbApi.upsertProject('gh-bare', { cwd: repo });
// One whose push URL is a local path: no GitHub repository to open a pull request on.
dbApi.upsertProject('gh-path', { cwd: repo });
updateProjectIntegration('gh-path', { account: 'octocat', remote_url: '/srv/git/app.git' });
mkAgent('gh-ready.main', 'gh-ready');
mkAgent('gh-bare.main', 'gh-bare');
mkAgent('gh-path.main', 'gh-path');

const form = { form: { kind: 'series_plan', chantier: 'Forge job', volets: [{ title: 'Front' }, { title: 'Core', group: 'core' }] } };
const volets = form.form.volets;

let asked = 0;

async function answer(mission: string, agent: string, plan: Record<string, unknown>, chantier?: string) {
  if (!dbApi.getMission(mission)) dbApi.createMission(mission, agent, 'job');
  const input = chantier ? { form: { ...form.form, chantier } } : form;
  const pending = requestPermission({ mission_id: mission, agent, tool_name: 'ask_user', input, tool_use_id: `tu-${mission}-${(asked += 1)}` });
  resolvePermission(listPending(mission)[0]!.id, { behavior: 'allow', updatedInput: { plan: { mode: 'kanban-full', roles: {}, ...plan } } });
  return pending;
}

type Allowed = { commands: string[]; integration?: { mode: string; branch: string; base_ref: string; note: string } };

test('a pipeline with open_pr lands the job of a project that merges locally through a pull request', async () => {
  const decision = await answer('gh-1', 'gh-ready.main', { pipeline: 'to-forge' });
  assert.equal(decision.behavior, 'allow');
  const out = (decision.behavior === 'allow' ? decision.updatedInput : {}) as Allowed;
  assert.deepEqual(out.integration && { mode: out.integration.mode, branch: out.integration.branch, base_ref: out.integration.base_ref }, {
    mode: 'pr', branch: 'feat/forge-job', base_ref: 'origin/main',
  });
  assert.match(out.integration!.note, /This job's pipeline lands it through a pull request into origin\/main \(project gh-ready otherwise merges locally\)/);
  // The very commands of a project that lands through pull requests.
  assert.deepEqual(out.commands, seriesPlanCommands(
    { mode: 'kanban-full', roles: {}, pipeline: 'to-forge' }, volets, { branch: 'feat/forge-job', chantier: 'Forge job' },
  ));
  assert.match(out.commands.at(-1)!, /^timon task create --type merge --landing pr --base feat\/forge-job --deps <IDS of the code tasks> /);
  assert.ok(out.commands.filter((c) => c.includes('--type code')).every((c) => c.includes('--pipeline to-forge') && c.includes('--base feat/forge-job')));

  // Recorded for the dispatcher: the job's tasks start in `pr` mode, whatever the project says.
  const recorded = dbApi.getSeriesPlanLanding('gh-1');
  assert.equal(recorded?.mode, 'pr');
  assert.equal(recorded?.base_ref, 'origin/main');
  assert.equal(plannedLanding({ base_branch: 'feat/forge-job', series_id: 'gh-1' })?.mode, 'pr');
  assert.deepEqual(projectLanding({ project: 'gh-ready', agent_name: 'gh-ready.main', base_branch: 'feat/forge-job', title: 'Front', series_id: 'gh-1' }), {
    kind: 'integration', mode: 'pr', baseRef: 'origin/main', branch: 'feat/forge-job',
  });
  // Without the record, the same task of the project merges locally, as always.
  assert.deepEqual(projectLanding({ project: 'gh-ready', agent_name: 'gh-ready.main', base_branch: null, title: 'Front' }), { kind: 'local' });
});

test('the pull request opening accepts the setting of a job the planner landed through one, and only that job', () => {
  const planned = dbApi.recordIntegration({ repo, branch: 'feat/forge-job', remote: 'origin', target: 'main', mode: 'pr', project: 'gh-ready', seriesId: 'gh-1' });
  const resolved = pullRequestSetting(planned, 'gh-ready');
  assert.ok(!('refusal' in resolved), 'refusal' in resolved ? resolved.refusal : '');
  assert.equal('refusal' in resolved ? null : resolved.repository, 'acme/app');

  const other = dbApi.recordIntegration({ repo, branch: 'feat/by-hand', remote: 'origin', target: 'main', mode: 'pr', project: 'gh-ready', seriesId: 'gh-elsewhere' });
  const refused = pullRequestSetting(other, 'gh-ready');
  assert.ok('refusal' in refused);
  assert.match('refusal' in refused ? refused.refusal : '', /does not land through pull requests \(mode "local"\)/);
});

test('a group whose pipeline opens a pull request lands the whole job through it', async () => {
  const decision = await answer('gh-2', 'gh-ready.main', { groups: { core: { pipeline: 'to-forge' } } });
  assert.equal(decision.behavior, 'allow');
  const out = (decision.behavior === 'allow' ? decision.updatedInput : {}) as Allowed;
  assert.equal(out.integration?.mode, 'pr');
  assert.match(out.commands.at(-1)!, /--landing pr/);
  // A series pipeline every part replaces does not count.
  assert.deepEqual(planPartPipelineIds({ mode: 'kanban-full', pipeline: 'to-forge', groups: { core: { pipeline: 'full' } } }, [{ title: 'A', group: 'core' }]), []);
  assert.deepEqual(planPartPipelineIds({ mode: 'kanban-full', pipeline: 'to-forge', groups: { core: { pipeline: 'stays-here' } } }, volets), ['stays-here', 'to-forge']);
});

test('a project with no forge setting refuses the plan, naming the setting to fill', async () => {
  const decision = await answer('gh-3', 'gh-bare.main', { pipeline: 'to-forge' });
  assert.equal(decision.behavior, 'deny');
  const message = decision.behavior === 'deny' ? decision.message : '';
  assert.match(message, /opens a pull request, which this project cannot do yet: project gh-bare names no GitHub account/);
  assert.match(message, /`account` with `timon project set-integration gh-bare`/);
  assert.equal(dbApi.getSeriesPlanLanding('gh-3'), undefined, 'nothing recorded');
});

test('a pipeline without open_pr and the built-ins keep the project\'s own landing, to the byte', async () => {
  for (const [mission, pipeline] of [['gh-4', 'stays-here'], ['gh-5', undefined]] as const) {
    const decision = await answer(mission, 'gh-ready.main', pipeline ? { pipeline } : {});
    assert.equal(decision.behavior, 'allow');
    const out = (decision.behavior === 'allow' ? decision.updatedInput : {}) as Allowed;
    assert.equal(out.integration, undefined, mission);
    assert.deepEqual(out.commands, seriesPlanCommands({ mode: 'kanban-full', roles: {}, ...(pipeline ? { pipeline } : {}) }, volets), mission);
    assert.equal(dbApi.getSeriesPlanLanding(mission), undefined, mission);
  }
});

test('the planner card learns what a pull request would be in a project that merges locally', () => {
  dbApi.createMission('gh-form', 'gh-ready.main', 'job');
  const ready = planLandingForm('gh-ready.main', 'Forge job', null, 'gh-form');
  assert.deepEqual(ready?.pull_request, { base_ref: 'origin/main' });
  dbApi.createMission('gh-form-bare', 'gh-bare.main', 'job');
  const bare = planLandingForm('gh-bare.main', 'Forge job', null, 'gh-form-bare');
  assert.match(bare?.pull_request?.refusal ?? '', /names no GitHub account/);
});

test('groups whose pipelines end the job differently are refused, in either order, naming both', async () => {
  for (const [mission, series, core] of [['gh-6', 'to-forge', 'opens-only'], ['gh-7', 'opens-only', 'to-forge']] as const) {
    const decision = await answer(mission, 'gh-ready.main', { pipeline: series, groups: { core: { pipeline: core } } });
    assert.equal(decision.behavior, 'deny', mission);
    const message = decision.behavior === 'deny' ? decision.message : '';
    assert.match(message, /land the same job differently: pipeline opens-only ends the job with open_pr, but pipeline to-forge ends it with open_pr, wait_remote_merge/, mission);
    assert.equal(dbApi.getSeriesPlanLanding(mission), undefined, mission);
  }
  // A group with no GitHub step has no say: the other one decides.
  const decision = await answer('gh-8', 'gh-ready.main', { pipeline: 'stays-here', groups: { core: { pipeline: 'to-forge' } } }, 'Mixed job');
  assert.equal(decision.behavior, 'allow');
  const frozen = dbApi.getJobPullRequestPlan('gh-ready', repo, 'feat/mixed-job');
  assert.deepEqual(JSON.parse(frozen?.github_steps ?? '[]').map((s: { kind: string }) => s.kind), ['open_pr', 'wait_remote_merge']);
});

test('two successive jobs of one series in a project that merges locally both keep their pull request', async () => {
  const first = await answer('gh-9', 'gh-ready.main', { pipeline: 'to-forge' }, 'First job');
  const second = await answer('gh-9', 'gh-ready.main', { pipeline: 'to-forge' }, 'Second job');
  assert.equal(first.behavior, 'allow');
  assert.equal(second.behavior, 'allow');
  // The series' latest plan names the second branch only.
  assert.equal(dbApi.getSeriesPlanLanding('gh-9')?.branch, 'feat/second-job');
  for (const branch of ['feat/first-job', 'feat/second-job']) {
    const record = dbApi.getJobPullRequestPlan('gh-ready', repo, branch);
    assert.equal(record?.forced, 1, branch);
    const row = dbApi.recordIntegration({ repo, branch, remote: 'origin', target: 'main', mode: 'pr', project: 'gh-ready', seriesId: 'gh-9' });
    const setting = pullRequestSetting(row, 'gh-ready');
    assert.ok(!('refusal' in setting), `${branch}: ${'refusal' in setting ? setting.refusal : ''}`);
  }
  // The first job's pull request task, dispatched after the second plan, still lands through it.
  assert.deepEqual(projectLanding({ project: 'gh-ready', agent_name: 'gh-ready.main', base_branch: 'feat/first-job', title: 'Pull request', series_id: 'gh-9' }), {
    kind: 'integration', mode: 'pr', baseRef: 'origin/main', branch: 'feat/first-job',
  });
});

test('a job planned again keeps the GitHub steps it was planned with', async () => {
  assert.equal((await answer('gh-11', 'gh-ready.main', { pipeline: 'to-forge' }, 'Kept job')).behavior, 'allow');
  // The same series opens its plan again: the job under way carries on, on its branch.
  const changed = await answer('gh-11', 'gh-ready.main', { pipeline: 'opens-only' }, 'Kept job');
  assert.equal(changed.behavior, 'deny');
  assert.match(changed.behavior === 'deny' ? changed.message : '', /The job on feat\/kept-job was planned to end with open_pr, wait_remote_merge, and the pipeline chosen now ends it with open_pr/);
  assert.equal((await answer('gh-11', 'gh-ready.main', { pipeline: 'to-forge' }, 'Kept job')).behavior, 'allow');
});

test('a push URL that names no GitHub repository refuses the plan now, and the planner card says so', async () => {
  const decision = await answer('gh-10', 'gh-path.main', { pipeline: 'to-forge' });
  assert.equal(decision.behavior, 'deny');
  assert.match(decision.behavior === 'deny' ? decision.message : '', /project gh-path has a push URL that names no GitHub repository \(owner\/name\)/);
  dbApi.createMission('gh-form-path', 'gh-path.main', 'job');
  assert.match(planLandingForm('gh-path.main', 'Forge job', null, 'gh-form-path')?.pull_request?.refusal ?? '', /names no GitHub repository/);
});

/** A part of the series' job that started on `branch` and is not finished: the job under way. */
function underWay(mission: string, branch: string): void {
  dbApi.createTask(`${mission}-part`, 'Front', 'gh-ready.main', {
    type: 'code', project: 'gh-ready', baseBranch: branch, integrationMode: 'pr', baseRef: 'origin/main', seriesId: mission,
  });
}

test('a plan that goes on with a job of a project that merges locally carries its pull request forward, with no GitHub step of its own', async () => {
  assert.equal((await answer('gh-12', 'gh-ready.main', { pipeline: 'to-forge' }, 'Carried job')).behavior, 'allow');
  underWay('gh-12', 'feat/carried-job');
  const frozenBefore = dbApi.getJobPullRequestPlan('gh-ready', repo, 'feat/carried-job')?.github_steps;
  // A pipeline without GitHub steps, then a built-in: the job keeps landing through its pull request.
  for (const pipeline of ['stays-here', undefined]) {
    const decision = await answer('gh-12', 'gh-ready.main', pipeline ? { pipeline } : {}, 'Carried job');
    assert.equal(decision.behavior, 'allow', String(pipeline));
    const out = (decision.behavior === 'allow' ? decision.updatedInput : {}) as Allowed;
    assert.deepEqual(out.integration && { mode: out.integration.mode, branch: out.integration.branch, base_ref: out.integration.base_ref }, {
      mode: 'pr', branch: 'feat/carried-job', base_ref: 'origin/main',
    }, String(pipeline));
    assert.match(out.commands.at(-1)!, /^timon task create --type merge --landing pr --base feat\/carried-job /, String(pipeline));
    assert.ok(out.commands.filter((c) => c.includes('--type code')).every((c) => c.includes('--base feat/carried-job')), String(pipeline));
    const recorded = dbApi.getSeriesPlanLanding('gh-12');
    assert.deepEqual(recorded && { mode: recorded.mode, branch: recorded.branch, base_ref: recorded.base_ref }, {
      mode: 'pr', branch: 'feat/carried-job', base_ref: 'origin/main',
    });
    const frozen = dbApi.getJobPullRequestPlan('gh-ready', repo, 'feat/carried-job');
    assert.equal(frozen?.forced, 1);
    assert.equal(frozen?.github_steps, frozenBefore, 'the steps it was planned with');
  }
});

test('a plan that goes on with a job under way with other GitHub steps is refused before anything is recorded', async () => {
  assert.equal((await answer('gh-13', 'gh-ready.main', { pipeline: 'to-forge' }, 'Guarded job')).behavior, 'allow');
  underWay('gh-13', 'feat/guarded-job');
  const landingBefore = dbApi.getSeriesPlanLanding('gh-13');
  const frozenBefore = dbApi.getJobPullRequestPlan('gh-ready', repo, 'feat/guarded-job');
  const decision = await answer('gh-13', 'gh-ready.main', { pipeline: 'opens-only' }, 'Another name');
  assert.equal(decision.behavior, 'deny');
  assert.match(decision.behavior === 'deny' ? decision.message : '',
    /The job on feat\/guarded-job was planned to end with open_pr, wait_remote_merge, and the pipeline chosen now ends it with open_pr\b/);
  assert.deepEqual(dbApi.getSeriesPlanLanding('gh-13'), landingBefore);
  assert.deepEqual(dbApi.getJobPullRequestPlan('gh-ready', repo, 'feat/guarded-job'), frozenBefore);
});

test('a job of a project that merges locally, replanned as sequential, gets its pull request branch through the generated command', async () => {
  assert.equal((await answer('gh-14', 'gh-ready.main', { pipeline: 'to-forge' }, 'Sequential replan')).behavior, 'allow');
  underWay('gh-14', 'feat/sequential-replan');
  const decision = await answer('gh-14', 'gh-ready.main', { mode: 'sequential-here' }, 'Sequential replan');
  assert.equal(decision.behavior, 'allow');
  const out = (decision.behavior === 'allow' ? decision.updatedInput : {}) as Allowed;
  assert.equal(out.integration?.mode, 'pr');
  // The command named after the job's landing, the one its note names too.
  const branchCommand = out.commands.find((c) => /^timon (pr|job) branch /.test(c));
  assert.equal(branchCommand, 'timon pr branch feat/sequential-replan');
  assert.match(out.integration!.note, /`timon pr branch`/);
  assert.match(out.commands.at(-1)!, /^timon task create --type merge --landing pr --base feat\/sequential-replan /);

  // Run what the command runs (`pr-routes.ts`), the remote faked: the branch
  // is cut from the remote base the planner froze and recorded as `pr`.
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), 'hello\n');
  git('add', 'README.md');
  git('commit', '-q', '-m', 'init');
  const sha = git('rev-parse', 'HEAD');
  const asked: Array<{ branch: string; baseRef: string }> = [];
  const result = await prepareSeriesBranch('gh-14', branchCommand!.slice('timon pr branch '.length), {
    ensureBranch: async (at, opts) => {
      asked.push({ branch: opts.branch, baseRef: opts.baseRef });
      git('branch', opts.branch, sha);
      return { ok: true, created: true, sha, remote: 'origin', target: 'main' };
    },
  });
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(asked, [{ branch: 'feat/sequential-replan', baseRef: 'origin/main' }]);
  assert.equal(result.base_ref, 'origin/main');
  const row = dbApi.getIntegration(repo, 'feat/sequential-replan');
  assert.deepEqual(row && { mode: row.mode, remote: row.remote, target: row.target }, { mode: 'pr', remote: 'origin', target: 'main' });

  // Without the frozen pull request, the same record in that project gets no branch.
  dbApi.createMission('gh-15', 'gh-ready.main', 'job');
  dbApi.setSeriesPlanLanding('gh-15', {
    project: 'gh-ready', repo, branch: 'feat/never-frozen', branch_kind: null, mode: 'pr', base_ref: 'origin/main', finish: 'merge',
  });
  const refused = await prepareSeriesBranch('gh-15', 'feat/never-frozen', {
    ensureBranch: async () => { throw new Error('never asked'); },
  });
  assert.equal(!refused.ok && refused.code, 'series_branch_not_pr');
});
