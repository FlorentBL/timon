/**
 * Steps run by an agent type end to end (slice 11a), on a throwaway
 * TIMON_HOME, the way the free-graph scenarios run a line: every task closes
 * through `POST /api/tasks/close` and the post-close chain runs on
 * `task_done`.
 *
 *   - a pipeline with no repository step runs in a project without Git: its
 *     root is a chore, its steps are chores of the chain, and a decision on a
 *     custom enum field passes on any of its passing values;
 *   - a person's entry step: the root waits for them, then the chain goes on
 *     to a coder that creates the worktree, a reviewer that reads it on its
 *     contract alone, and a merger that lands it, with real git;
 *   - a second step that writes the worktree reuses it;
 *   - the least busy agent of the type runs a step, ties by name;
 *   - no agent of the type in the project: the step's task is BLOCKED with
 *     the reason, and the pipeline is unavailable there (task creation);
 *   - the planner's root command follows the entry step.
 *
 * `npm test -- src/kanban-agent-type-scenarios.test.ts`
 */
import './test-home.js';
import '../tests/helpers/isolated-git.js';
import '../tests/helpers/no-load-gate.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { CHAIN_DONE, dbApi, type TaskRow } from './db.js';
import { startTaskChain } from './task-chain.js';
import { createKanbanPipeline } from './kanban-pipelines.js';
import { createStepTemplate } from './kanban-step-templates.js';
import { registerRoutes } from './plugins-bundled/kanban/routes.js';
import { createDaemonAuthMiddleware } from './plugins-bundled/http/auth.js';
import { pendingRootDefinitionOf, taskStepAgentOf, userPipelineStepOf } from './user-pipeline-step.js';
import { blockIfStepAgentUnavailable, openPersonEntry, previewTaskRouting, resolveWorktree } from './dispatcher.js';
import { closeHumanStepWith, holdsForPerson } from './human-step.js';
import { agentOfType, pipelineUnavailable, describePipelineUnavailable, stepRunnerOf, whyNotNamed } from './pipeline-step-runner.js';
import { pipelineCrew } from './pipeline-crew.js';
import { setRole } from './projects.js';
import { decodeDaemonMessage } from './daemon-message.js';
import { seriesPlanCommands } from './series-plan.js';
import { assertCanStart, childrenOf, git, mkAgent } from '../tests/helpers/kanban-chain.js';
await import('../tests/helpers/claude-provider.js');

const noCatalogue = { checkModels: () => [] };
const verdict = { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } };

// ── A project without Git: a writer and an editor ──────────────────────────
const NOTES = 'notes';
const NOTES_DIR = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-agent-type-nogit-')));
dbApi.upsertProject(NOTES, { cwd: NOTES_DIR });
mkAgent('notes.writer-b', NOTES_DIR, 'research', NOTES);
mkAgent('notes.writer-a', NOTES_DIR, 'research', NOTES);
mkAgent('notes.coder', NOTES_DIR, 'coder', NOTES);

createStepTemplate({ id: 'draft', name: 'Draft', executor: 'agent', agentType: 'research', instructions: 'Write the article.', output: { summary: { type: 'markdown' } } }, null, noCatalogue);
createStepTemplate({
  id: 'edit', name: 'Edit', executor: 'agent', agentType: 'research', instructions: 'Read the draft and decide.',
  output: { call: { type: 'enum', values: ['publish', 'polish', 'redo'] } },
  passWhen: { rule: 'decision', field: 'call', passing: ['publish', 'polish'] },
}, null, noCatalogue);
const ARTICLE = createKanbanPipeline({
  id: 'article', name: 'Article',
  steps: [{ id: 'draft', template: 'draft', on: { pass: 'edit' } }, { id: 'edit', template: 'edit', terminal: true, on: { fail: 'draft' } }],
}, null, noCatalogue).definition;

// ── A Git project: a person briefs, a coder writes, a reviewer reads, a merger lands
const SHOP = 'shop';
const REPO = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-agent-type-repo-')));
const WT_ROOT = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-agent-type-wt-')));
git(REPO, 'init', '-q', '-b', 'main');
writeFileSync(join(REPO, 'README.md'), 'shop\n');
git(REPO, 'add', '-A');
git(REPO, 'commit', '-qm', 'base');
git(REPO, 'checkout', '-q', '--detach');
dbApi.upsertProject(SHOP, { cwd: REPO });
mkAgent('shop.coder', REPO, 'coder', SHOP);
mkAgent('shop.reviewer', REPO, 'reviewer', SHOP);
mkAgent('shop.merger', REPO, 'merger', SHOP);
mkAgent('shop.lead', REPO, 'ops', SHOP);

