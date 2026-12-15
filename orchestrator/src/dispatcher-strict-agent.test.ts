/**
 * `strict_agent` (TODO #1383): a task runs on the agent it names or not at all.
 *
 * No rerouting to a role's holder, no agent seeded on the fly, its review,
 * merge, doc and iterations inherit the flag and only go to agents the project
 * already has. Also asserted here, on a real dispatch pass: a rerouted task
 * whose extras the running agent lacks is BLOCKED `task_extras_widen`, whoever
 * wrote it.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
process.env.TIMON_LOAD_THRESHOLD = '1000';

await import('../tests/helpers/claude-provider.js');
const { dbApi } = await import('./db.js');
const { agentDir } = await import('./paths.js');
const { blockIfAgentOutsideProject, dispatch, previewTaskRouting, resolveTaskRouting } = await import('./dispatcher.js');
const { roleAgentForProject, runVerificationChain } = await import('./verification-loop.js');
const { maybeCreateDocTask } = await import('./doc-task.js');
type TaskRow = import('./db.js').TaskRow;

const PROJECT = 'strictco';
const projectCwd = mkdtempSync(join(tmpdir(), 'timon-strict-agent-'));
dbApi.upsertProject(PROJECT, { cwd: projectCwd });

function agent(name: string, config: Record<string, unknown>): void {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify(config));
  writeFileSync(join(agentDir(name), 'system-prompt.md'), 'Test agent.');
}

agent('_main', { cwd: projectCwd, role: 'orchestrator' });
// The project's orchestrator: a task named on it goes to the role's holder.
agent('strictco.main', { cwd: projectCwd, project: PROJECT, role: 'orchestrator', allowed_tools: ['Read', 'Bash(curl:*)'] });
agent('strictco.dev', { cwd: projectCwd, project: PROJECT, role: 'coder', allowed_tools: ['Read'] });
agent('vault.librarian', { cwd: projectCwd, role: 'librarian' });

function task(named: string, type: TaskRow['type'], opts: { strict?: boolean; tools?: string[] } = {}): TaskRow {
  const id = randomUUID();
  dbApi.createTask(id, `${type} task`, named, {
    type, project: PROJECT, strictAgent: opts.strict === true, extraAllowedTools: opts.tools,
  });
  return dbApi.getTask(id)!;
}

/** The routing tests leave tasks waiting: a dispatch pass must only see `id`. */
function onlyPending(id: string): void {
  for (const t of dbApi.listTasks('PENDING')) {
    if (t.id !== id) dbApi.updateTaskStatus(t.id, 'BLOCKED', { blockedReason: 'set aside by the test' });
  }
}

function child(parentId: string, type: TaskRow['type']): TaskRow | undefined {
  return dbApi.listTasks().find((t) => t.type === type && t.deps.includes(parentId));
}

/** A real repository with a commit past `main`, so the verification loop sees a diff. */
function repoWithDiff(): string {
  const dir = mkdtempSync(join(tmpdir(), 'timon-strict-repo-'));
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: dir, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'feat');
  writeFileSync(join(dir, 'b.txt'), 'b\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'feat');
  return dir;
}

test('the flag is off by default and stored when asked', () => {
  assert.equal(task('strictco.dev', 'research').strict_agent, 0);
  assert.equal(task('strictco.dev', 'research', { strict: true }).strict_agent, 1);
});

test('a strict task named on the main agent is unroutable, and no agent is created', () => {
  const row = task('_main', 'research', { strict: true });
  assert.match(previewTaskRouting(row).unroutable ?? '', /must run on _main \(strict agent\)/);
  const routing = resolveTaskRouting(row);
  assert.equal(routing.agent, '_main');
  assert.match(routing.unroutable ?? '', /not handed to another agent/);
  assert.equal(existsSync(agentDir('strictco.researcher')), false, 'no researcher seeded');
});

test('the same task without the flag is still rerouted, seeding the role agent', () => {
  const row = task('_main', 'research');
  assert.equal(resolveTaskRouting(row).agent, 'strictco.researcher');
  assert.equal(existsSync(agentDir('strictco.researcher')), true);
});

test('a strict task named on an agent that does not exist is unroutable', () => {
  assert.match(resolveTaskRouting(task('strictco.ghost', 'code', { strict: true })).unroutable ?? '', /does not exist/);
  assert.equal(existsSync(agentDir('strictco.ghost')), false);
});

test('a strict task named on a qualified agent of the project runs on it', () => {
  const routing = resolveTaskRouting(task('strictco.dev', 'code', { strict: true }));
  assert.equal(routing.agent, 'strictco.dev');
  assert.equal(routing.unroutable, undefined);
});

test('a dispatch pass blocks a strict task named on the main agent, and creates no agent', async () => {
  const row = task('_main', 'code', { strict: true });
  onlyPending(row.id);
  await dispatch();
  const after = dbApi.getTask(row.id)!;
  assert.equal(after.status, 'BLOCKED');
  assert.match(after.blocked_reason ?? '', /strict agent/);
  assert.equal(after.mission_id, null, 'no mission launched');
  assert.equal(existsSync(agentDir('strictco.coder')), false, 'no coder seeded');
});

