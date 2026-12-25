/**
 * Slice 13b: a plan lands each pipeline as that pipeline says. The blocs sent
 * to one pipeline share its job branch, the blocs of another pipeline get
 * another (`feat/<topic>-<pipeline id>`), each branch with its own finishing
 * task, created once, by the round that leaves no bloc of that pipeline
 * waiting. A pipeline's landing comes from its definition, then the answer's
 * `landings` entry; a pipeline with none follows its project. An answer in
 * the earlier shape lands as before.
 *
 * `npm test -- src/series-plan-landings.test.ts`
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeHomeOnExit } from '../tests/helpers/test-home.js';

const TMP_HOME = mkdtempSync(join(tmpdir(), 'timon-series-plan-landings-'));
process.env.TIMON_HOME = TMP_HOME;
removeHomeOnExit(TMP_HOME);

const { requestPermission, resolvePermission, listPending } = await import('./permissions.js');
const { dbApi } = await import('./db.js');
const { agentDir } = await import('./paths.js');
const { updateProjectIntegration } = await import('./project-integration.js');
const { createKanbanPipeline } = await import('./kanban-pipelines.js');
const { validateSeriesPlanAnswer } = await import('./series-plan.js');

function git(repo: string, ...args: string[]): string {
  return execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe', encoding: 'utf8' }).trim();
}

function mkRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'timon-plan-landings-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  git(repo, 'add', 'a.txt');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'branch', 'feat/existing');
  return repo;
}

let projects = 0;
function mkProject(mode: 'pr' | 'local'): { slug: string; agent: string; repo: string } {
  const repo = mkRepo();
  const slug = `landings-${++projects}`;
  const agent = `${slug}.main`;
  dbApi.upsertProject(slug, { cwd: repo });
  mkdirSync(agentDir(agent), { recursive: true });
  writeFileSync(join(agentDir(agent), 'config.json'), JSON.stringify({ cwd: repo, role: 'orchestrator', project: slug }));
  writeFileSync(join(agentDir(agent), 'system-prompt.md'), 'Test');
  if (mode === 'pr') updateProjectIntegration(slug, { mode: 'pr', account: 'octocat' });
  else updateProjectIntegration(slug, { account: 'octocat', remote_url: 'https://github.com/acme/app.git' });
  return { slug, agent, repo };
}

/** code → review → merge, the shape of `full`. */
function chainSteps(): unknown[] {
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
  ];
}
const anyModel = () => [];
createKanbanPipeline({ id: 'plain', name: 'Plain', steps: chainSteps() }, null, { checkModels: anyModel });
createKanbanPipeline({ id: 'job-keep', name: 'Job keep', steps: chainSteps(), landing: { branch: 'job', finish: 'keep' } }, null, { checkModels: anyModel });
createKanbanPipeline({ id: 'job-merge', name: 'Job merge', steps: chainSteps(), landing: { branch: 'job', finish: 'merge' } }, null, { checkModels: anyModel });
createKanbanPipeline({ id: 'on-target', name: 'On target', steps: chainSteps(), landing: { branch: 'target' } }, null, { checkModels: anyModel });
createKanbanPipeline({
  id: 'to-forge', name: 'To the forge',
  steps: [...chainSteps(), { id: 'pr', kind: 'open_pr', role: 'merge', scope: 'job', createdBy: 'pilot' }],
}, null, { checkModels: anyModel });

type Integration = { pipeline?: string; mode: string; branch: string; base_ref: string; note: string; kind?: string; finish?: string; target?: string };
type Answered = {
  behavior: string; message?: string; commands: string[]; finish_later?: string;
  integration?: Integration; integrations?: Integration[];
};

let cards = 0;
async function plan(
  mission: string, agent: string, volets: { title: string }[], answer: Record<string, unknown>,
  form: Record<string, unknown> = {},
): Promise<Answered> {
  if (!dbApi.getMission(mission)) dbApi.createMission(mission, agent, 'job');
  const input = { form: { kind: 'series_plan', chantier: 'Landings', volets, ...form } };
  const pending = requestPermission({ mission_id: mission, agent, tool_name: 'ask_user', input, tool_use_id: `tu-${++cards}` });
  const card = listPending(mission).at(-1)!;
  resolvePermission(card.id, { behavior: 'allow', updatedInput: { plan: { mode: 'kanban-full', roles: {}, ...answer } } });
  const decision = await pending;
  if (decision.behavior !== 'allow') return { behavior: decision.behavior, message: decision.message, commands: [] };
  return { behavior: 'allow', ...(decision.updatedInput as Omit<Answered, 'behavior'>) };
}