const BRIEFED = createKanbanPipeline({
  id: 'briefed', name: 'Briefed by a person',
  steps: [
    { id: 'brief', kind: 'human', output: { scope: { type: 'markdown' } }, on: { pass: 'write' } },
    { id: 'write', agentType: 'coder', repository: 'writes_worktree', on: { pass: 'polish' } },
    { id: 'polish', agentType: 'coder', repository: 'writes_worktree', on: { pass: 'read' } },
    { id: 'read', agentType: 'reviewer', repository: 'reads_worktree', output: { notes: { type: 'markdown', required: false } }, on: { pass: 'land' } },
    {
      id: 'land', agentType: 'merger', repository: 'merges_branch', terminal: true,
      output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }],
    },
  ],
}, null, noCatalogue).definition;

// A step whose agent type the shop has no agent of.
const DESIGNED = createKanbanPipeline({
  id: 'designed', name: 'Designed',
  steps: [{ id: 'design', agentType: 'research', repository: 'none', terminal: true }],
}, null, noCatalogue).definition;

const app = express();
app.use((_req, res, next) => { res.setHeader('connection', 'close'); next(); });
app.use(express.json());
app.use(createDaemonAuthMiddleware({ token: 'agent-type-test', required: true }));
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const stopChain = startTaskChain();
after(() => { stopChain(); server.close(); });

const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitChain(id: string): Promise<TaskRow> {
  const end = Date.now() + 10_000;
  while (dbApi.getTask(id)?.chain_ran !== CHAIN_DONE && Date.now() < end) await settle(20);
  const task = dbApi.getTask(id)!;
  assert.equal(task.chain_ran, CHAIN_DONE, `chain of ${id} finished`);
  return task;
}

/** Starts a task as a dispatch does (its mission, and a root's frozen copy). */
function start(id: string): void {
  const task = dbApi.getTask(id)!;
  if (task.mission_id) return;
  const missionId = randomUUID();
  dbApi.createMission(missionId, task.agent_name, 'exec');
  dbApi.assignTaskMission(id, missionId, undefined, pendingRootDefinitionOf(task));
}

async function close(id: string, body: { comment: string; output?: unknown; merged_sha?: string }): Promise<TaskRow> {
  assertCanStart(id);
  start(id);
  const r = await fetch(`${api}/api/tasks/close`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer agent-type-test' },
    body: JSON.stringify({ id, outcome: 'done', ...body }),
  });
  assert.equal(r.status, 200, `close of ${id} refused: ${await r.text()}`);
  return waitChain(id);
}

