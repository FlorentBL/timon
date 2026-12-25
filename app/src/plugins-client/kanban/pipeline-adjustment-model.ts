/**
 * A project's adjustment of a pipeline, as its settings screen edits it: per
 * step, only the fields that differ from the pipeline. Mirror of the daemon's
 * `kanban-pipeline-adjustments.ts` (`ADJUSTABLE_STEP_FIELDS`,
 * `applyAdjustment`); pure, tested without a DOM. The daemon judges the
 * adjusted pipeline on save, graph rules and agent types in the project
 * included.
 */
import { REPOSITORY_KIND, type KanbanPipelineView, type PipelineStepView } from './pipeline-types';

/** The step fields a project may set: the inspector's, but the arrows and who runs it. */
export const ADJUSTABLE_STEP_FIELDS = [
  'instructions', 'output', 'proof', 'passWhen', 'repository', 'maxIterations', 'maxVisits',
  'backend', 'model', 'fallbackBackend', 'fallbackModel', 'onFail', 'config', 'assignee', 'deadlineHours',
] as const;
export type AdjustableStepField = (typeof ADJUSTABLE_STEP_FIELDS)[number];

/** step id → field → value; `null` removes the pipeline's value in the project. */
export type AdjustmentSteps = Record<string, Partial<Record<AdjustableStepField, unknown>>>;

type Loose = Record<string, unknown>;

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** The step as the project runs it: the patch on the pipeline's step. A
 *  changed repository setting gives the step the kind it stands for. */
export function adjustedStep(step: PipelineStepView, patch: AdjustmentSteps[string] | undefined): PipelineStepView {
  if (!patch || !Object.keys(patch).length) return step;
  const out: Loose = { ...step };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else out[key] = structuredClone(value);
  }
  const next = out as PipelineStepView;
  if (step.agentType !== undefined && next.repository) next.kind = REPOSITORY_KIND[next.repository];
  return next;
}

/** The pipeline as the project runs it. */
export function adjustedPipeline(pipeline: KanbanPipelineView, steps: AdjustmentSteps): KanbanPipelineView {
  return { ...pipeline, steps: pipeline.steps.map((s) => adjustedStep(s, steps[s.id])) };
}

/**
 * The patch that turns the pipeline's `base` step into `edited`: each
 * adjustable field that differs, `null` for a value the project removes.
 * Anything else an edit touched (an arrow, who runs it) stays the pipeline's.
 */
export function patchOf(base: PipelineStepView, edited: PipelineStepView): AdjustmentSteps[string] {
  const patch: AdjustmentSteps[string] = {};
  const b = base as unknown as Loose;
  const e = edited as unknown as Loose;
  for (const key of ADJUSTABLE_STEP_FIELDS) {
    if (sameJson(b[key], e[key])) continue;
    patch[key] = e[key] === undefined ? null : structuredClone(e[key]);
  }
  return patch;
}

/** `steps` with `stepId`'s patch replaced; a step with nothing left goes. */
export function withStepPatch(steps: AdjustmentSteps, stepId: string, patch: AdjustmentSteps[string]): AdjustmentSteps {
  const next = { ...steps };
  if (Object.keys(patch).length) next[stepId] = patch;
  else delete next[stepId];
  return next;
}

/** `steps` with one field of a step back to the pipeline's value. */
export function resetField(steps: AdjustmentSteps, stepId: string, field: AdjustableStepField): AdjustmentSteps {
  const { [field]: _gone, ...rest } = steps[stepId] ?? {};
  return withStepPatch(steps, stepId, rest);
}

/** The fields the project changed on a step, in the inspector's order. */
export function adjustedFields(steps: AdjustmentSteps, stepId: string): AdjustableStepField[] {
  const patch = steps[stepId] ?? {};
  return ADJUSTABLE_STEP_FIELDS.filter((f) => f in patch);
}

/** The steps the project adjusted. */
export function adjustedStepIds(steps: AdjustmentSteps): Set<string> {
  return new Set(Object.entries(steps).filter(([, p]) => Object.keys(p).length > 0).map(([id]) => id));
}

/** A field's value in a few words, to say what the pipeline has. */
export function fieldValueText(step: PipelineStepView, field: AdjustableStepField): string | null {
  const value = (step as unknown as Loose)[field];
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (field === 'output') return Object.keys(value as Loose).join(', ') || null;
  if (field === 'proof') return (value as { id: string }[]).map((p) => p.id).join(', ') || null;
  if (field === 'passWhen') return (value as { rule: string }).rule;
  return JSON.stringify(value);
}

/**
 * The daemon's refusals (`steps.<step id>.<field>`) placed as the inspector
 * reads them (`steps.<index>.<field>`), so each lands on its step and field.
 */
export function placeAdjustmentIssues<T extends { path: (string | number)[] }>(issues: readonly T[], steps: readonly Pick<PipelineStepView, 'id'>[]): T[] {
  return issues.map((issue) => {
    const [head, id, ...rest] = issue.path;
    const index = head === 'steps' && typeof id === 'string' ? steps.findIndex((s) => s.id === id) : -1;
    return index >= 0 ? { ...issue, path: ['steps', index, ...rest] } : issue;
  });
}
