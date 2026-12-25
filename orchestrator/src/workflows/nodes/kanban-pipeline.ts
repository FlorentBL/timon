/**
 * The workflow node `kanban.pipeline`: it starts a Kanban pipeline and waits
 * for the outcome of its chain. One block, by design: the workflow adds no
 * condition, branch or step inside the pipeline. The two engines stay apart;
 * this module only creates the chain's root task and reads how the chain ended.
 *
 * The root task goes through `createTaskFromBody`, the path and the checks of
 * `POST /api/tasks` with `pipeline` (the pipeline's availability by agent type
 * in the project, the delegation policy, the owner's LLM authority), acting as
 * the run's owner. Its return goes up to no pilot: the run follows the chain.
 */
import type express from 'express';
import { CHAIN_DONE, CHAIN_FAILED, dbApi, type TaskRow } from '../../db.js';
import { createTaskFromBody } from '../../plugins-bundled/kanban/routes.js';
import { requestHasPermission, viewerFromRequest, type RequestAuth } from '../../users/identity.js';
import { isBuiltinPipelineId } from '../../pipeline-modes.js';
import { getKanbanPipeline } from '../../kanban-pipelines.js';
import { rootTaskTypeOf } from '../../pipeline-definition.js';
import type { PipelineDefinition } from '../../pipeline-definition.js';
import { entryStepOf, terminalStepOf } from '../../pipeline-evaluator.js';
import { stepRunnerOf } from '../../pipeline-step-runner.js';
import { previewRoleAgent, roleForTaskType } from '../../agent-seed.js';
import { readRoles, type TaskRole } from '../../projects.js';
import { partsDepsGate } from '../../task-deps-gate.js';
import { approvalUnsettled } from '../../chain-approval.js';
import { hasOpenChainBarrier } from '../../chain-barrier.js';
import { chainStepOutcome } from '../../human-step.js';
import { interpolateTemplate } from '../template.js';
import type { KanbanPipelineNodeConfig } from './kanban-pipeline-config.js';

/** Why a pipeline node did not start, or why its chain stopped: a code, never a value. */
export type KanbanPipelineReason =
  | 'pipeline_unknown' | 'project_unknown' | 'pipeline_unavailable' | 'not_permitted' | 'no_agent' | 'task_refused'
  | 'root_deleted' | 'root_blocked' | 'step_blocked' | 'chain_stopped';

const REASON_TEXT: Record<KanbanPipelineReason, string> = {
  pipeline_unknown: 'the Kanban pipeline does not exist, or the workflow owner cannot use it',
  project_unknown: 'the project does not exist',
  pipeline_unavailable: 'the Kanban pipeline is not available in this project',
  not_permitted: 'the workflow owner may not start this Kanban pipeline',
  no_agent: 'no agent of the project can run the first step',
  task_refused: 'the root task was refused',
  root_deleted: 'the root task of the chain was deleted',
  root_blocked: 'the chain stopped: its root task is blocked',
  step_blocked: 'the chain stopped: one of its tasks is blocked',
  chain_stopped: 'the chain ended without reaching its terminal step',
};

/** The node's error line: the reason in words, no value of the run in it. */
export function kanbanPipelineReasonText(reason: KanbanPipelineReason): string {
  return `Kanban pipeline: ${REASON_TEXT[reason]}`;
}

/** What the node hands the next ones, on either port. */
export type KanbanPipelineOutput = {
  taskId: string | null; pipeline: string; project: string; outcome: 'done' | 'failed';
  reason?: KanbanPipelineReason; mergedSha?: string; output?: Record<string, unknown>;
};

/**
 * The request the root task is created with: the run's owner, as a token
 * acting for that account would be (its rights, read again now, and no
 * mission, so no pilot to inherit from). `undefined` on an install with no
 * account yet, where the API is open; null when the owner can no longer act.
 * A run with no owner on an install with accounts is a system run: the
 * operator's.
 */