const to = (pipeline: string) => ({ kind: 'pipeline', pipeline });
const codeTask = (out: Answered, title: string) => out.commands.find((c) => c.includes('--type code') && c.includes(`--title ${title}`));
const finishing = (out: Answered) => out.commands.filter((c) => c.includes('--landing'));

test('two pipelines in a project that lands through pull requests: two branches, two finishing tasks', async () => {
  const p = mkProject('pr');
  const out = await plan('pr-two', p.agent, [{ title: 'Front' }, { title: 'Billing' }], {
    blocs: { Front: to('full'), Billing: to('plain') },
  });
  assert.equal(out.behavior, 'allow', out.message);
  assert.match(String(codeTask(out, 'Front')), /--pipeline full --base feat\/landings /);
  assert.match(String(codeTask(out, 'Billing')), /--pipeline plain .*--base feat\/landings-plain /);
  assert.deepEqual(finishing(out).map((c) => c.match(/--landing pr --base (\S+) --deps (.+?) --title/)?.slice(1)), [
    ['feat/landings', '<IDS of the code tasks on feat/landings>'],
    ['feat/landings-plain', '<IDS of the code tasks on feat/landings-plain>'],
  ]);
  assert.equal(out.integration, undefined);
  assert.deepEqual(out.integrations?.map((i) => [i.pipeline, i.mode, i.branch, i.base_ref]), [
    ['full', 'pr', 'feat/landings', 'origin/main'],
    ['plain', 'pr', 'feat/landings-plain', 'origin/main'],
  ]);
  // Each branch is recorded with its pipeline.
  assert.deepEqual(dbApi.listSeriesPlanLandings('pr-two').map((r) => [r.branch, r.pipeline]).sort(), [
    ['feat/landings', 'full'], ['feat/landings-plain', 'plain'],
  ]);
});

test('two blocs on one pipeline share its branch, as before', async () => {
  const p = mkProject('pr');
  const out = await plan('pr-shared', p.agent, [{ title: 'Front' }, { title: 'Billing' }], {
    blocs: { Front: to('plain'), Billing: to('plain') },
  });
  assert.equal(out.behavior, 'allow', out.message);
  assert.match(String(codeTask(out, 'Front')), /--base feat\/landings /);
  assert.match(String(codeTask(out, 'Billing')), /--base feat\/landings /);
  assert.equal(finishing(out).length, 1);
  assert.equal(out.integration?.branch, 'feat/landings');
  assert.equal(out.integrations, undefined);
});

test('a project that merges locally: each pipeline lands as it says', async () => {
  const p = mkProject('local');
  // `full` follows the project (no branch), `job-keep` works on a branch kept at the end.
  const out = await plan('local-mixed', p.agent, [{ title: 'Front' }, { title: 'Billing' }], {
    blocs: { Front: to('full'), Billing: to('job-keep') },
  });
  assert.equal(out.behavior, 'allow', out.message);
  assert.doesNotMatch(String(codeTask(out, 'Front')), /--base/);
  assert.match(String(codeTask(out, 'Billing')), /--base feat\/landings /);
  assert.deepEqual(finishing(out), [], 'kept: no finishing task');
  assert.equal(out.integration?.mode, 'branch');
  assert.equal(out.integration?.finish, 'keep');
  assert.equal(dbApi.getSeriesPlanLanding('local-mixed', 'feat/landings')?.pipeline, 'job-keep');

  // `job-merge` alone: a branch named after the job, merged locally at the end.
  const merged = await plan('local-merge', mkProject('local').agent, [{ title: 'Front' }], { blocs: { Front: to('job-merge') } });
  assert.equal(merged.behavior, 'allow', merged.message);
  assert.match(String(codeTask(merged, 'Front')), /--base feat\/landings /);
  assert.match(finishing(merged)[0]!, /--type merge --landing local --base feat\/landings /);
  assert.equal(merged.integration?.finish, 'merge');

  // `plain` follows the project: no branch, the earlier commands.
  const plainOut = await plan('local-plain', p.agent, [{ title: 'Front' }], { blocs: { Front: to('plain') } });
  assert.equal(plainOut.integration, undefined);
  assert.doesNotMatch(plainOut.commands.join('\n'), /--base|--landing/);

  // `to-forge` opens a pull request even here; `full` beside it stays on the target.
  const forge = await plan('local-forge', mkProject('local').agent, [{ title: 'Front' }, { title: 'Billing' }], {
    blocs: { Front: to('full'), Billing: to('to-forge') },
  });
  assert.equal(forge.behavior, 'allow', forge.message);
  assert.doesNotMatch(String(codeTask(forge, 'Front')), /--base/);
  assert.match(String(codeTask(forge, 'Billing')), /--base feat\/landings /);
  assert.match(finishing(forge)[0]!, /--landing pr --base feat\/landings /);
  assert.equal(forge.integration?.mode, 'pr');
});