async function createTask(body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> {
  const r = await fetch(`${api}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer agent-type-test' },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json() as Record<string, unknown> };
}

const RESEARCH = { agentType: 'research', kind: 'chore' };

const only = (rows: TaskRow[], label: string): TaskRow => {
  assert.equal(rows.length, 1, `exactly one ${label}`);
  return rows[0]!;
};

test('a pipeline with no repository step runs in a project without Git, deciding on a custom enum field', async () => {
  const created = await createTask({ title: 'The launch post', agent_name: 'notes.writer-a', project: NOTES, pipeline: ARTICLE.id, description: 'Announce it.' });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const rootId = String((created.json.task as { id?: string } | undefined)?.id ?? created.json.id);
  const root = dbApi.getTask(rootId)!;
  assert.equal(root.type, 'chore', 'the root follows its entry step');
  assert.equal(userPipelineStepOf(root, pendingRootDefinitionOf(root))?.step.id, 'draft');

  await close(rootId, { comment: 'drafted', output: { summary: 'A first draft.' } });
  const edit = only(childrenOf(rootId, 'chore'), 'edit step');
  assert.deepEqual([edit.chain_step_id, edit.verification_root_id, edit.worktree_path], ['edit', rootId, null]);
  assert.match(edit.agent_name, /^notes\.writer-[ab]$/);
  assert.match(edit.description ?? '', /## Original mission/);
  assert.doesNotMatch(edit.description ?? '', /verdict: pass|Diff \(stat\)|Branch to integrate/, 'no code or review boilerplate');

  // A value outside the passing ones fails: back to the draft, one round more.
  await close(edit.id, { comment: 'start over', output: { call: 'redo' } });
  const redraft = only(childrenOf(edit.id, 'chore'), 'second draft');
  assert.deepEqual([redraft.chain_step_id, redraft.iteration], ['draft', 2]);
  await close(redraft.id, { comment: 'redrafted', output: { summary: 'Better.' } });
  const reedit = only(childrenOf(redraft.id, 'chore'), 'second edit');
  // Any passing value passes: the chain ends on its terminal step.
  await close(reedit.id, { comment: 'good enough', output: { call: 'polish' } });
  assert.equal(childrenOf(reedit.id, 'chore').length, 0, 'the terminal step ends the chain');
  assert.equal(dbApi.getTask(rootId)?.status, 'DONE');
});

test('a person\'s entry: the root waits for them, then a coder writes, a second coder reuses the worktree, a reviewer reads, a merger lands', async () => {
  const created = await createTask({ title: 'Gift cards', agent_name: 'shop.lead', project: SHOP, pipeline: BRIEFED.id, description: 'Sell gift cards.' });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const rootId = String((created.json.task as { id?: string } | undefined)?.id ?? created.json.id);
  assert.equal(dbApi.getTask(rootId)?.type, 'chore');

  // The dispatch starts the chain on the root, which waits for a person.
  assert.equal(openPersonEntry(dbApi.getTask(rootId)!), true);
  const root = dbApi.getTask(rootId)!;
  assert.equal(root.chain_step_id, 'brief');
  assert.equal(dbApi.getChainPipeline(rootId)?.pipeline_id, BRIEFED.id, 'the root froze its pipeline');
  assert.ok(holdsForPerson(root), 'no agent ever runs it');
  assert.equal(openPersonEntry(root), false, 'opened once');
  const row = dbApi.humanStepOfTask(rootId)!;
  assert.deepEqual(closeHumanStepWith(row, 'someone', { scope: 'Cards of 10, 20 and 50.' }), { ok: true });
  await waitChain(rootId);

  // The coder creates the worktree (here as the dispatcher would).
  const write = only(childrenOf(rootId, 'code'), 'write step');
  assert.deepEqual([write.chain_step_id, write.agent_name, write.worktree_path], ['write', 'shop.coder', null]);
  assert.match(write.description ?? '', /first step of this chain to write in the repository/);
  const branch = `timon/task/${write.id}`;
  const wt = join(WT_ROOT, write.id);
  git(REPO, 'worktree', 'add', '-q', '-b', branch, wt, 'main');
  dbApi.setTaskWorktree(write.id, wt, branch, 'main');
  writeFileSync(join(wt, 'cards.txt'), 'gift cards\n');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-qm', 'work: gift cards');
  await close(write.id, { comment: 'cards added' });

  // A second step that writes the worktree reuses it.
  const polish = only(childrenOf(write.id, 'code'), 'polish step');
  assert.deepEqual([polish.chain_step_id, polish.worktree_path, polish.branch_name], ['polish', wt, branch]);
  writeFileSync(join(wt, 'cards.txt'), 'gift cards, polished\n');
  git(wt, 'commit', '-qam', 'work: polish');
  await close(polish.id, { comment: 'polished' });

  // The reviewer inherits the worktree, and passes on its contract alone.
  const read = only(childrenOf(polish.id, 'review'), 'read step');
  assert.deepEqual([read.chain_step_id, read.agent_name], ['read', 'shop.reviewer']);
  const inherited = await resolveWorktree(read, 'shop.reviewer');
  assert.equal(inherited?.path, wt, 'a step that reads the worktree works in the chain\'s');
  await close(read.id, { comment: 'reads well' });

  const land = only(childrenOf(read.id, 'merge'), 'land step');
  assert.deepEqual([land.chain_step_id, land.agent_name], ['land', 'shop.merger']);
  assert.match(land.description ?? '', new RegExp(`\`${branch}\` → \`main\``), 'it lands the branch the first coder wrote');
  const mwt = join(WT_ROOT, `merge-${land.id}`);
  git(REPO, 'worktree', 'add', '-q', '--detach', mwt, 'main');
  git(mwt, 'merge', '-q', '--no-ff', '-m', 'merge: integrate the task branch into main', branch);
  git(mwt, 'push', '-q', '.', 'HEAD:refs/heads/main');
  const done = await close(land.id, { comment: 'landed', merged_sha: git(REPO, 'rev-parse', 'main') });
  assert.equal(done.status, 'DONE');
});