function ownerRequest(ownerUserId: string | null): express.Request | null {
  let auth: RequestAuth | undefined;
  if (dbApi.countUsers() === 0) auth = undefined;
  else if (!ownerUserId) auth = { kind: 'daemon-token', user: null, isSuperadmin: true };
  else {
    const user = dbApi.getUserById(ownerUserId);
    if (!user || user.status !== 'active') return null;
    auth = { kind: 'api-token', user, isSuperadmin: user.is_superadmin, missionId: null };
  }
  // In process: no header, no peer address, nothing a check could read as a
  // claim (`X-TIMON-Mission`) or an origin.
  const req = { auth, headers: {}, socket: {}, method: 'POST', body: {}, header: () => undefined, get: () => undefined };
  return req as unknown as express.Request;
}

/** The agent the root task is recorded on: the entry step's runner, else the project's post for its type. */
function rootAgentOf(definition: PipelineDefinition | null, project: string, type: 'code' | 'chore'): string | null {
  if (definition) {
    const runner = stepRunnerOf(definition, entryStepOf(definition), project);
    if (runner) return runner;
  }
  let spec;
  try { spec = readRoles(project.toLowerCase())[type as TaskRole]; } catch { spec = undefined; }
  return previewRoleAgent(project, roleForTaskType(type), spec)?.agent ?? null;
}

function reasonOfRefusal(status: number, json: Record<string, unknown>): KanbanPipelineReason {
  if (status === 403) return 'not_permitted';
  if (json.code === 'kanban_pipeline_unavailable') return 'pipeline_unavailable';
  return 'task_refused';
}

export type KanbanPipelineStart =
  | { ok: true; taskId: string }
  | { ok: false; reason: KanbanPipelineReason };

/** Creates the chain's root task for the run's owner, or says why not. */
export function startKanbanPipeline(input: {
  config: KanbanPipelineNodeConfig; context: Record<string, unknown>; ownerUserId: string | null; runId: string;
}): KanbanPipelineStart {
  const { config } = input;
  const req = ownerRequest(input.ownerUserId);
  if (!req) return { ok: false, reason: 'not_permitted' };
  if (req.auth && !requestHasPermission(req, 'kanban:write')) return { ok: false, reason: 'not_permitted' };
  if (!dbApi.getProjectRow(config.project.toLowerCase())) return { ok: false, reason: 'project_unknown' };
  const builtin = isBuiltinPipelineId(config.pipeline);
  const definition = builtin ? null : getKanbanPipeline(config.pipeline, viewerFromRequest(req))?.definition ?? null;
  if (!builtin && !definition) return { ok: false, reason: 'pipeline_unknown' };
  const type = definition ? rootTaskTypeOf(definition) : 'code';
  const agent = rootAgentOf(definition, config.project, type);
  if (!agent) return { ok: false, reason: 'no_agent' };
  const made = createTaskFromBody(req, {
    title: interpolateTemplate(config.title, input.context).slice(0, 500),
    description: interpolateTemplate(config.description, input.context) || undefined,
    agent_name: agent,
    type,
    pipeline: config.pipeline,
    project: config.project,
    base: config.base ?? null,
    trace_id: input.runId,
  }, { silentReturn: true });
  const task = made.json.task as TaskRow | undefined;
  if (made.status !== 201 || !task) {
    console.warn(`[workflows] pipeline node refused (${made.status}): ${String(made.json.error ?? '')}`);
    return { ok: false, reason: reasonOfRefusal(made.status, made.json) };
  }
  return { ok: true, taskId: task.id };
}

/** How a chain stands: still going, or ended one way or the other. */
export type KanbanChainEnd =
  | { state: 'running' }
  | { state: 'done'; mergedSha?: string; output?: Record<string, unknown> }
  | { state: 'failed'; reason: KanbanPipelineReason };

const ACTIVE = new Set(['PENDING', 'IN_PROGRESS']);

/** Every task of the chain rooted at `rootId`, the root first. */
export function chainTasksOf(rootId: string): TaskRow[] {
  const byId = new Map<string, TaskRow>();
  for (const task of [...dbApi.listChainSteps(rootId), ...dbApi.listTasksByVerificationRoot(rootId)]) byId.set(task.id, task);
  return [...byId.values()].sort((a, b) => a.created_at - b.created_at);
}