test('a dispatch pass blocks a rerouted task whose extras the running agent lacks, whoever wrote it', async () => {
  // No creator mission: written by a person or a plugin, judged at creation
  // against the orchestrator, which holds the tool. The coder that runs it does not.
  const row = task('strictco.main', 'code', { tools: ['Bash(curl:*)'] });
  assert.equal(row.creator_mission_id, null);
  assert.equal(previewTaskRouting(row).agent, 'strictco.dev');
  onlyPending(row.id);
  await dispatch();
  const after = dbApi.getTask(row.id)!;
  assert.equal(after.status, 'BLOCKED');
  assert.equal(JSON.parse(after.blocked_reason_code ?? '{}').code, 'task_extras_widen');
  assert.equal(after.mission_id, null, 'no mission launched');
});

test('the last guard before a spawn refuses an agent of another project, and lets an install-wide one through', () => {
  agent('other.librarian', { cwd: projectCwd, project: 'other', role: 'librarian' });
  const foreign = task('other.librarian', 'doc');
  assert.equal(blockIfAgentOutsideProject(foreign, 'other.librarian'), true);
  const after = dbApi.getTask(foreign.id)!;
  assert.equal(after.status, 'BLOCKED');
  assert.equal(JSON.parse(after.blocked_reason_code ?? '{}').code, 'task_agent_outside_project');
  assert.equal(blockIfAgentOutsideProject(task('vault.librarian', 'doc'), 'vault.librarian'), false);
  assert.equal(blockIfAgentOutsideProject(task('strictco.dev', 'code'), 'strictco.dev'), false);
});

test('a dispatch pass blocks a doc task named on another project\'s librarian before any mission', async () => {
  const row = task('other.librarian', 'doc');
  onlyPending(row.id);
  await dispatch();
  const after = dbApi.getTask(row.id)!;
  assert.equal(after.status, 'BLOCKED');
  assert.equal(JSON.parse(after.blocked_reason_code ?? '{}').code, 'task_agent_outside_project');
  assert.equal(after.mission_id, null);
});

test('a strict chain names its review on an existing agent only, else on one the dispatcher blocks', () => {
  const root = task('strictco.dev', 'code', { strict: true });
  // Nobody reviews on this project: the name is the convention, never seeded.
  assert.equal(roleAgentForProject(PROJECT, projectCwd, 'review', root), 'strictco.reviewer');
  assert.equal(existsSync(agentDir('strictco.reviewer')), false);
  const review = randomUUID();
  dbApi.createTask(review, 'review', 'strictco.reviewer', { type: 'review', project: PROJECT, strictAgent: true });
  assert.match(resolveTaskRouting(dbApi.getTask(review)!).unroutable ?? '', /does not exist/);
  assert.equal(existsSync(agentDir('strictco.reviewer')), false);
});

test('review, merge, iteration and doc inherit the flag; the doc only goes to the project\'s librarian', async () => {
  agent('strictco.checker', { cwd: projectCwd, project: PROJECT, role: 'reviewer' });
  agent('strictco.integrator', { cwd: projectCwd, project: PROJECT, role: 'merger' });
  const code = task('strictco.dev', 'code', { strict: true });
  dbApi.setTaskWorktree(code.id, repoWithDiff(), 'feat', 'main');
  dbApi.updateTaskStatus(code.id, 'DONE', { doneComment: 'done' });

  await runVerificationChain(dbApi.getTask(code.id)!);
  const review = child(code.id, 'review');
  assert.equal(review?.agent_name, 'strictco.checker');
  assert.equal(review?.strict_agent, 1);

  dbApi.updateTaskStatus(review!.id, 'DONE', { doneComment: 'verdict: changes_requested' });
  await runVerificationChain(dbApi.getTask(review!.id)!);
  const iteration = child(review!.id, 'code');
  assert.equal(iteration?.agent_name, 'strictco.dev');
  assert.equal(iteration?.strict_agent, 1);

  const second = randomUUID();
  dbApi.createTask(second, 'review', 'strictco.checker', { type: 'review', project: PROJECT, strictAgent: true, deps: [iteration!.id] });
  dbApi.setTaskVerificationMeta(second, 2, code.id);
  dbApi.updateTaskStatus(second, 'DONE', { doneComment: 'verdict: pass' });
  await runVerificationChain(dbApi.getTask(second)!);
  const merge = child(second, 'merge');
  assert.equal(merge?.agent_name, 'strictco.integrator');
  assert.equal(merge?.strict_agent, 1);

  // Only a librarian with no project exists: a strict chain gets no doc.
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'strictco.integrator', 'merge', { channel: 'dispatcher' });
  dbApi.assignTaskMission(merge!.id, missionId);
  dbApi.updateTaskStatus(merge!.id, 'DONE', { doneComment: `merged ${'a'.repeat(40)}` });
  await maybeCreateDocTask(dbApi.getTask(merge!.id)!);
  assert.equal(child(merge!.id, 'doc'), undefined);

  agent('strictco.scribe', { cwd: projectCwd, project: PROJECT, role: 'librarian' });
  const chore = task('strictco.dev', 'chore', { strict: true });
  const choreMission = randomUUID();
  dbApi.createMission(choreMission, 'strictco.dev', 'chore', { channel: 'dispatcher' });
  dbApi.assignTaskMission(chore.id, choreMission);
  dbApi.updateTaskStatus(chore.id, 'DONE', { doneComment: 'done' });
  await maybeCreateDocTask(dbApi.getTask(chore.id)!);
  const doc = child(chore.id, 'doc');
  assert.equal(doc?.agent_name, 'strictco.scribe');
  assert.equal(doc?.strict_agent, 1);
});
