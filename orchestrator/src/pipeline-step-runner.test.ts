/**
 * Who runs a step (`pipeline-step-runner.ts`): the agent a step names wins
 * over its post, at dispatch and when the daemon creates the step's task; a
 * pipeline is available in a project only when every step an agent runs
 * resolves to an agent there; and a step whose named agent was removed or
 * moved since is BLOCKED before its spawn, never run on the post instead.
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PipelineStep } from './pipeline-definition.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
await import('../tests/helpers/claude-provider.js');
const { setAgentOrchestrates, upsertAgent } = await import('./agent.js');
const { db, dbApi } = await import('./db.js');
const { agentDir } = await import('./paths.js');
const { blockIfBaseUnavailable, blockIfGitMissing, blockIfOutsideChainRepository, blockIfRunnersNotDelegated, blockIfStepAgentUnavailable, previewTaskRouting, resolveRoleSpec, resolveWorktree } = await import('./dispatcher.js');
const { taskRepo } = await import('./code-gate.js');
const { forceRemoveTestWorktree } = await import('./worktree-fixture.js');
const { disposeTaskWorktree } = await import('./worktree-service.js');
const { createKanbanPipeline } = await import('./kanban-pipelines.js');
const { definitionFor } = await import('./pipeline-modes.js');
const { setRole } = await import('./projects.js');
const { agentRepositoryOf, describePipelineUnavailable, inProjectRepository, pipelineProjectFor, pipelineUnavailable, stepAgentOf, stepAgentRefusal, taskPipelineAvailability } = await import('./pipeline-step-runner.js');
const { userPipelineStepOf } = await import('./user-pipeline-step.js');
const { runVerificationChain, spawnRepairIteration, spawnReviewRound } = await import('./verification-loop.js');
const { reconcileStaleWorktrees } = await import('./worktree-gc.js');
const { maybeCreateDocTask } = await import('./doc-task.js');

/** The review step of a chain's definition, the step a review round stands for. */
function reviewOf(chain: { definition: { steps: readonly PipelineStep[] } }): PipelineStep {
  return chain.definition.steps.find((s) => s.kind === 'review')!;
}

/** The code step of a chain's definition, at the next iteration of `after`. */
function codeRound(chain: { definition: { steps: readonly PipelineStep[] } }, after: { iteration: number }) {
  return { step: chain.definition.steps.find((s) => s.kind === 'code')!, iteration: after.iteration + 1 };
}

function agent(name: string, config: Record<string, unknown>): void {
  upsertAgent({ name, system_prompt: 'witness', config: { cwd: process.cwd(), skills: [], mcp_servers: [], memory_scope: 'NONE', ...config } });
}
agent('run.coder', { project: 'runacme', role: 'coder' });
agent('run.reviewer', { project: 'runacme', role: 'reviewer' });
agent('run.tester', { project: 'runacme', backend: 'claude', model: 'haiku' });
agent('run.builder', { project: 'runacme' });
agent('run.outsider', { project: 'runother' });
dbApi.upsertProject('runacme', { cwd: process.cwd() });
dbApi.upsertProject('runother', { cwd: process.cwd() });

