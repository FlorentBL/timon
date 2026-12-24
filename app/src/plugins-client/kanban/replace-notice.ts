/**
 * What the last "Replace with…" took away, said under the step until the next
 * edit. Kept at module level, as `new-step-type.ts` keeps its outcome: a
 * replacement made from "Create a new step type…" is applied by the editor's
 * host, the notice is drawn by the editor, and the canvas menu and the
 * inspector both start one.
 */
import type { PipelineStepView } from './pipeline-types';
import type { ReplaceRemoval } from './pipeline-edit-model';

/** `after`: the steps the replacement produced; the notice holds while they are unchanged. */
export type ReplaceNotice = { pipelineId: string; stepId: string; after: string; removed: ReplaceRemoval[] };

let notice: ReplaceNotice | null = null;
const listeners = new Set<() => void>();

export function subscribeReplaceNotice(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setReplaceNotice(pipelineId: string, stepId: string, steps: readonly PipelineStepView[], removed: ReplaceRemoval[]): void {
  notice = removed.length ? { pipelineId, stepId, after: JSON.stringify(steps), removed } : null;
  for (const listener of listeners) listener();
}

export function currentReplaceNotice(): ReplaceNotice | null {
  return notice;
}

/** The removals to say under `stepId`, while the pipeline's steps are still the ones the replacement produced. */
export function replaceNoticeFor(
  current: ReplaceNotice | null, pipelineId: string, stepId: string, steps: readonly PipelineStepView[],
): ReplaceRemoval[] {
  return current && current.pipelineId === pipelineId && current.stepId === stepId && current.after === JSON.stringify(steps)
    ? current.removed : [];
}
