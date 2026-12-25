/**
 * "Open in the editor" on an agent's proposal card: the proposed pipeline or
 * template waits here, for the life of the document, until the pipelines page
 * (or its Steps tab) takes it as an unsaved draft. One at a time: a second
 * click replaces the first, and taking it empties the slot, so a draft is
 * never handed over twice.
 *
 * A module, not the address: a definition does not fit in a URL, and nothing
 * of it should travel in one.
 */
import type { ProposalHandoff } from './kanban-proposal-model';

let pending: ProposalHandoff | null = null;
const listeners = new Set<() => void>();

export function handOff(next: ProposalHandoff): void {
  pending = structuredClone(next);
  for (const listener of listeners) listener();
}

/** The draft waiting for `target`, taken: the next call answers null. */
export function takeHandoff<T extends ProposalHandoff['target']>(target: T): Extract<ProposalHandoff, { target: T }> | null {
  if (!pending || pending.target !== target) return null;
  const taken = pending as Extract<ProposalHandoff, { target: T }>;
  pending = null;
  return taken;
}

/** Called when a draft is handed over while a page is already mounted. */
export function subscribeHandoff(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The address of the page that takes it: the pipeline selected, or the Steps tab. */
export function handoffHref(next: ProposalHandoff): string {
  if (next.target === 'step') return '/kanban/pipelines?tab=steps';
  return `/kanban/pipelines?pipeline=${encodeURIComponent(next.id ?? ':new')}`;
}