test('a pipeline on the target in a project that lands through pull requests gets no job branch', async () => {
  const p = mkProject('pr');
  const out = await plan('pr-target', p.agent, [{ title: 'Front' }, { title: 'Billing' }], {
    blocs: { Front: to('on-target'), Billing: to('full') },
  });
  assert.equal(out.behavior, 'allow', out.message);
  assert.doesNotMatch(String(codeTask(out, 'Front')), /--base/);
  assert.match(String(codeTask(out, 'Billing')), /--base feat\/landings /);
  assert.equal(finishing(out).length, 1);
  assert.equal(out.integration?.branch, 'feat/landings', 'one job branch: integration as before');
});

test('the answer\'s landings decide per pipeline: an existing branch for one only', async () => {
  const p = mkProject('pr');
  const out = await plan('pr-existing', p.agent, [{ title: 'Front' }, { title: 'Billing' }], {
    blocs: { Front: to('full'), Billing: to('plain') },
    landings: { plain: { branch: { kind: 'existing', name: 'feat/existing' }, finish: 'keep', resolves_issues: true } },
  });
  assert.equal(out.behavior, 'allow', out.message);
  assert.match(String(codeTask(out, 'Front')), /--base feat\/landings /);
  assert.match(String(codeTask(out, 'Billing')), /--base feat\/existing /);
  assert.deepEqual(finishing(out).map((c) => c.match(/--base (\S+)/)?.[1]), ['feat/landings'], 'kept: only the other branch ends');
  const existing = out.integrations?.find((i) => i.pipeline === 'plain');
  assert.equal(existing?.kind, 'existing');
  assert.equal(existing?.finish, 'keep');
  assert.equal(dbApi.seriesResolvesIssues('pr-existing', 'feat/existing'), true);
  assert.equal(dbApi.seriesResolvesIssues('pr-existing', 'feat/landings'), false);
});

test('the earlier top-level branch names the first branch, a further pipeline adds its id', async () => {
  const p = mkProject('pr');
  const out = await plan('pr-legacy-two', p.agent, [{ title: 'Front' }, { title: 'Billing' }], {
    blocs: { Front: to('full'), Billing: to('plain') }, branch: { kind: 'new', name: 'topic' },
  });
  assert.equal(out.behavior, 'allow', out.message);
  assert.deepEqual(out.integrations?.map((i) => i.branch), ['feat/topic', 'feat/topic-plain']);
  // One pipeline, the earlier shape: exactly as before.
  const one = await plan('pr-legacy-one', p.agent, [{ title: 'Front' }], { blocs: { Front: to('full') }, branch: 'other-topic' });
  assert.deepEqual(one.commands, [
    "timon task create --type code --pipeline full --base feat/other-topic --title Front --description '<part brief>'",
    "timon task create --type merge --landing pr --base feat/other-topic --deps <IDS of the code tasks> "
      + "--title 'Pull request — Landings' --description '<what the pull request carries>'",
  ]);
  assert.equal(one.integrations, undefined);
  assert.equal(dbApi.getSeriesPlanLanding('pr-legacy-one'), undefined, 'the earlier bare name records nothing');
});

