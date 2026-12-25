/**
 * Kanban pipeline and approval events as a third-party plugin receives them
 * (`ctx.events.on`): `kanban_pipeline_created|updated|deleted` and
 * `approval_pending|approval_resolved` (API 21).
 *
 * Built SYNCHRONOUSLY in the emitter's callback, i.e. inside the write that
 * caused it, then delivered deferred and SERIAL per plugin, as the other
 * facade events are (`automation-event-hub.ts`).
 *
 * Audience, as for the plugin's reads:
 *  - a pipeline event reaches only the plugin that owns the pipeline
 *    (`plugin:<id>`), in its job: a plugin never sees a person's pipelines;
 *  - an approval event reaches the plugins that may read its chain's root
 *    task (`taskEventAudience`): inside the identity of that task's owner,
 *    or the plugin's job for a root it owns or a granted project.
 *
 * `origin`: the writer of the pipeline; `system` for an approval the daemon
 * asked; the person who decided for a decision.
 */
import { bus, type BusEvent } from '../bus.js';
import { dbApi } from '../db.js';
import { onKanbanPipelineEvent, type RawKanbanPipelineEvent } from '../kanban-pipeline-events.js';
import { runPluginRequest, type PluginRequestIdentity } from './als.js';
import { pluginOwnerOf } from './automation-scope.js';
import { kanbanPipelineView } from './kanban-pipelines-facade.js';
import { taskEventAudience } from './task-events.js';
import type { Assert, Equals } from '../type-equality.js';

import type {
  PluginApprovalEvent, PluginApprovalEventKind, PluginKanbanPipelineEvent, PluginKanbanPipelineEventKind,
} from './sdk-contract/kanban-pipelines.js';

export const PLUGIN_KANBAN_PIPELINE_EVENT_KINDS = Object.freeze([
  'kanban_pipeline_created', 'kanban_pipeline_updated', 'kanban_pipeline_deleted',
] as const);
export const PLUGIN_APPROVAL_EVENT_KINDS = Object.freeze(['approval_pending', 'approval_resolved'] as const);
type _PipelineKindsMatchContract = Assert<Equals<(typeof PLUGIN_KANBAN_PIPELINE_EVENT_KINDS)[number], PluginKanbanPipelineEventKind>>;
type _ApprovalKindsMatchContract = Assert<Equals<(typeof PLUGIN_APPROVAL_EVENT_KINDS)[number], PluginApprovalEventKind>>;

export type PluginKanbanEventKind = PluginKanbanPipelineEventKind | PluginApprovalEventKind;
type PluginKanbanEvent = PluginKanbanPipelineEvent | PluginApprovalEvent;
export type PluginKanbanEventHandler = (ev: PluginKanbanEvent) => void | Promise<void>;

export function isPluginKanbanPipelineEventKind(kind: unknown): kind is PluginKanbanPipelineEventKind {
  return typeof kind === 'string' && (PLUGIN_KANBAN_PIPELINE_EVENT_KINDS as readonly string[]).includes(kind);
}

export function isPluginApprovalEventKind(kind: unknown): kind is PluginApprovalEventKind {
  return typeof kind === 'string' && (PLUGIN_APPROVAL_EVENT_KINDS as readonly string[]).includes(kind);
}

type Translated = { ev: PluginKanbanEvent; identity: PluginRequestIdentity | null };

/** A pipeline event for `pluginId`, or null when it does not own the pipeline. */
export function pluginKanbanPipelineEvent(raw: RawKanbanPipelineEvent, pluginId: string): Translated | null {
  if (raw.pipeline.builtin || raw.pipeline.owner_user_id !== pluginOwnerOf(pluginId)) return null;
  const ev: PluginKanbanPipelineEvent = Object.freeze({
    kind: raw.kind,
    pipelineId: raw.pipeline.definition.id,
    pipeline: Object.freeze(kanbanPipelineView(raw.pipeline, pluginId)),
    origin: raw.origin,
  });
  return { ev, identity: null };
}

type ApprovalBusEvent = Extract<BusEvent, { kind: 'approval_pending' | 'approval_resolved' }>;