/**
 * Has the chain of `rootId` ended, and how? `done` once it released its
 * dependents (`partsDepsGate`: the terminal step reached and, for a chain
 * that lands its work, merged), and for a user pipeline once its terminal
 * step was reached. `failed` when it stopped for good: the root deleted or
 * BLOCKED (a loop bound, a visit budget, a refusal that led nowhere), a task
 * of it BLOCKED, or nothing left to run short of the terminal step.
 *
 * A chain is only judged once it is settled: no task waiting or running, no
 * closing whose chaining is still on its way (`chain_ran`, the chain barrier)
 * and no person's decision not carried out yet. Judged earlier, the closing
 * of a step would read as the end, a moment before its next step exists.
 */
export function kanbanChainEnd(rootId: string): KanbanChainEnd {
  const root = dbApi.getTask(rootId);
  if (!root) return { state: 'failed', reason: 'root_deleted' };
  if (root.status === 'BLOCKED') return { state: 'failed', reason: 'root_blocked' };
  const tasks = chainTasksOf(rootId);
  const settling = tasks.some((t) => ACTIVE.has(t.status)
    || (t.status === 'DONE' && t.chain_ran !== CHAIN_DONE && t.chain_ran !== CHAIN_FAILED)
    || hasOpenChainBarrier(t.id)
    || approvalUnsettled(t));
  if (settling) return { state: 'running' };
  if (tasks.some((t) => t.status === 'BLOCKED')) return { state: 'failed', reason: 'step_blocked' };
  const chain = dbApi.chainDefinitionOf(root);
  const definition = chain.definition;
  const released = partsDepsGate({ type: 'code', deps: JSON.stringify([rootId]) }).ok;
  // A root that is not a code task is released as soon as it is DONE: its
  // chain's own terminal step says whether the pipeline got to its end.
  const ended = definition.builtin ? released : (root.type === 'code' && released) || terminalReached(definition, root, tasks);
  if (!ended) return { state: 'failed', reason: 'chain_stopped' };
  const mergedSha = [...tasks].reverse().find((t) => t.merged_commit_sha)?.merged_commit_sha ?? undefined;
  const output = terminalOutput(definition, root, tasks);
  return { state: 'done', ...(mergedSha ? { mergedSha } : {}), ...(output ? { output } : {}) };
}

/** The step a task of the chain stands for; the root stands for the entry step. */
function stepIdOf(task: TaskRow, root: TaskRow, definition: PipelineDefinition): string | undefined {
  return task.chain_step_id ?? (task.id === root.id ? entryStepOf(definition)?.id : undefined);
}

/** The latest task of the terminal step, when it is DONE. */
function terminalTask(definition: PipelineDefinition, root: TaskRow, tasks: TaskRow[]): TaskRow | undefined {
  const terminal = terminalStepOf(definition);
  if (!terminal) return undefined;
  const latest = tasks.filter((t) => stepIdOf(t, root, definition) === terminal.id).at(-1);
  return latest?.status === 'DONE' ? latest : undefined;
}

/** Reached on the terminal step's latest task DONE on a pass: a step that
 *  decides and refused, or a person who sent it back, leads elsewhere. */
function terminalReached(definition: PipelineDefinition, root: TaskRow, tasks: TaskRow[]): boolean {
  const latest = terminalTask(definition, root, tasks);
  const step = terminalStepOf(definition);
  return !!latest && !!step && chainStepOutcome(step.kind, latest, step) === 'pass';
}

/** The terminal step's handed-over contract, as its task closed it. */
function terminalOutput(definition: PipelineDefinition, root: TaskRow, tasks: TaskRow[]): Record<string, unknown> | undefined {
  const latest = terminalTask(definition, root, tasks);
  return latest ? dbApi.getTaskStepOutput(latest.id)?.output : undefined;
}