test('rounds: each pipeline goes on with its branch, its finishing task created once', async () => {
  const p = mkProject('pr');
  const series = 'pr-rounds';
  const volets = [{ title: 'Front' }, { title: 'Billing' }, { title: 'Ledger' }];
  const first = await plan(series, p.agent, volets, {
    blocs: { Front: to('full'), Billing: to('plain'), Ledger: { kind: 'wait' } },
  }, { blocs: { Ledger: { destination: 'plain', ready: false, missing: 'Which ledger?' } } });
  assert.equal(first.behavior, 'allow', first.message);
  // Ledger waits for `plain`: its branch's finishing task waits too, `full`'s is created.
  assert.deepEqual(finishing(first).map((c) => c.match(/--base (\S+)/)?.[1]), ['feat/landings']);
  assert.match(String(first.finish_later), /--landing pr --base feat\/landings-plain /);

  // The pilot runs round 1, then creates `full`'s finishing task.
  dbApi.createTask('r-front', 'Front', p.agent, { type: 'code', project: p.slug, creatorMissionId: series, baseBranch: 'feat/landings', pipeline: 'full' });
  dbApi.createTask('r-billing', 'Billing', p.agent, { type: 'code', project: p.slug, creatorMissionId: series, baseBranch: 'feat/landings-plain', pipeline: 'plain' });
  dbApi.createTask('r-front-pr', 'Pull request', p.agent, { type: 'merge', project: p.slug, creatorMissionId: series, baseBranch: 'feat/landings', landing: 'pr' });
  for (const id of ['r-front', 'r-billing', 'r-front-pr']) dbApi.setTaskIntegration(id, 'pr', 'origin/main');

  // Round 2: Ledger on `plain` goes on with `plain`'s branch, and ends it.
  const second = await plan(series, p.agent, [{ title: 'Ledger' }], { blocs: { Ledger: to('plain') } });
  assert.equal(second.behavior, 'allow', second.message);
  assert.match(String(codeTask(second, 'Ledger')), /--base feat\/landings-plain /);
  assert.deepEqual(finishing(second).map((c) => c.match(/--base (\S+) --deps (\S+)/)?.slice(1)), [
    ['feat/landings-plain', 'r-billing,<IDS'],
  ]);
  assert.equal(second.finish_later, undefined);

  // Round 3: more work on `full`: its branch, and no second finishing task.
  const third = await plan(series, p.agent, [{ title: 'Front polish' }], { blocs: { 'Front polish': to('full') } });
  assert.equal(third.behavior, 'allow', third.message);
  assert.match(String(codeTask(third, "'Front polish'")), /--base feat\/landings /);
  assert.deepEqual(finishing(third), []);
});

test('rounds: a branch whose tasks are all done goes on until its finishing task exists', async () => {
  const p = mkProject('pr');
  const series = 'pr-rounds-done';
  const volets = [{ title: 'Front' }, { title: 'Billing' }, { title: 'Ledger' }];
  const first = await plan(series, p.agent, volets, {
    blocs: { Front: to('full'), Billing: to('plain'), Ledger: { kind: 'wait' } },
  }, { blocs: { Ledger: { destination: 'plain', ready: false, missing: 'Which ledger?' } } });
  assert.equal(first.behavior, 'allow', first.message);

  dbApi.createTask('rd-front', 'Front', p.agent, { type: 'code', project: p.slug, creatorMissionId: series, baseBranch: 'feat/landings', pipeline: 'full' });
  dbApi.createTask('rd-billing', 'Billing', p.agent, { type: 'code', project: p.slug, creatorMissionId: series, baseBranch: 'feat/landings-plain', pipeline: 'plain' });
  for (const id of ['rd-front', 'rd-billing']) dbApi.setTaskIntegration(id, 'pr', 'origin/main');
  // Billing is finished before Ledger is decided: `plain`'s branch has not landed.
  dbApi.updateTaskStatus('rd-billing', 'DONE');

  const second = await plan(series, p.agent, [{ title: 'Ledger' }], { blocs: { Ledger: to('plain') } });
  assert.equal(second.behavior, 'allow', second.message);
  assert.match(String(codeTask(second, 'Ledger')), /--base feat\/landings-plain /);
  assert.deepEqual(finishing(second).map((c) => c.match(/--base (\S+) --deps (\S+)/)?.slice(1)), [
    ['feat/landings-plain', 'rd-billing,<IDS'],
  ]);
});

test('the answer\'s landings are checked for their shape', () => {
  const base = { mode: 'kanban-full', roles: {} };
  assert.equal(validateSeriesPlanAnswer({ ...base, landings: { plain: { finish: 'keep' } } }), null);
  assert.match(String(validateSeriesPlanAnswer({ ...base, landings: [] })), /`landings` is not an object/);
  assert.match(String(validateSeriesPlanAnswer({ ...base, landings: { 'Not an id': {} } })), /not a pipeline id/);
  assert.match(String(validateSeriesPlanAnswer({ ...base, landings: { plain: { finish: 'drop' } } })), /landings\.plain\.finish/);
  assert.match(String(validateSeriesPlanAnswer({ ...base, landings: { plain: { branch: 'topic' } } })), /landings\.plain\.branch` is not an object/);
  assert.match(String(validateSeriesPlanAnswer({ ...base, landings: { plain: { branch: { kind: 'new' } } } })), /landings\.plain\.branch\.name/);
  assert.match(String(validateSeriesPlanAnswer({ ...base, landings: { plain: { target: 'main' } } })), /landings\.plain\.target` is unknown/);
  assert.match(String(validateSeriesPlanAnswer({ ...base, landings: { plain: { resolves_issues: 'yes' } } })), /resolves_issues/);
});
