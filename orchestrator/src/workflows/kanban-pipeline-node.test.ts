/**
 * The workflow node `kanban.pipeline` (slice 11e), on a throwaway TIMON_HOME:
 * the node creates its chain's root task through the task creation path,
 * waits, and resumes once the chain ends. Tasks close through
 * `POST /api/tasks/close`, so the post-close chain runs as on the board.
 *
 * `npm test -- src/workflows/kanban-pipeline-node.test.ts`
 */
import '../test-home.js';
import '../../tests/helpers/no-load-gate.js';
// A second account (the owner without rights, last test) needs a paid licence.
import '../../tests/helpers/paid-license.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, realpathSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { CHAIN_DONE, dbApi, type TaskRow } from '../db.js';
import { startTaskChain } from '../task-chain.js';
import { createKanbanPipeline } from '../kanban-pipelines.js';
import { createStepTemplate } from '../kanban-step-templates.js';
import { registerRoutes } from '../plugins-bundled/kanban/routes.js';
import { createDaemonAuthMiddleware } from '../plugins-bundled/http/auth.js';
import { pendingRootDefinitionOf } from '../user-pipeline-step.js';
import { mkAgent } from '../../tests/helpers/kanban-chain.js';
import { bus, type BusEvent } from '../bus.js';
import { advance, cancelRun, createRun, reconcile, scheduleKanbanPipelineCheck, settleKanbanPipelineNodes } from './engine.js';
import { parseWorkflowDefinition } from './schema.js';
import { nodeConfigJsonSchema, workflowNodeSpec } from './nodes/registry.js';
await import('../../tests/helpers/claude-provider.js');

const noCatalogue = { checkModels: () => [] };

// A project without Git: one writer, and a one-step pipeline handing over a summary.
const NOTES = 'notes';
const NOTES_DIR = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-pipeline-node-')));
dbApi.upsertProject(NOTES, { cwd: NOTES_DIR });
mkAgent('notes.writer', NOTES_DIR, 'research', NOTES);
createStepTemplate({ id: 'write', name: 'Write', executor: 'agent', agentType: 'research', instructions: 'Write it.', output: { summary: { type: 'markdown' } } }, null, noCatalogue);
const NOTE = createKanbanPipeline({ id: 'note', name: 'Note', steps: [{ id: 'write', template: 'write', terminal: true }] }, null, noCatalogue).definition;
// A step whose agent type the project has no agent of.
const DESIGNED = createKanbanPipeline({
  id: 'designed', name: 'Designed', steps: [{ id: 'design', agentType: 'ops', repository: 'none', terminal: true }],
}, null, noCatalogue).definition;

const app = express();
app.use((_req, res, next) => { res.setHeader('connection', 'close'); next(); });
app.use(express.json());
app.use(createDaemonAuthMiddleware({ token: 'pipeline-node-test', required: true }));
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const stopChain = startTaskChain();
after(() => { stopChain(); server.close(); });

const settle = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitChain(id: string): Promise<void> {
  const end = Date.now() + 10_000;
  while (dbApi.getTask(id)?.chain_ran !== CHAIN_DONE && Date.now() < end) await settle(20);
  assert.equal(dbApi.getTask(id)?.chain_ran, CHAIN_DONE, `chain of ${id} finished`);
}

async function close(id: string, body: { comment: string; output?: unknown }): Promise<void> {
  const task = dbApi.getTask(id)!;
  if (!task.mission_id) {
    const missionId = randomUUID();
    dbApi.createMission(missionId, task.agent_name, 'exec');
    dbApi.assignTaskMission(id, missionId, undefined, pendingRootDefinitionOf(task));
  }
  const r = await fetch(`${api}/api/tasks/close`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer pipeline-node-test' },
    body: JSON.stringify({ id, outcome: 'done', ...body }),
  });
  assert.equal(r.status, 200, `close of ${id} refused: ${await r.text()}`);
  await waitChain(id);
}

type Config = Record<string, unknown>;

/** start → pipe → result, plus a `failed` exit when `withFailed`. */
function workflow(config: Config, withFailed = false, ownerUserId: string | null = null): string {
  const def = {
    schemaVersion: 1, variables: [], settings: { maxParallel: 3, onError: 'fail' },
    nodes: [
      { id: 'start', type: 'trigger.manual', config: {} },
      { id: 'pipe', type: 'kanban.pipeline', config },
      { id: 'result', type: 'output', config: { template: '{{nodes.pipe.output.outcome}}' } },
      ...(withFailed ? [{ id: 'oops', type: 'output', config: { template: 'failed: {{nodes.pipe.output.reason}}' } }] : []),
    ],
    edges: [
      { id: 'a', from: 'start', fromPort: 'out', to: 'pipe', toPort: 'in' },
      { id: 'b', from: 'pipe', fromPort: 'done', to: 'result', toPort: 'in' },
      ...(withFailed ? [{ id: 'c', from: 'pipe', fromPort: 'failed', to: 'oops', toPort: 'in' }] : []),
    ],
  };
  const id = randomUUID(); const now = Date.now();
  dbApi.insertWorkflow({ id, slug: `wf-${id.slice(0, 8)}`, name: 'Pipeline', description: null, project: null, owner_user_id: ownerUserId, draft: JSON.stringify(def), published_version: 1, enabled: 1, created_at: now, updated_at: now, agent_name: null });
  dbApi.insertWorkflowVersion({ workflow_id: id, version: 1, definition: JSON.stringify(def), published_at: now, published_by: null });
  return id;
}