/** An approval event for `pluginId`, or null when it may not read the chain. */
export function pluginApprovalEvent(raw: ApprovalBusEvent, pluginId: string, readsProjects: boolean): Translated | null {
  const root = dbApi.getTask(raw.rootId);
  if (!root) return null;
  const identity = taskEventAudience(pluginId, root, readsProjects);
  if (identity === undefined) return null;
  const row = dbApi.getChainApproval(raw.approvalId);
  const resolved = raw.kind === 'approval_resolved';
  const ev: PluginApprovalEvent = Object.freeze({
    kind: raw.kind,
    approvalId: raw.approvalId,
    approvalKind: row?.kind === 'publish' ? 'publish' : 'step',
    taskId: raw.taskId,
    rootTaskId: raw.rootId,
    stepId: raw.stepId,
    missionId: raw.missionId,
    ...(resolved ? { status: raw.status } : {}),
    origin: Object.freeze(resolved
      ? { kind: 'user', id: row?.resolved_by ?? null } as const
      : { kind: 'system', id: null } as const),
  });
  return { ev, identity };
}

class PluginKanbanEventHub {
  private readonly handlers = new Map<PluginKanbanEventKind, Set<PluginKanbanEventHandler>>();
  private readonly queue: Translated[] = [];
  private draining = false;
  private offPipelines: (() => void) | null = null;
  private listeningBus = false;

  constructor(
    private readonly pluginId: string,
    private readonly readsProjects: boolean,
    private readonly onEmpty: () => void,
  ) {}

  private enqueue(translated: Translated | null): void {
    if (!translated) return;
    this.queue.push(translated);
    if (!this.draining) { this.draining = true; setImmediate(() => { void this.drain(); }); }
  }

  private readonly onPipeline = (raw: RawKanbanPipelineEvent): void => {
    if (!this.handlers.get(raw.kind)?.size) return;
    try { this.enqueue(pluginKanbanPipelineEvent(raw, this.pluginId)); } catch (err) {
      console.error(`[plugin:${this.pluginId}] Kanban pipeline event translation failed: ${(err as Error).name}`);
    }
  };

  private readonly onBus = (ev: BusEvent): void => {
    if (ev.kind !== 'approval_pending' && ev.kind !== 'approval_resolved') return;
    if (!this.handlers.get(ev.kind)?.size) return;
    try { this.enqueue(pluginApprovalEvent(ev, this.pluginId, this.readsProjects)); } catch (err) {
      console.error(`[plugin:${this.pluginId}] approval event translation failed: ${(err as Error).name}`);
    }
  };

  subscribe(kind: PluginKanbanEventKind, handler: PluginKanbanEventHandler): () => void {
    let set = this.handlers.get(kind);
    if (!set) { set = new Set(); this.handlers.set(kind, set); }
    const entry: PluginKanbanEventHandler = (ev) => handler(ev);
    set.add(entry);
    if (!this.offPipelines) this.offPipelines = onKanbanPipelineEvent(this.onPipeline);
    if (!this.listeningBus) { bus.on('event', this.onBus); this.listeningBus = true; }
    return () => {
      set.delete(entry);
      if ([...this.handlers.values()].some((s) => s.size)) return;
      this.offPipelines?.();
      this.offPipelines = null;
      if (this.listeningBus) { bus.off('event', this.onBus); this.listeningBus = false; }
      this.onEmpty();
    };
  }

  private async drain(): Promise<void> {
    try {
      for (let next = this.queue.shift(); next; next = this.queue.shift()) {
        const { ev, identity } = next;
        for (const handler of [...(this.handlers.get(ev.kind) ?? [])]) {
          const run = () => handler(ev);
          try {
            await (identity ? runPluginRequest(identity, run) : run());
          } catch (err) {
            console.error(`[plugin:${this.pluginId}] ${ev.kind} handler failed: ${(err as Error).name}`);
          }
        }
      }
    } finally {
      this.draining = false;
    }
  }
}

// Keyed by plugin AND by what its manifest asks: the audience depends on it.
const hubs = new Map<string, PluginKanbanEventHub>();

export function subscribePluginKanbanEvent(
  pluginId: string,
  kind: PluginKanbanEventKind,
  handler: PluginKanbanEventHandler,
  readsProjects: boolean,
): () => void {
  const key = `${pluginId}\u0000${readsProjects ? 1 : 0}`;
  let hub = hubs.get(key);
  if (!hub) {
    const created: PluginKanbanEventHub = new PluginKanbanEventHub(pluginId, readsProjects, () => { if (hubs.get(key) === created) hubs.delete(key); });
    hub = created;
    hubs.set(key, hub);
  }
  return hub.subscribe(kind, handler);
}