test('the least busy agent of the type runs the step, ties broken by name', () => {
  assert.equal(agentOfType(RESEARCH, NOTES), 'notes.writer-a', 'a tie goes to the first name');
  const busy = randomUUID();
  dbApi.createTask(busy, 'Busy work', 'notes.writer-a', { type: 'chore', project: NOTES });
  assert.equal(agentOfType(RESEARCH, NOTES), 'notes.writer-b');
  // The task being dispatched never counts against its own agent.
  assert.equal(agentOfType(RESEARCH, NOTES, { exclude: busy }), 'notes.writer-a');
  assert.equal(agentOfType(RESEARCH, SHOP), null);
  assert.equal(agentOfType(RESEARCH, null), null);
  dbApi.updateTaskStatus(busy, 'DONE', { doneComment: 'done' });
});

// ── A project with several agents of a type, for who takes the step ─────────
const DESK = 'desk';
const DESK_DIR = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-agent-type-desk-')));
dbApi.upsertProject(DESK, { cwd: DESK_DIR });
mkAgent('desk.writer-a', DESK_DIR, 'research', DESK);
mkAgent('desk.writer-b', DESK_DIR, 'research', DESK);
mkAgent('desk.lead', DESK_DIR, 'ops', DESK);

/** A root of ARTICLE created on `agent`, as the API answers it. */
async function article(agent: string): Promise<{ root: TaskRow; warnings: string[] }> {
  const created = await createTask({ title: 'A note', agent_name: agent, project: DESK, pipeline: ARTICLE.id });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const id = String((created.json.task as { id: string }).id);
  return { root: dbApi.getTask(id)!, warnings: (created.json.warnings as string[] | undefined) ?? [] };
}

test('the agent chosen for the task runs its entry step, and runs it again when it is sent back', async () => {
  const { root, warnings } = await article('desk.writer-b');
  assert.equal(taskStepAgentOf(root), 'desk.writer-b', 'over the first name of a tie');
  assert.deepEqual(warnings, []);
  setRole(DESK, 'research', { agent: 'desk.writer-a' });
  assert.equal(taskStepAgentOf(root), 'desk.writer-b', 'over the pin');

  await close(root.id, { comment: 'drafted', output: { summary: 'A draft.' } });
  const edit = only(childrenOf(root.id, 'chore'), 'edit step');
  assert.equal(edit.agent_name, 'desk.writer-a', 'another step than the entry goes to the pinned agent');
  await close(edit.id, { comment: 'again', output: { call: 'redo' } });
  assert.equal(only(childrenOf(edit.id, 'chore'), 'second draft').agent_name, 'desk.writer-b');
  setRole(DESK, 'research', null);
});

