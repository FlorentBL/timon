/**
 * "Create a new step type…" from the canvas "+": the pipelines page opens the
 * Steps tab on a fresh template draft, and the pipeline editor, once the
 * template is saved, inserts a step made from it at that "+" (cancelling
 * comes back with the pipeline unchanged). The two tabs never live at the same
 * time, so the request and its outcome wait here, at module level, as the
 * pipeline drafts do in `pipeline-draft-store.ts`.
 */
import type { LibraryTemplate } from './pipeline-edit-model';

/** Where the new step goes: after `afterId` in the pipeline `pipelineId`
 *  (`''` in an empty pipeline: its first step), or in place of the step
 *  `afterId` when `replace` is set ("Replace with…"). */
export type NewStepTypeRequest = { pipelineId: string; afterId: string; replace?: boolean };
/** `template`: the one saved, or null when the person cancelled. */
export type NewStepTypeOutcome = NewStepTypeRequest & { template: LibraryTemplate | null };

let pending: NewStepTypeRequest | null = null;
let outcome: NewStepTypeOutcome | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function subscribeNewStepType(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Asks for a new step type to insert after `afterId`; the Steps tab opens on it. */
export function startNewStepType(request: NewStepTypeRequest): void {
  pending = { ...request };
  outcome = null;
  emit();
}

/** The request the Steps tab is answering, if any. */
export function newStepTypePending(): NewStepTypeRequest | null {
  return pending;
}

/** Ends the request with the saved template, or null when cancelled; the pipelines tab opens again. */
export function finishNewStepType(template: LibraryTemplate | null): void {
  if (!pending) return;
  outcome = { ...pending, template };
  pending = null;
  emit();
}

/** Is an outcome waiting for the pipeline editor? */
export function hasNewStepTypeOutcome(): boolean {
  return outcome !== null;
}

/** The outcome, once: the pipeline editor applies it. */
export function takeNewStepTypeOutcome(): NewStepTypeOutcome | null {
  const taken = outcome;
  outcome = null;
  return taken;
}
