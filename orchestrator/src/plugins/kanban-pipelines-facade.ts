/**
 * `ctx.kanban.pipelines` and `ctx.approvals` (API 37): the Kanban pipelines a
 * plugin owns, and the approvals waiting on the caller's chains.
 *
 * - **Pipelines.** A plugin reads the built-ins and the pipelines it owns
 *   (owner `plugin:<id>`), and writes only those: whatever the account behind
 *   a request sees on the board, a plugin never reads or changes a person's
 *   pipeline. The operations are the store's (`kanban-pipelines.ts`), with the
 *   REST routes' validation and error shapes: an issue names its field by path
 *   and its step by id, never a value. In a request, writing also needs the
 *   caller's account to hold `kanban-pipelines:manage`, as the routes do. A
 *   plugin never chooses a step's LLM (backend, model, fallback), nor allows
 *   a remote write (an `open_pr` step, a kind with `writesRemote`): those
 *   stay a person's decisions in the editor. Every write is announced with the plugin as
 *   its origin (`kanban-pipeline-events.ts`).
 * - **Approvals.** `list` gives the pending approvals of the chains the caller
 *   reads: in a request, the root tasks that account sees; in a job, the ones
 *   this plugin owns or, with `kanban:read:project`, those of the projects the
 *   operator granted it. Ids and step only, never what the step handed over.
 *   Deciding is a person's gesture through the session routes: no `resolve`.
 */
import { dbApi, type ChainApprovalRow, type DbViewer } from '../db.js';
import {
  createKanbanPipeline, deleteKanbanPipeline, duplicateKanbanPipeline, getKanbanPipeline, KanbanPipelineError,
  listKanbanPipelines, updateKanbanPipeline, type KanbanPipeline, type KanbanPipelineWriteOptions,
} from '../kanban-pipelines.js';
import { emitKanbanPipelineEvent } from '../kanban-pipeline-events.js';
import { FIELD_TYPES, type FieldType, type PipelineDefinition } from '../pipeline-definition.js';
import { locatedIssues } from '../plugins-bundled/kanban/kanban-pipeline-routes.js';
import { scopedDb } from '../users/scoped-db.js';
import { pluginOwnerOf } from './automation-scope.js';
import { taskEventAudience } from './task-events.js';
import type { Assert, Equals } from '../type-equality.js';

import type {
  PluginApproval, PluginKanbanPipeline, PluginKanbanPipelineErrorCode, PluginKanbanPipelineInput,
  PluginKanbanPipelineIssue, PluginKanbanPipelinePatch, PluginPipelineFieldType,
} from './sdk-contract/kanban-pipelines.js';
export type {
  PluginApproval, PluginApprovalEvent, PluginApprovalEventKind, PluginApprovals, PluginKanbanPipeline,
  PluginKanbanPipelineErrorCode, PluginKanbanPipelineEvent, PluginKanbanPipelineEventKind, PluginKanbanPipelineEventMap,
  PluginKanbanPipelineInput, PluginKanbanPipelineIssue, PluginKanbanPipelinePatch, PluginKanbanPipelines,
  PluginPipelineConfigValue, PluginPipelineFieldType, PluginPipelineOutputField, PluginPipelineProof,
  PluginPipelineStepDefinition, PluginProofDefinition, PluginStepField, PluginStepJob, PluginStepKindDefinition,
  PluginStepResult, PluginStepRunContext,
} from './sdk-contract/kanban-pipelines.js';

/** The contract spells the field vocabulary out; compilation fails if they part. */
type _FieldTypesMatchContract = Assert<Equals<(typeof FIELD_TYPES)[number], PluginPipelineFieldType>>;
type _FieldTypeMatchContract = Assert<Equals<FieldType, PluginPipelineFieldType>>;

export class PluginKanbanPipelineError extends Error {
  constructor(
    readonly code: PluginKanbanPipelineErrorCode,
    message: string,
    readonly issues: PluginKanbanPipelineIssue[] = [],
  ) {
    super(message);
    this.name = 'PluginKanbanPipelineError';
  }
}

export type KanbanPipelineCallerScope = {
  pluginId: string;
  /** The caller of this request, `null` in a job. */
  viewer: DbViewer | null;
  /** No request: the plugin acts as `plugin:<id>`. */
  job: boolean;
};

export type ScopedKanbanPipelines = {
  list(): PluginKanbanPipeline[];
  get(id: string): PluginKanbanPipeline | undefined;
  create(input: PluginKanbanPipelineInput): PluginKanbanPipeline;
  update(id: string, patch: PluginKanbanPipelinePatch): PluginKanbanPipeline;
  duplicate(id: string, input?: { id?: string; name?: string }): PluginKanbanPipeline;
  delete(id: string): boolean;
};

export type ApprovalCallerScope = KanbanPipelineCallerScope & {
  /** The manifest declares `kanban:read:project`: a job also reads the granted projects. */
  readsProjects: boolean;
};

export type ScopedApprovals = { list(): PluginApproval[] };

/** A pipeline as `pluginId` reads it. Also what the lifecycle events carry. */
export function kanbanPipelineView(p: KanbanPipeline, pluginId: string): PluginKanbanPipeline {
  const def = structuredClone(p.definition) as PipelineDefinition;
  return {
    id: def.id, name: def.name, version: def.version, builtin: p.builtin,
    mine: !p.builtin && p.owner_user_id === pluginOwnerOf(pluginId),
    steps: def.steps as PluginKanbanPipeline['steps'],
    ...(def.remoteWrites ? { remoteWrites: def.remoteWrites } : {}),
    ...(def.plugins ? { plugins: def.plugins } : {}),
    createdAt: p.created_at, updatedAt: p.updated_at,
  };
}