const NOTE_CONFIG: Config = { pipeline: NOTE.id, project: NOTES, title: 'Note on {{input.topic}}', description: 'About {{input.topic}}.' };

async function startRun(config: Config, withFailed = false, ownerUserId: string | null = null): Promise<string> {
  const run = createRun(workflow(config, withFailed, ownerUserId), { trigger: { kind: 'manual' }, input: { topic: 'gift cards' }, ownerUserId });
  await advance(run.id);
  return run.id;
}

function pipeNode(runId: string) {
  const row = dbApi.listWorkflowRunNodes(runId).filter((n) => n.node_id === 'pipe').at(-1)!;
  return { ...row, value: row.output ? JSON.parse(row.output) as Record<string, unknown> : null };
}

const rootOf = (runId: string): TaskRow => dbApi.getTask(String(pipeNode(runId).value?.taskId))!;

test('the config is validated, and the node type is listed with its ports and config schema', () => {
  const def = (config: Config) => ({
    schemaVersion: 1, variables: [], settings: {},
    nodes: [{ id: 'start', type: 'trigger.manual', config: {} }, { id: 'pipe', type: 'kanban.pipeline', config }],
    edges: [{ id: 'a', from: 'start', fromPort: 'out', to: 'pipe', toPort: 'in' }],
  });
  assert.doesNotThrow(() => parseWorkflowDefinition(def(NOTE_CONFIG)));
  assert.doesNotThrow(() => parseWorkflowDefinition(def({ ...NOTE_CONFIG, base: 'feat/cards' })));
  assert.throws(() => parseWorkflowDefinition(def({ project: NOTES, title: 't' })), /invalid config for pipe: pipeline/);
  assert.throws(() => parseWorkflowDefinition(def({ ...NOTE_CONFIG, title: ' ' })), /invalid config for pipe: title/);
  assert.throws(() => parseWorkflowDefinition(def({ ...NOTE_CONFIG, base: '--force' })), /invalid config for pipe: base/);
  assert.throws(() => parseWorkflowDefinition(def({ ...NOTE_CONFIG, agent: 'notes.writer' })), /invalid config for pipe/, 'no per-step setting');
  const spec = workflowNodeSpec('kanban.pipeline')!;
  assert.deepEqual(spec.ports.out, ['done', 'failed']);
  const schema = nodeConfigJsonSchema(spec) as { properties?: Record<string, unknown>; required?: string[] };
  assert.deepEqual(Object.keys(schema.properties ?? {}).sort(), ['base', 'description', 'pipeline', 'project', 'title']);
  assert.deepEqual([...(schema.required ?? [])].sort(), ['pipeline', 'project', 'title']);
});

test('the run creates the root task through the task path, waits, and resumes done with the handed-over output', async () => {
  const runId = await startRun(NOTE_CONFIG);
  const node = pipeNode(runId);
  assert.equal(node.status, 'waiting');
  const root = rootOf(runId);
  assert.deepEqual([root.title, root.description, root.pipeline, root.project, root.type, root.agent_name], ['Note on gift cards', 'About gift cards.', NOTE.id, NOTES, 'chore', 'notes.writer']);
  assert.equal(root.silent_return, 1, 'the run follows the chain: no return goes up to a pilot');
  assert.equal(root.trace_id, runId);

  await settleKanbanPipelineNodes();
  assert.equal(pipeNode(runId).status, 'waiting', 'a chain that has not ended keeps the node waiting');

  await close(root.id, { comment: 'written', output: { summary: 'Cards of 10 and 20.' } });
  dbApi.setTaskMergedSha(root.id, 'a'.repeat(40));
  await settleKanbanPipelineNodes();
  const done = pipeNode(runId);
  assert.equal(done.status, 'ok');
  assert.equal(done.taken_port, 'done');
  assert.deepEqual(done.value, {
    taskId: root.id, pipeline: NOTE.id, project: NOTES, outcome: 'done', mergedSha: 'a'.repeat(40), output: { summary: 'Cards of 10 and 20.' },
  });
  await settle(50);
  const run = dbApi.getWorkflowRun(runId)!;
  assert.equal(run.status, 'completed');
  assert.equal(JSON.parse(run.context).output, 'done');
});

test('a blocked root fails the node with its reason, through the failed port when the graph wired one', async () => {
  const runId = await startRun(NOTE_CONFIG, true);
  const root = rootOf(runId);
  dbApi.updateTaskStatus(root.id, 'BLOCKED', { blockedReason: 'loop bound reached' });
  await settleKanbanPipelineNodes();
  const node = pipeNode(runId);
  assert.deepEqual([node.status, node.taken_port], ['ok', 'failed']);
  assert.deepEqual(node.value, { taskId: root.id, pipeline: NOTE.id, project: NOTES, outcome: 'failed', reason: 'root_blocked' });
  assert.doesNotMatch(node.error ?? '', /loop bound/, 'the error is value-free');
  await settle(50);
  assert.equal(JSON.parse(dbApi.getWorkflowRun(runId)!.context).output, 'failed: root_blocked');
});

