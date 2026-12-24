/**
 * The LLM of a user pipeline step's task (`userStepLlmOf`, `resolveRoleSpec`,
 * `resolveTaskLlm`, which must agree). From weakest to strongest: the agent's
 * own setting (the default) < the pipeline step's models (pre-filled by the
 * pipeline) < the series plan override (chosen at launch, per role then per
 * group), which keeps winning exactly as before; the task's own override stays
 * above all. Built-in steps never read anything from a pipeline.
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
await import('../tests/helpers/claude-provider.js');
const { upsertAgent } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { resolveRoleSpec, resolveTaskLlm } = await import('./dispatcher.js');
const { createKanbanPipeline } = await import('./kanban-pipelines.js');
const { setRole } = await import('./projects.js');
const { taskFallbackOf, userStepLlmOf } = await import('./user-pipeline-step.js');

function agent(name: string, config: Record<string, unknown>): void {
  upsertAgent({ name, system_prompt: 'witness', config: { cwd: process.cwd(), skills: [], mcp_servers: [], memory_scope: 'NONE', ...config } });
}
agent('llm.bare', {});
agent('llm.own-model', { backend: 'claude', model: 'opus' });
agent('llm.own-backend', { backend: 'claude' });
agent('llm.role.coder', { backend: 'claude', model: 'opus', project: 'llmrole' });

const flow = createKanbanPipeline({
  id: 'model-flow',
  name: 'Model flow',
  steps: [
    { id: 'code', kind: 'code', role: 'code', terminal: true, backend: 'claude', model: 'sonnet', fallbackBackend: 'none' },
  ],
}, null, { checkModels: () => [] }).definition;

/** A root code task of the pipeline, started so its chain froze the copy. */
function root(agentName: string, opts: { pipeline?: string; seriesId?: string } = {}) {
  const id = randomUUID();
  dbApi.createTask(id, 'part', agentName, { type: 'code', pipeline: opts.pipeline ?? flow.id, seriesId: opts.seriesId ?? null });
  const missionId = randomUUID();
  dbApi.createMission(missionId, agentName, 'part');
  dbApi.assignTaskMission(id, missionId);
  return dbApi.getTask(id)!;
}

test('agent default < step: an agent with no LLM of its own runs the step\'s backend and model', () => {
  const task = root('llm.bare');
  assert.deepEqual(userStepLlmOf(task), { backend: 'claude', model: 'sonnet', fallbackBackend: 'none', fallbackModel: undefined });
  const spec = resolveRoleSpec(task);
  assert.equal(spec.backend, 'claude');
  assert.equal(spec.model, 'sonnet');
  assert.deepEqual(resolveTaskLlm(task), { backend: 'claude', model: 'sonnet' });

  const ownBackend = root('llm.own-backend');
  assert.equal(resolveRoleSpec(ownBackend).backend, 'claude');
  assert.equal(resolveRoleSpec(ownBackend).model, 'sonnet');
});

test('agent default < step: the step\'s models, pre-filled by the pipeline, win over the agent\'s own model', () => {
  const task = root('llm.own-model');
  assert.equal(resolveRoleSpec(task).model, 'sonnet', 'the spawn runs the step\'s model, not the agent\'s opus');
  assert.deepEqual(resolveTaskLlm(task), { backend: 'claude', model: 'sonnet' });
});

test('agent default < step: the step\'s models win over the project role\'s', () => {
  setRole('llmrole', 'code', { agent: 'llm.role.coder', backend: 'claude', model: 'opus' });
  const task = root('llm.role.coder');
  assert.equal(resolveRoleSpec(task).model, 'sonnet');
  assert.deepEqual(resolveTaskLlm(task), { backend: 'claude', model: 'sonnet' });
  const builtin = root('llm.role.coder', { pipeline: 'full' });
  assert.equal(resolveRoleSpec(builtin).model, 'opus', 'a built-in step keeps the role\'s model');
});

test('step < series plan override: chosen at launch, it keeps winning over the step, and the task\'s own over all', () => {
  const seriesId = randomUUID();
  dbApi.setSeriesRole(seriesId, 'code', null, 'haiku');
  const task = root('llm.own-model', { seriesId });
  assert.equal(resolveRoleSpec(task).model, 'haiku', 'the series plan wins over the step and the agent');
  assert.equal(resolveTaskLlm(task).model, 'haiku');

  dbApi.updateTask(task.id, { modelOverride: 'opus' });
  const overridden = dbApi.getTask(task.id)!;
  assert.equal(resolveRoleSpec(overridden).model, 'opus');
});

test('a built-in chain reads nothing from a pipeline', () => {
  const task = root('llm.bare', { pipeline: 'full' });
  assert.equal(userStepLlmOf(task), null);
  assert.equal(resolveRoleSpec(task).model, null);
  assert.equal(resolveRoleSpec(task).backend, null);
});

test('the step\'s fallback travels as a level of its own, beside the task\'s', () => {
  const task = root('llm.bare');
  const step = userStepLlmOf(task);
  // Never in the task's own slot: there it would outrank the series plan.
  assert.deepEqual(taskFallbackOf(task, step), { backend: null, model: null, step: { backend: 'none', model: null } });
  assert.deepEqual(
    taskFallbackOf({ ...task, fallback_backend_override: 'claude', fallback_model_override: 'haiku' }, step),
    { backend: 'claude', model: 'haiku', step: { backend: 'none', model: null } },
  );
  assert.deepEqual(taskFallbackOf(task, null), { backend: null, model: null, step: null });
});