const REVIEW = {
  id: 'review', kind: 'review', role: 'review',
  output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
  proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
  on: { fail: 'code' },
};
function pipeline(id: string, agents: { code?: string; review?: string }) {
  return createKanbanPipeline({
    id, name: id,
    steps: [
      { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' }, ...(agents.code ? { agent: agents.code } : {}) },
      { ...REVIEW, terminal: true, ...(agents.review ? { agent: agents.review } : {}) },
    ],
  }, null, { checkModels: () => [] }).definition;
}
const named = pipeline('run-named', { review: 'run.tester' });
const namedCode = pipeline('run-named-code', { code: 'run.builder', review: 'run.tester' });
const plain = pipeline('run-plain', {});

/** A root code task of `pipeline`, started so its chain froze the copy. */
function root(agentName: string, pipelineId: string, project: string | null = 'runacme') {
  const id = randomUUID();
  dbApi.createTask(id, 'part', agentName, { type: 'code', pipeline: pipelineId, project });
  const missionId = randomUUID();
  dbApi.createMission(missionId, agentName, 'part');
  dbApi.assignTaskMission(id, missionId);
  return dbApi.getTask(id)!;
}

test('the step agent is read from the step the daemon chains, never from a built-in', () => {
  assert.equal(stepAgentOf(named, 'review'), 'run.tester');
  assert.equal(stepAgentOf(named, 'code'), null, 'the code step runs on its post');
  assert.equal(stepAgentOf(definitionFor('full'), 'review'), null);
});

test('availability: a post with an agent, a named agent of the project', () => {
  assert.equal(pipelineUnavailable(plain, 'runacme'), null);
  assert.equal(pipelineUnavailable(named, 'runacme'), null);
  for (const def of [definitionFor('full'), definitionFor('code-self'), definitionFor('code-group')]) {
    assert.equal(pipelineUnavailable(def, 'runacme'), null, `${def.id}: a built-in is never refused`);
  }
});

test('availability: a named agent of another project, or of none', () => {
  const elsewhere = pipelineUnavailable(named, 'runother');
  assert.deepEqual(elsewhere, { step: 'review', kind: 'review', reason: 'agent_elsewhere', agent: 'run.tester' });
  assert.equal(describePipelineUnavailable(elsewhere!), 'not available in this project: run.tester, who runs the review step, is not in this project');
  assert.equal(pipelineUnavailable(named, null)?.reason, 'agent_elsewhere', 'no project: a named agent has none to run in');
  // A code step's named agent decides the project when the caller names none.
  assert.equal(pipelineProjectFor(namedCode, null), 'runacme');
  assert.equal(pipelineUnavailable(namedCode, pipelineProjectFor(namedCode, null)), null);
});

test('availability: a post with no agent in a project with no folder to seed one', () => {
  dbApi.upsertProject('runbare', { cwd: null });
  const missing = pipelineUnavailable(plain, 'runbare');
  assert.deepEqual(missing, { step: 'code', kind: 'code', reason: 'no_agent' });
  assert.equal(describePipelineUnavailable(missing!), 'not available in this project: no agent for the code step');
  // Without a project, a post keeps today's resolution: the task's own agent.
  assert.equal(pipelineUnavailable(plain, null), null);
});

test('dispatch routes a step to its named agent, over a pin of the post', () => {
  setRole('runacme', 'code', { agent: 'run.coder' });
  const task = root('run.coder', namedCode.id);
  const routing = previewTaskRouting(task);
  assert.equal(routing.agent, 'run.builder');
  assert.equal(routing.source, 'named');
  // A step on its post keeps the post's agent.
  assert.equal(previewTaskRouting(root('run.coder', plain.id)).agent, 'run.coder');
  setRole('runacme', 'code', null);
});

test('the named agent\'s own model is the default; the post\'s settings belong to the post\'s agent', () => {
  setRole('runacme', 'code', { agent: 'run.coder', backend: 'claude', model: 'opus' });
  const task = root('run.builder', namedCode.id);
  assert.equal(resolveRoleSpec(task).model, null, 'the post\'s opus is not applied to the named agent');
  assert.equal(resolveRoleSpec(root('run.coder', plain.id)).model, 'opus', 'a step on its post still reads it');
  setRole('runacme', 'code', null);
});

test('the daemon creates a review round and a repair iteration on the steps\' named agents', () => {
  const started = root('run.builder', namedCode.id);
  dbApi.updateTaskStatus(started.id, 'DONE');
  const start = dbApi.getTask(started.id)!;
  const chain = dbApi.chainDefinitionOf(start);
  assert.equal(chain.source, 'frozen');
  const reviewId = spawnReviewRound(start, start, chain, 2, { heading: '## Sent back', body: 'again' }, reviewOf(chain));
  assert.ok(reviewId);
  const review = dbApi.getTask(reviewId)!;
  assert.equal(review.agent_name, 'run.tester');
  const codeId = spawnRepairIteration(review, start, chain, { heading: '## Feedback', body: 'fix it' }, codeRound(chain, review));
  assert.equal(dbApi.getTask(codeId)!.agent_name, 'run.builder');
});

test('dispatch blocks a step whose named agent moved to another project, then one that is gone', () => {
  const started = root('run.builder', named.id);
  dbApi.updateTaskStatus(started.id, 'DONE');
  const task = dbApi.getTask(started.id)!;
  const chain = dbApi.chainDefinitionOf(task);
  const reviewId = spawnReviewRound(task, task, chain, 2, { heading: '## Sent back', body: 'again' }, reviewOf(chain))!;
  const review = dbApi.getTask(reviewId)!;
  assert.equal(blockIfStepAgentUnavailable(review, userPipelineStepOf(review)), false, 'in its project: it runs');

  agent('run.tester', { project: 'runother' });
  assert.equal(blockIfStepAgentUnavailable(review, userPipelineStepOf(review)), true);
  const blocked = dbApi.getTask(reviewId)!;
  assert.equal(blocked.status, 'BLOCKED');
  assert.match(blocked.blocked_reason ?? '', /run\.tester that runs the review step is no longer in this task's project/);
  assert.match(blocked.blocked_reason_code ?? '', /kanban_pipeline_step_agent_unavailable/);

  rmSync(agentDir('run.tester'), { recursive: true, force: true });
  dbApi.updateTaskStatus(reviewId, 'PENDING');
  assert.equal(blockIfStepAgentUnavailable(dbApi.getTask(reviewId)!, userPipelineStepOf(review)), true);
  assert.match(dbApi.getTask(reviewId)!.blocked_reason ?? '', /run\.tester that runs the review step no longer exists/);
});

// ── One repository per chain ────────────────────────────────────────────────

const repoDir = mkdtempSync(join(tmpdir(), 'timon-step-runner-repo-'));
function repo(name: string): string {
  const path = join(repoDir, name);
  execFileSync('git', ['init', '-q', '-b', 'main', path]);
  const git = (...args: string[]) => execFileSync('git', ['-C', path, ...args], { stdio: 'pipe' });
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  writeFileSync(join(path, 'README.md'), name);
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return realpathSync(path);
}
const projectRepo = repo('project');
const otherRepo = repo('other');
dbApi.upsertProject('runrepo', { cwd: projectRepo });
agent('run.repo-launcher', { project: 'runrepo', cwd: projectRepo });
agent('run.repo-coder', { project: 'runrepo', cwd: projectRepo });
agent('run.repo-reviewer', { project: 'runrepo', role: 'reviewer', cwd: projectRepo });
agent('run.repo-merger', { project: 'runrepo', role: 'merger', cwd: projectRepo });
const MERGE = {
  id: 'merge', kind: 'merge', role: 'merge', terminal: true,
  output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }],
};
function chainPipeline(id: string, agents: { code?: string; merge?: string }) {
  return createKanbanPipeline({
    id, name: id,
    steps: [
      { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' }, ...(agents.code ? { agent: agents.code } : {}) },
      { ...REVIEW, on: { pass: 'merge', fail: 'code' } },
      { ...MERGE, ...(agents.merge ? { agent: agents.merge } : {}) },
    ],
  }, null, { checkModels: () => [] }).definition;
}
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
const commonDir = (cwd: string) => realpathSync(git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'));

test('a named merger in another repository of the project is refused at save, at launch and at dispatch', () => {
  // Saved while it worked in the project's repository, then moved to another one.
  const def = chainPipeline('run-repo-merger', { merge: 'run.repo-merger' });
  assert.equal(pipelineUnavailable(def, 'runrepo'), null);
  agent('run.repo-merger', { project: 'runrepo', role: 'merger', cwd: otherRepo });
  try {
    const refused = pipelineUnavailable(def, 'runrepo');
    assert.deepEqual(refused, { step: 'merge', kind: 'merge', reason: 'agent_other_repo', agent: 'run.repo-merger' });
    assert.equal(describePipelineUnavailable(refused!), 'not available in this project: run.repo-merger, who runs the merge step, works in another repository');
    // An agent outside Git is no better.
    agent('run.repo-merger', { project: 'runrepo', role: 'merger', cwd: repoDir });
    assert.equal(pipelineUnavailable(def, 'runrepo')?.reason, 'agent_other_repo');
    agent('run.repo-merger', { project: 'runrepo', role: 'merger', cwd: otherRepo });
    // A new pipeline naming it is refused at save, without the name.
    assert.throws(
      () => chainPipeline('run-repo-merger-2', { merge: 'run.repo-merger' }),
      (err: Error) => /steps\.2\.agent: this agent works outside its project's repository/.test(err.message) && !err.message.includes('run.repo-merger'),
    );

    // A chain started before the move: its merge task is blocked before the spawn.
    const id = randomUUID();
    dbApi.createTask(id, 'part', 'run.repo-launcher', { type: 'code', pipeline: def.id, project: 'runrepo' });
    const m = randomUUID();
    dbApi.createMission(m, 'run.repo-launcher', 'part');
    dbApi.assignTaskMission(id, m);
    dbApi.updateTaskStatus(id, 'DONE');
    const start = dbApi.getTask(id)!;
    const reviewId = spawnReviewRound(start, start, dbApi.chainDefinitionOf(start), 2, { heading: '## Sent back', body: 'again' }, reviewOf(dbApi.chainDefinitionOf(start)))!;
    dbApi.updateTaskStatus(reviewId, 'DONE');
    const mergeId = randomUUID();
    dbApi.createTask(mergeId, 'merge: part', 'run.repo-merger', { type: 'merge', deps: [reviewId], parentTaskId: reviewId, project: 'runrepo' });
    const merge = dbApi.getTask(mergeId)!;
    assert.equal(userPipelineStepOf(merge)?.step.agent, 'run.repo-merger');
    assert.equal(blockIfStepAgentUnavailable(merge, userPipelineStepOf(merge)), true);
    const blocked = dbApi.getTask(mergeId)!;
    assert.equal(blocked.status, 'BLOCKED');
    assert.match(blocked.blocked_reason ?? '', /run\.repo-merger that runs the merge step works in another repository than this task's project/);
  } finally {
    agent('run.repo-merger', { project: 'runrepo', role: 'merger', cwd: projectRepo });
  }
});

test('a named coder in the project\'s repository runs a code → review → merge chain whose worktree is cleaned up', async () => {
  const def = chainPipeline('run-repo-coder', { code: 'run.repo-coder' });
  assert.equal(pipelineUnavailable(def, 'runrepo'), null);
  const id = randomUUID();
  dbApi.createTask(id, 'part', 'run.repo-launcher', { type: 'code', pipeline: def.id, project: 'runrepo' });
  const created: Awaited<ReturnType<typeof resolveWorktree>>[] = [];
  try {
    const task = dbApi.getTask(id)!;
    assert.equal(previewTaskRouting(task).agent, 'run.repo-coder');
    assert.equal(blockIfStepAgentUnavailable(task, userPipelineStepOf(task)), false);
    assert.equal(blockIfGitMissing(task), false);
    assert.equal(await blockIfBaseUnavailable(task), false);
    const wt = await resolveWorktree(task);
    assert.ok(wt, 'a worktree is prepared');
    created.push(wt);
    assert.equal(commonDir(wt.path), commonDir(projectRepo), 'cut from the project\'s repository');
    writeFileSync(join(wt.path, 'feature.txt'), 'feature');
    git(wt.path, 'add', '.');
    git(wt.path, 'commit', '-q', '-m', 'feat: a feature');

    // Code done: the review inherits the same worktree.
    const m = randomUUID();
    dbApi.createMission(m, 'run.repo-coder', 'part');
    dbApi.assignTaskMission(id, m);
    dbApi.updateTaskStatus(id, 'DONE');
    const start = dbApi.getTask(id)!;
    const reviewId = spawnReviewRound(start, start, dbApi.chainDefinitionOf(start), 2, { heading: '## Review', body: 'look' }, reviewOf(dbApi.chainDefinitionOf(start)))!;
    const review = dbApi.getTask(reviewId)!;
    assert.equal(review.agent_name, 'run.repo-reviewer');
    const inherited = await resolveWorktree(review);
    assert.equal(inherited?.path, wt.path);
    dbApi.updateTaskStatus(reviewId, 'DONE');

    // The merge, on the merge post, works in the same repository.
    const mergeId = randomUUID();
    dbApi.createTask(mergeId, 'merge: part', 'run.repo-merger', { type: 'merge', deps: [reviewId], parentTaskId: reviewId, project: 'runrepo' });
    const merge = dbApi.getTask(mergeId)!;
    assert.equal(blockIfStepAgentUnavailable(merge, userPipelineStepOf(merge)), false);
    const mergeWt = await resolveWorktree(merge);
    assert.ok(mergeWt, 'a merge worktree is prepared');
    created.push(mergeWt);
    assert.equal(commonDir(mergeWt.path), commonDir(projectRepo));
    git(mergeWt.path, 'merge', '--no-ff', '-q', '-m', 'merge: integrate the task branch into main', start.branch_name!);
    git(projectRepo, 'merge', '--ff-only', '-q', mergeWt.branch);
    assert.equal(taskRepo({ ...start, worktree_path: null }), projectRepo, 'the close checks read the project\'s repository');

    // Cleaned up as any chain's: the code task's worktree goes.
    const { disposed } = await disposeTaskWorktree(dbApi.getTask(id)!);
    assert.equal(disposed, true);
    assert.equal(existsSync(wt.path), false);
  } finally {
    for (const w of created) if (w && existsSync(w.path)) await forceRemoveTestWorktree(w);
  }
});

test('one repository per chain: a launcher elsewhere is refused at creation; the valid chain merges and is cleaned up in the project\'s repository', async () => {
  // A project whose merge post is vacant: its merge falls to the task's own agent.
  dbApi.upsertProject('runvac', { cwd: projectRepo });
  agent('run.vac-coder', { project: 'runvac', cwd: projectRepo });
  agent('run.vac-reviewer', { project: 'runvac', role: 'reviewer', cwd: projectRepo });
  agent('run.vac-launcher', { project: 'runvac', cwd: projectRepo });
  agent('run.vac-far', { project: 'runvac', cwd: otherRepo });
  const def = chainPipeline('run-vac', { code: 'run.vac-coder' });

  // Refused at creation, naming the step, never the launcher.
  const refused = taskPipelineAvailability(def, 'runvac', 'run.vac-far');
  assert.deepEqual(refused.unavailable, { step: 'merge', kind: 'merge', reason: 'runner_other_repo' });
  const said = describePipelineUnavailable(refused.unavailable!);
  assert.equal(said, 'not available in this project: the agent that would run the merge step works outside this project\'s Git repository');
  assert.ok(!said.includes('run.vac-far'));
  // The launcher alone counts too, once every post is filled.
  agent('run.vac-merger', { project: 'runvac', role: 'merger', cwd: projectRepo });
  assert.deepEqual(taskPipelineAvailability(def, 'runvac', 'run.vac-far').unavailable, { step: 'code', kind: 'code', reason: 'runner_other_repo' });
  // A post whose agent works elsewhere is refused without any launcher.
  agent('run.vac-merger', { project: 'runvac', role: 'merger', cwd: otherRepo });
  assert.deepEqual(pipelineUnavailable(def, 'runvac'), { step: 'merge', kind: 'merge', reason: 'runner_other_repo' });
  rmSync(agentDir('run.vac-merger'), { recursive: true, force: true });

  // Made valid: the task's own agent works in the project's repository.
  assert.equal(taskPipelineAvailability(def, 'runvac', 'run.vac-launcher').unavailable, null);
  const id = randomUUID();
  dbApi.createTask(id, 'part', 'run.vac-launcher', { type: 'code', pipeline: def.id, project: 'runvac' });
  const worktrees: NonNullable<Awaited<ReturnType<typeof resolveWorktree>>>[] = [];
  const env = { enabled: process.env.TIMON_WORKTREE_GC_ENABLED, grace: process.env.TIMON_WORKTREE_GC_GRACE_MIN };
  try {
    const task = dbApi.getTask(id)!;
    assert.equal(blockIfOutsideChainRepository(task, def, ['run.vac-coder', task.agent_name]), false);
    assert.equal(await blockIfBaseUnavailable(task, 'run.vac-coder'), false);
    const wt = await resolveWorktree(task, 'run.vac-coder');
    assert.ok(wt);
    worktrees.push(wt);
    assert.equal(commonDir(wt.path), commonDir(projectRepo));
    writeFileSync(join(wt.path, 'vacant.txt'), 'feature');
    git(wt.path, 'add', '.');
    git(wt.path, 'commit', '-q', '-m', 'feat: a feature');
    const m = randomUUID();
    dbApi.createMission(m, 'run.vac-coder', 'part');
    dbApi.assignTaskMission(id, m, undefined, def);
    dbApi.updateTaskStatus(id, 'DONE', { doneComment: 'done' });

    // The review, as the daemon creates it after the code step.
    await runVerificationChain(dbApi.getTask(id)!);
    const review = dbApi.listTasks().find((t) => t.type === 'review' && t.verification_root_id === id);
    assert.ok(review, 'the review is created');
    assert.equal(review.agent_name, 'run.vac-reviewer');
    assert.equal(blockIfOutsideChainRepository(review, null, [review.agent_name]), false);
    assert.equal((await resolveWorktree(review))?.path, wt.path);
    dbApi.updateTaskStatus(review.id, 'DONE', { doneComment: 'verdict: pass' });

    // The merge, as the daemon creates it after a passing review: on the
    // vacant post, so seeded in the launcher's folder, the project's repository.
    await runVerificationChain(dbApi.getTask(review.id)!);
    const merge = dbApi.listTasks().find((t) => t.type === 'merge' && t.deps.includes(review.id));
    assert.ok(merge, 'the merge is created');
    assert.equal(agentRepositoryOf(merge.agent_name), commonDir(projectRepo), 'its agent works in the project\'s repository');
    assert.equal(blockIfOutsideChainRepository(merge, null, [merge.agent_name]), false);
    const mergeWt = await resolveWorktree(merge);
    assert.ok(mergeWt);
    worktrees.push(mergeWt);
    assert.equal(commonDir(mergeWt.path), commonDir(projectRepo));
    git(mergeWt.path, 'merge', '--no-ff', '-q', '-m', 'merge: integrate the task branch into main', dbApi.getTask(id)!.branch_name!);
    git(projectRepo, 'merge', '--ff-only', '-q', mergeWt.branch);
    const sha = git(projectRepo, 'rev-parse', 'HEAD');
    dbApi.updateTaskStatus(merge.id, 'DONE', { doneComment: 'merged' });
    dbApi.setTaskMergedSha(merge.id, sha);

    // The cleanup pass, past its grace, removes the code task's worktree from
    // the project's repository.
    process.env.TIMON_WORKTREE_GC_ENABLED = '1';
    process.env.TIMON_WORKTREE_GC_GRACE_MIN = '0';
    for (const t of [id, review.id, merge.id]) db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(Date.now() - 3_600_000, t);
    await reconcileStaleWorktrees();
    assert.equal(existsSync(wt.path), false, 'the code task\'s worktree is gone');
    assert.equal(git(projectRepo, 'branch', '--list', wt.branch), '', 'and its branch');
  } finally {
    if (env.enabled === undefined) delete process.env.TIMON_WORKTREE_GC_ENABLED; else process.env.TIMON_WORKTREE_GC_ENABLED = env.enabled;
    if (env.grace === undefined) delete process.env.TIMON_WORKTREE_GC_GRACE_MIN; else process.env.TIMON_WORKTREE_GC_GRACE_MIN = env.grace;
    for (const w of worktrees) if (existsSync(w.path)) await forceRemoveTestWorktree(w);
  }
});

test('at dispatch, a chain task whose agent works outside the project\'s repository is blocked, never started there', () => {
  const def = chainPipeline('run-vac-dispatch', { code: 'run.vac-coder' });
  const id = randomUUID();
  dbApi.createTask(id, 'part', 'run.vac-launcher', { type: 'code', pipeline: def.id, project: 'runvac' });
  const m = randomUUID();
  dbApi.createMission(m, 'run.vac-coder', 'part');
  dbApi.assignTaskMission(id, m, undefined, def);
  dbApi.updateTaskStatus(id, 'DONE');
  // The review post's agent moved to another repository since the creation.
  agent('run.vac-reviewer', { project: 'runvac', role: 'reviewer', cwd: otherRepo });
  try {
    const start = dbApi.getTask(id)!;
    const reviewId = spawnReviewRound(start, start, dbApi.chainDefinitionOf(start), 2, { heading: '## Review', body: 'look' }, reviewOf(dbApi.chainDefinitionOf(start)))!;
    const review = dbApi.getTask(reviewId)!;
    assert.equal(review.agent_name, 'run.vac-reviewer');
    assert.equal(blockIfOutsideChainRepository(review, null, [review.agent_name]), true);
    const blocked = dbApi.getTask(reviewId)!;
    assert.equal(blocked.status, 'BLOCKED');
    assert.match(blocked.blocked_reason ?? '', /run\.vac-reviewer that runs the review step works in another repository than this task's project/);
    assert.match(blocked.blocked_reason_code ?? '', /kanban_pipeline_step_agent_unavailable/);
    assert.equal(blocked.worktree_path, null, 'nothing was prepared for it');
    // A chain that names no agent keeps today's rule.
    const plainDef = chainPipeline('run-vac-plain', {});
    assert.equal(blockIfOutsideChainRepository(review, plainDef, [review.agent_name]), false);
  } finally {
    agent('run.vac-reviewer', { project: 'runvac', role: 'reviewer', cwd: projectRepo });
  }
});

test('a named runner belongs to a project only by its explicit config.project', () => {
  // Its folder is the project's own, but its config names no project.
  agent('run.implicit', { cwd: projectRepo });
  const def = chainPipeline('run-implicit', { code: 'run.implicit' });
  assert.deepEqual(pipelineUnavailable(def, 'runrepo'), { step: 'code', kind: 'code', reason: 'agent_elsewhere', agent: 'run.implicit' });
  assert.equal(pipelineProjectFor(def, null), null, 'its folder never names the project');
  assert.match(stepAgentRefusal({ agent: 'run.implicit', kind: 'code' }, 'runrepo') ?? '', /is no longer in this task's project/);
  agent('run.implicit', { project: 'runrepo', cwd: projectRepo });
  assert.equal(pipelineUnavailable(def, 'runrepo'), null);
  assert.equal(stepAgentRefusal({ agent: 'run.implicit', kind: 'code' }, 'runrepo'), null);
});

test('two repository identities that do not resolve are never the same repository', () => {
  // The project and its named agent are both outside Git: null and null.
  const plainDir = mkdtempSync(join(repoDir, 'plain-'));
  dbApi.upsertProject('runnogit', { cwd: plainDir });
  agent('run.nogit', { project: 'runnogit', cwd: plainDir });
  assert.equal(inProjectRepository('run.nogit', 'runnogit'), false);
  // Saved without the save's own repository check, to judge the launch and the dispatch.
  const def = createKanbanPipeline({
    id: 'run-nogit', name: 'run-nogit',
    steps: [{ id: 'code', kind: 'code', role: 'code', agent: 'run.nogit', terminal: true }],
  }, null, { checkModels: () => [], agentRepository: () => true }).definition;
  assert.deepEqual(pipelineUnavailable(def, 'runnogit'), { step: 'code', kind: 'code', reason: 'agent_other_repo', agent: 'run.nogit' });
  assert.match(stepAgentRefusal({ agent: 'run.nogit', kind: 'code' }, 'runnogit') ?? '', /works in another repository than this task's project/);
  // The save refuses it too.
  assert.throws(() => createKanbanPipeline({
    id: 'run-nogit-2', name: 'run-nogit-2',
    steps: [{ id: 'code', kind: 'code', role: 'code', agent: 'run.nogit', terminal: true }],
  }, null, { checkModels: () => [] }), /steps\.0\.agent: this agent works outside its project's repository/);
});

test('the delegation list of the mission that created the task applies to every named runner at dispatch', () => {
  // An earlier test removed the review's agent: it exists again here.
  agent('run.tester', { project: 'runacme', backend: 'claude', model: 'haiku' });
  agent('run.pilot', { project: 'runacme' });
  setAgentOrchestrates('run.pilot', ['run.builder']);
  const pilotMission = randomUUID();
  dbApi.createMission(pilotMission, 'run.pilot', 'pilot');
  // At first dispatch, on the definition about to be frozen: the review's
  // agent is not on the list.
  const id = randomUUID();
  dbApi.createTask(id, 'part', 'run.builder', { type: 'code', pipeline: namedCode.id, project: 'runacme', creatorMissionId: pilotMission });
  assert.equal(blockIfRunnersNotDelegated(dbApi.getTask(id)!, namedCode.steps), true);
  const blocked = dbApi.getTask(id)!;
  assert.equal(blocked.status, 'BLOCKED');
  assert.match(blocked.blocked_reason ?? '', /agent "run\.pilot" does not orchestrate "run\.tester", who runs the review step/);
  assert.match(blocked.blocked_reason_code ?? '', /kanban_pipeline_step_agent_not_delegated/);
  // With no creator mission (a person), no list applies.
  const free = randomUUID();
  dbApi.createTask(free, 'part', 'run.builder', { type: 'code', pipeline: namedCode.id, project: 'runacme' });
  assert.equal(blockIfRunnersNotDelegated(dbApi.getTask(free)!, namedCode.steps), false);

  // A follow-up the daemon creates on a named runner carries the root's
  // creator, and is judged before its spawn.
  setAgentOrchestrates('run.pilot', ['run.builder', 'run.tester']);
  const rootId = randomUUID();
  dbApi.createTask(rootId, 'part', 'run.builder', { type: 'code', pipeline: namedCode.id, project: 'runacme', creatorMissionId: pilotMission });
  const m = randomUUID();
  dbApi.createMission(m, 'run.builder', 'part');
  dbApi.assignTaskMission(rootId, m);
  dbApi.updateTaskStatus(rootId, 'DONE');
  const start = dbApi.getTask(rootId)!;
  const reviewId = spawnReviewRound(start, start, dbApi.chainDefinitionOf(start), 2, { heading: '## Review', body: 'look' }, reviewOf(dbApi.chainDefinitionOf(start)))!;
  const review = dbApi.getTask(reviewId)!;
  assert.equal(review.creator_mission_id, pilotMission);
  setAgentOrchestrates('run.pilot', ['run.builder']);
  assert.equal(blockIfStepAgentUnavailable(review, userPipelineStepOf(review)), true);
  assert.match(dbApi.getTask(reviewId)!.blocked_reason_code ?? '', /kanban_pipeline_step_agent_not_delegated/);
});

test('a doc step runs on the librarian by default, or on the other post it chose', async () => {
  agent('run.researcher', { project: 'runacme', role: 'researcher' });
  const docOn = (id: string, role: string) => createKanbanPipeline({
    id, name: id,
    steps: [{ id: 'code', kind: 'code', role: 'code', on: { pass: 'doc' }, terminal: true }, { id: 'doc', kind: 'doc', role }],
  }, null, { checkModels: () => [] }).definition;
  const onPost = docOn('run-doc-post', 'research');
  assert.equal(pipelineUnavailable(onPost, 'runacme'), null);
  dbApi.upsertProject('runbare', { cwd: null });
  assert.deepEqual(pipelineUnavailable(onPost, 'runbare'), { step: 'code', kind: 'code', reason: 'no_agent' }, 'judged as any post');
  const documented = async (def: typeof onPost) => {
    const started = root('run.coder', def.id);
    dbApi.updateTaskStatus(started.id, 'DONE');
    await maybeCreateDocTask(dbApi.getTask(started.id)!);
    return dbApi.listTasks().find((t) => t.type === 'doc' && t.parent_task_id === started.id);
  };
  const doc = await documented(onPost);
  assert.equal(doc?.agent_name, 'run.researcher', 'the research post writes the doc');
  // The default post is the librarian's: none here, so no doc, as always.
  assert.equal(await documented(docOn('run-doc-default', 'doc')), undefined);
  // Never another project's librarian: this one works on the project of the task.
  agent('run.librarian', { role: 'librarian', project: 'runacme' });
  assert.equal((await documented(docOn('run-doc-default-2', 'doc')))?.agent_name, 'run.librarian');
});

after(() => rmSync(repoDir, { recursive: true, force: true }));
