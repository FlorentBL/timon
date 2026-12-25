/**
 * The workflow's Pipeline block (`kanban.pipeline`) away from React: the
 * links to the Pipelines page, the way back to the workflow, and which
 * pipeline the block picks up when the person comes back from creating one.
 *
 * The way back is the address (`?return=`), the pipelines known when the
 * person left are kept in the tab's session storage: a new pipeline is the
 * one the list did not hold then. Nothing of a pipeline travels in a URL.
 */
import { machineSessionStorage } from '@/lib/machines/machine-storage';
import type { KanbanPipelineView } from '@/plugins-client/kanban/pipeline-types';

/** The Pipelines page, on a pipeline or on the list, with a way back. */
export function pipelinesPageHref(opts: { pipeline?: string | null; project?: string | null; returnTo: string }): string {
  const params = new URLSearchParams();
  if (opts.pipeline) params.set('pipeline', opts.pipeline);
  if (opts.project) params.set('project', opts.project);
  params.set('return', opts.returnTo);
  return `/kanban/pipelines?${params.toString()}`;
}

/** The builder of `slug`, its node `nodeId` selected. */
export function workflowNodeHref(slug: string, nodeId: string): string {
  return `/workflows/${encodeURIComponent(slug)}?node=${encodeURIComponent(nodeId)}`;
}

/**
 * The way back the Pipelines page offers, from its `?return=`: only a page of
 * the workflows, on this origin. Anything else (another site, `//host`, a
 * scheme) is no way back.
 */
export function workflowReturnOf(search: string): string | null {
  const raw = new URLSearchParams(search).get('return');
  if (!raw || !raw.startsWith('/workflows/') || raw.includes('//') || raw.includes('\\')) return null;
  return raw;
}

/** The node `?node=` asks the builder to select. */
export function nodeOfSearch(search: string): string | null {
  return new URLSearchParams(search).get('node') || null;
}

const STORE_KEY = 'timon.workflows.pipelineReturn';

/** What the block remembers when the person leaves to create a pipeline. */
export type PipelineReturn = { workflowId: string; nodeId: string; known: string[]; at: number };

type SessionStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function sessionStore(): SessionStore | null {
  return machineSessionStorage();
}

export function rememberPipelineReturn(value: Omit<PipelineReturn, 'at'>, store: SessionStore | null = sessionStore(), now = Date.now()): void {
  try { store?.setItem(STORE_KEY, JSON.stringify({ ...value, at: now })); } catch { /* full or refused: no pick-up, nothing else lost */ }
}

/** Kept for an hour: a pipeline made later belongs to another errand. */
const RETURN_TTL_MS = 60 * 60 * 1000;

/** The errand of this block, taken: the next call answers null. */
export function takePipelineReturn(workflowId: string, nodeId: string, store: SessionStore | null = sessionStore(), now = Date.now()): PipelineReturn | null {
  let value: PipelineReturn | null = null;
  try {
    const raw = store?.getItem(STORE_KEY);
    const parsed = raw ? JSON.parse(raw) as Partial<PipelineReturn> : null;
    if (parsed && parsed.workflowId === workflowId && parsed.nodeId === nodeId && Array.isArray(parsed.known) && typeof parsed.at === 'number') {
      value = { workflowId, nodeId, known: parsed.known.filter((id): id is string => typeof id === 'string'), at: parsed.at };
      store?.removeItem(STORE_KEY);
    }
  } catch { return null; }
  return value && now - value.at <= RETURN_TTL_MS ? value : null;
}

/** The pipeline created since the person left: the newest one the list did not hold. */
export function pipelineCreatedSince(known: readonly string[], listed: readonly KanbanPipelineView[]): string | null {
  const fresh = listed.filter((p) => !p.builtin && !known.includes(p.id));
  fresh.sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0));
  return fresh[0]?.id ?? null;
}