test('with no agent of the type chosen, the pinned one runs the step, and the warning says why', async () => {
  setRole(DESK, 'research', { agent: 'desk.writer-b' });
  const { root, warnings } = await article('desk.lead');
  assert.equal(taskStepAgentOf(root), 'desk.writer-b');
  assert.match(warnings.join('\n'), /will be run by desk\.writer-b, not desk\.lead: desk\.lead is not a research agent of the task's project/);
  assert.deepEqual(pipelineCrew(ARTICLE, DESK).map((s) => s.agents), [['desk.writer-b'], ['desk.writer-b']]);
  setRole(DESK, 'research', null);
  assert.deepEqual(pipelineCrew(ARTICLE, DESK)[0]!.agents, ['desk.writer-a', 'desk.writer-b']);
});

test('the post of a product role is read for its agent type, and a later code round keeps the chosen agent', () => {
  mkAgent('desk.bench', DESK_DIR, 'coder', DESK);
  mkAgent('desk.zed', DESK_DIR, 'coder', DESK);
  setRole(DESK, 'code', { agent: 'desk.zed' });
  assert.equal(agentOfType({ agentType: 'coder', kind: 'code' }, DESK), 'desk.zed');
  const polish = BRIEFED.steps.find((s) => s.id === 'polish')!;
  const choice = { chosen: 'desk.bench' };
  assert.equal(stepRunnerOf(BRIEFED, polish, DESK, { ...choice, iteration: 1 }), 'desk.zed', 'not the entry step, first round');
  assert.equal(stepRunnerOf(BRIEFED, polish, DESK, { ...choice, iteration: 2 }), 'desk.bench');
  const read = BRIEFED.steps.find((s) => s.id === 'read')!;
  mkAgent('desk.reader-a', DESK_DIR, 'reviewer', DESK);
  mkAgent('desk.reader-b', DESK_DIR, 'reviewer', DESK);
  assert.equal(stepRunnerOf(BRIEFED, read, DESK, { chosen: 'desk.reader-b', iteration: 2 }), 'desk.reader-a', 'a review takes no choice');
  setRole(DESK, 'code', null);
});

test('an agent whose folder is gone runs nothing while another of the type can', async () => {
  const gone = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-agent-type-gone-')));
  // First by name and with no task: the one the old rule picked.
  mkAgent('desk.ab-gone', gone, 'merger', DESK);
  rmSync(gone, { recursive: true, force: true });
  const merger = { agentType: 'merger', kind: 'merge' };
  assert.equal(agentOfType(merger, DESK), 'desk.ab-gone', 'alone of its type, it keeps the step');
  mkAgent('desk.merger', DESK_DIR, 'merger', DESK);
  assert.equal(agentOfType(merger, DESK), 'desk.merger');
  assert.equal(agentOfType(merger, DESK, { chosen: 'desk.ab-gone' }), 'desk.merger', 'even chosen');
  setRole(DESK, 'merge', { agent: 'desk.ab-gone' });
  assert.equal(agentOfType(merger, DESK), 'desk.merger', 'even pinned');
  assert.equal(whyNotNamed('desk.ab-gone', merger, DESK, 'desk.merger'), 'the folder of desk.ab-gone no longer exists');
  setRole(DESK, 'merge', null);
});

test('no agent of the step\'s type in the project: unavailable at creation, BLOCKED with the reason at dispatch', async () => {
  const unavailable = pipelineUnavailable(DESIGNED, SHOP);
  assert.deepEqual(unavailable, { step: 'design', kind: 'chore', reason: 'no_agent_type', agentType: 'research' });
  assert.equal(describePipelineUnavailable(unavailable!), 'not available in this project: no research agent in this project');
  assert.equal(pipelineUnavailable(DESIGNED, NOTES), null);
  const refused = await createTask({ title: 'Mockups', agent_name: 'shop.lead', project: SHOP, pipeline: DESIGNED.id });
  assert.equal(refused.status, 400);
  assert.equal(refused.json.code, 'kanban_pipeline_unavailable');
  assert.match(String(refused.json.error ?? refused.json.message ?? ''), /no research agent in this project/);

  // A task created while the project had one, whose agents left since.
  const id = randomUUID();
  dbApi.createTask(id, 'Mockups', 'shop.lead', { type: 'chore', project: SHOP, pipeline: DESIGNED.id });
  const task = dbApi.getTask(id)!;
  assert.equal(taskStepAgentOf(task), null);
  const routing = previewTaskRouting(task);
  assert.equal(routing.source, 'named', 'never routed to the post of its task type');
  assert.equal(blockIfStepAgentUnavailable(task, userPipelineStepOf(task)), true);
  const blocked = dbApi.getTask(id)!;
  assert.equal(blocked.status, 'BLOCKED');
  assert.match(blocked.blocked_reason ?? '', /no research agent in this task's project runs the chore step/);
  assert.deepEqual(decodeDaemonMessage(blocked.blocked_reason_code)?.code, 'kanban_pipeline_step_agent_type_missing');
});

test('a task created with a type its pipeline\'s entry step does not give is refused', async () => {
  const refused = await createTask({ title: 'Wrong', agent_name: 'notes.writer-a', project: NOTES, pipeline: ARTICLE.id, type: 'code' });
  assert.equal(refused.status, 400);
  assert.match(JSON.stringify(refused.json), /root task is a chore task/);
});

test('the planner\'s root command follows the entry step', () => {
  const lookup = (id: string) => (id === ARTICLE.id ? ARTICLE : id === BRIEFED.id ? BRIEFED : null);
  const answer = { mode: 'kanban-full', pipeline: ARTICLE.id, roles: {} } as unknown as Parameters<typeof seriesPlanCommands>[0];
  const cmds = seriesPlanCommands(answer, [{ title: 'Launch post' }], undefined, lookup);
  assert.ok(cmds.some((c) => c.startsWith(`timon task create --type chore --pipeline ${ARTICLE.id} `)), cmds.join('\n'));
});