test('a deleted root fails the node; with no failed exit the run fails', async () => {
  const runId = await startRun(NOTE_CONFIG);
  const root = rootOf(runId);
  dbApi.deleteTask(root.id);
  await settleKanbanPipelineNodes();
  const node = pipeNode(runId);
  assert.equal(node.status, 'error');
  assert.equal(node.value?.reason, 'root_deleted');
  await settle(50);
  assert.equal(dbApi.getWorkflowRun(runId)!.status, 'failed');
});

test('a refused start fails the node: unknown pipeline, unavailable in the project, unknown project', async () => {
  for (const [config, reason] of [
    [{ ...NOTE_CONFIG, pipeline: 'nope' }, 'pipeline_unknown'],
    [{ ...NOTE_CONFIG, pipeline: DESIGNED.id }, 'pipeline_unavailable'],
    [{ ...NOTE_CONFIG, project: 'elsewhere' }, 'project_unknown'],
  ] as const) {
    const before = dbApi.listTasks().length;
    const runId = await startRun(config, true);
    const node = pipeNode(runId);
    assert.deepEqual([node.status, node.taken_port, node.value?.reason, node.value?.taskId], ['ok', 'failed', reason, null], reason);
    assert.equal(dbApi.listTasks().length, before, `${reason}: no task left behind`);
  }
});

test('the end of the chain resumes the node from the task events, once its chaining ran', async () => {
  // What `@timon/workflows` listens to (`plugins-bundled/workflows/index.ts`).
  const onEvent = (event: BusEvent) => { if (event.kind === 'task_done' || event.kind === 'task_blocked') scheduleKanbanPipelineCheck(); };
  bus.on('event', onEvent);
  try {
    const runId = await startRun(NOTE_CONFIG);
    const root = rootOf(runId);
    await close(root.id, { comment: 'written', output: { summary: 'Heard.' } });
    const end = Date.now() + 5_000;
    while (pipeNode(runId).status === 'waiting' && Date.now() < end) await settle(20);
    assert.equal(pipeNode(runId).status, 'ok');
    assert.deepEqual(pipeNode(runId).value?.output, { summary: 'Heard.' });
  } finally {
    bus.off('event', onEvent);
  }
});

test('after a restart, the catch-up resumes a node whose chain ended unseen', async () => {
  const runId = await startRun(NOTE_CONFIG);
  const root = rootOf(runId);
  await close(root.id, { comment: 'written', output: { summary: 'Done offline.' } });
  assert.equal(pipeNode(runId).status, 'waiting', 'nothing listened to the end');
  await reconcile();
  assert.equal(pipeNode(runId).status, 'ok');
  assert.equal(pipeNode(runId).value?.outcome, 'done');
});

test('a node is never resumed twice', async () => {
  const runId = await startRun(NOTE_CONFIG);
  const root = rootOf(runId);
  await close(root.id, { comment: 'written', output: { summary: 'Once.' } });
  await Promise.all([settleKanbanPipelineNodes(), settleKanbanPipelineNodes(), reconcile()]);
  await settle(50);
  const rows = dbApi.listWorkflowRunNodes(runId);
  assert.equal(rows.filter((n) => n.node_id === 'pipe').length, 1);
  assert.equal(rows.filter((n) => n.node_id === 'result' && n.status === 'ok').length, 1);
  assert.equal(dbApi.getWorkflowRun(runId)!.status, 'completed');
});

test('cancelling the run leaves the chain running on the board', async () => {
  const runId = await startRun(NOTE_CONFIG);
  const root = rootOf(runId);
  assert.equal(cancelRun(runId), true);
  const node = pipeNode(runId);
  assert.equal(node.status, 'cancelled');
  assert.equal(node.value?.taskId, root.id, 'the run still names the root task');
  assert.equal(dbApi.getTask(root.id)?.status, 'PENDING', 'the chain is not stopped');
  await close(root.id, { comment: 'written', output: { summary: 'Still ran.' } });
  await settleKanbanPipelineNodes();
  assert.equal(pipeNode(runId).status, 'cancelled', 'a cancelled run is not resumed');
});

// Last: an account makes every later run act as a signed-in owner.
test('an owner without the Kanban right cannot start a pipeline', async () => {
  const user = dbApi.createUser({ email: 'reader@example.com', name: 'Reader', passwordHash: 'x', source: 'test' });
  const before = dbApi.listTasks().length;
  const runId = await startRun(NOTE_CONFIG, true, user.id);
  const node = pipeNode(runId);
  assert.deepEqual([node.taken_port, node.value?.reason], ['failed', 'not_permitted']);
  assert.equal(dbApi.listTasks().length, before);
});
