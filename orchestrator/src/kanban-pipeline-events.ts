/**
 * The lifecycle of the Kanban pipelines (`kanban-pipelines.ts`), as the
 * daemon announces it to the plugins that follow it (`ctx.events.on`, see
 * `plugins/kanban-pipeline-event-hub.ts`).
 *
 * Whoever writes a pipeline says so here, with its ORIGIN: the routes (the
 * person, agent or daemon token behind the request), the plugin facade (that
 * plugin). A plugin that mirrors its pipelines elsewhere needs the origin to
 * drop the echo of its own writes. Emitting never throws and never blocks the
 * write that caused it.
 */
import { EventEmitter } from 'node:events';
import type { KanbanPipeline } from './kanban-pipelines.js';
import type { WriteOrigin } from './write-origin.js';

export type RawKanbanPipelineEvent = {
  kind: 'kanban_pipeline_created' | 'kanban_pipeline_updated' | 'kanban_pipeline_deleted';
  /** After the write; before it for a delete. */
  pipeline: KanbanPipeline;
  origin: WriteOrigin;
};

const emitter = new EventEmitter();
emitter.setMaxListeners(0);

export function emitKanbanPipelineEvent(event: RawKanbanPipelineEvent): void {
  try {
    emitter.emit('event', Object.freeze(event));
  } catch (err) {
    console.error(`[kanban-pipeline-events] ${event.kind} listener failed: ${(err as Error).name}`);
  }
}

export function onKanbanPipelineEvent(listener: (event: RawKanbanPipelineEvent) => void): () => void {
  emitter.on('event', listener);
  return () => { emitter.off('event', listener); };
}