/** The fields a step's LLM is chosen with: a person's choice, never a plugin's. */
const LLM_KEYS = ['backend', 'model', 'fallbackBackend', 'fallbackModel'] as const;

function llmRefusal(def: PipelineDefinition): string | null {
  const step = def.steps.find((s) => LLM_KEYS.some((key) => s[key] !== undefined));
  if (step) return `step "${step.id}": a plugin does not choose a step's LLM; a person sets it in the editor`;
  // Who a person's step waits for is a person's choice too: a plugin's step
  // waits for the chain's owner, who launched it.
  const named = def.steps.find((s) => s.assignee !== undefined && s.assignee !== 'owner');
  return named ? `step "${named.id}": a plugin does not choose who a person's step waits for; a person sets it in the editor` : null;
}

export function kanbanPipelinesFor(scope: KanbanPipelineCallerScope): ScopedKanbanPipelines {
  const owner = pluginOwnerOf(scope.pluginId);
  // The store reads and writes as this owner: it sees the built-ins and its
  // own rows, writes only its own, and stamps new rows with it.
  const self: DbViewer = { id: owner, isSuperadmin: false, permissions: [] };
  const origin = { kind: 'plugin', id: scope.pluginId } as const;
  const view = (p: KanbanPipeline) => kanbanPipelineView(p, scope.pluginId);

  // A plugin never allows a remote write, in a job or in a person's request
  // (calling a plugin is not consenting to what it saves): the store refuses
  // any definition whose remote-writing steps a person did not allow as they
  // are. A person allows them by duplicating the pipeline in the editor.
  const options = (): KanbanPipelineWriteOptions => ({ authorize: llmRefusal, decidesRemoteWrites: false });

  /** The store's refusal, in the facade's terms. */
  const translated = (err: unknown, steps: unknown): never => {
    if (err instanceof KanbanPipelineError) {
      const issues = locatedIssues(err.issues, steps);
      throw new PluginKanbanPipelineError(err.code, err.message, issues);
    }
    // Never the text of an unexpected failure: it may quote the definition.
    throw new PluginKanbanPipelineError('invalid', `the Kanban pipeline request failed (${err instanceof Error ? err.name : typeof err})`);
  };
  const sentSteps = (body: unknown): unknown => (body && typeof body === 'object' ? (body as { steps?: unknown }).steps : undefined);

  return {
    list() {
      return listKanbanPipelines(self).map(view);
    },

    get(id) {
      const p = typeof id === 'string' ? getKanbanPipeline(id, self) : null;
      return p ? view(p) : undefined;
    },

    create(input) {
      let created: KanbanPipeline;
      try { created = createKanbanPipeline(input, self, options()); } catch (err) { return translated(err, sentSteps(input)); }
      emitKanbanPipelineEvent({ kind: 'kanban_pipeline_created', pipeline: created, origin });
      return view(created);
    },

    update(id, patch) {
      let updated: KanbanPipeline;
      try { updated = updateKanbanPipeline(String(id), patch, self, options()); } catch (err) { return translated(err, sentSteps(patch)); }
      emitKanbanPipelineEvent({ kind: 'kanban_pipeline_updated', pipeline: updated, origin });
      return view(updated);
    },

    duplicate(id, input = {}) {
      let copy: KanbanPipeline;
      try { copy = duplicateKanbanPipeline(String(id), input, self, options()); } catch (err) {
        return translated(err, getKanbanPipeline(String(id), self)?.definition.steps);
      }
      emitKanbanPipelineEvent({ kind: 'kanban_pipeline_created', pipeline: copy, origin });
      return view(copy);
    },

    delete(id) {
      const p = typeof id === 'string' ? getKanbanPipeline(id, self) : null;
      if (!p) return false;
      try { deleteKanbanPipeline(id, self); } catch (err) { return translated(err, undefined); }
      emitKanbanPipelineEvent({ kind: 'kanban_pipeline_deleted', pipeline: p, origin });
      return true;
    },
  };
}

/** What a plugin reads of a pending approval. */
export function approvalView(row: ChainApprovalRow): PluginApproval {
  const task = dbApi.getTask(row.task_id);
  const root = dbApi.getTask(row.root_task_id);
  return {
    id: row.id, kind: row.kind === 'publish' ? 'publish' : 'step', taskId: row.task_id, rootTaskId: row.root_task_id,
    stepId: row.step_id, iteration: row.iteration, requestedAt: row.requested_at,
    missionId: task?.mission_id ?? null, project: root?.project ?? null,
  };
}

export function approvalsFor(scope: ApprovalCallerScope): ScopedApprovals {
  const visible = (row: ChainApprovalRow): boolean => {
    if (!scope.job) return !!scopedDb(scope.viewer).getTask(row.root_task_id);
    const root = dbApi.getTask(row.root_task_id);
    return !!root && taskEventAudience(scope.pluginId, root, scope.readsProjects) === null;
  };
  return {
    list() {
      return dbApi.listPendingChainApprovals().filter(visible).map(approvalView);
    },
  };
}
