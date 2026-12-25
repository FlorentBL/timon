/**
 * What a project changes in a Kanban pipeline for itself: a per-step patch of
 * the fields the step inspector edits, stored per (project, pipeline) in
 * `kanban_pipeline_adjustments`.
 *
 * A pipeline stays one, per account. A project patches only the settings of
 * its steps: never the arrows (`on`, `terminal`), never who runs a step (its
 * agent type, a legacy post or named agent), never the steps themselves
 * (adding or removing one is duplicating the pipeline). Only the fields that
 * differ from the pipeline are stored; the rest follows the pipeline as it
 * changes, and a field is reset by leaving it out.
 *
 * The pipeline with its project's patch on it (the effective definition) is
 * judged like a pipeline (`validateUserPipeline`: graph rules, templates,
 * models), and against the project (`pipelineUnavailable`). On a save, a
 * refusal names each field. When the pipeline changes afterwards, a patch that
 * no longer fits is kept and reported (`adjustmentIssues`), and a chain root
 * of that project is blocked rather than started without it: the project's
 * settings are never dropped behind its back.
 *
 * A chain root freezes the effective definition of its project
 * (`user-pipeline-step.ts`), so the precedence of a step's settings reads
 * agent < pipeline step < project adjustment < series plan < task: the patch
 * sits where the step's own value sat.
 *
 * Built-in pipelines are not adjusted: duplicate one to change it. A step that
 * writes on a remote is not either: who allowed that write decided on the
 * step as the pipeline wrote it.
 */
import { z } from 'zod';
import { dbApi, type DbViewer, type KanbanPipelineAdjustmentRow } from './db.js';
import { MAX_STEPS, type PipelineDefinition } from './pipeline-definition.js';
import {
  getKanbanPipeline, KanbanPipelineError, remoteWritingSteps, validateUserPipeline,
  type KanbanPipelineIssue, type KanbanPipelineWriteOptions,
} from './kanban-pipelines.js';
import { stepTemplateLookupForAccount } from './kanban-step-templates.js';
import { describePipelineUnavailable, pipelineUnavailable } from './pipeline-step-runner.js';

/** The step fields a project may set: the inspector's, but the arrows and the runner. */
export const ADJUSTABLE_STEP_FIELDS = [
  'instructions', 'output', 'proof', 'passWhen', 'repository', 'maxIterations', 'maxVisits',
  'backend', 'model', 'fallbackBackend', 'fallbackModel', 'onFail', 'config', 'assignee', 'deadlineHours',
] as const;
export type AdjustableStepField = typeof ADJUSTABLE_STEP_FIELDS[number];

/** Step fields a project never sets, each with why. */
const FIXED_STEP_FIELDS: Record<string, string> = {
  on: 'the arrows are the pipeline\'s: duplicate it to change them',
  terminal: 'the arrows are the pipeline\'s: duplicate it to change them',
  agentType: 'the agent type that runs a step is the pipeline\'s: duplicate it to change it',
  role: 'who runs a step is the pipeline\'s: duplicate it to change it',
  agent: 'who runs a step is the pipeline\'s: duplicate it to change it',
  id: 'a step\'s id is the pipeline\'s',
  kind: 'a step\'s kind is the pipeline\'s',
  template: 'a step\'s template is the pipeline\'s',
  capabilities: 'a step\'s capabilities are the pipeline\'s',
  scope: 'a step\'s scope is the pipeline\'s',
  createdBy: 'who creates a step is the pipeline\'s',
};

const stepIdSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/);

/** step id → field → value; `null` removes the pipeline's value for that project. */
export type AdjustmentSteps = Record<string, Partial<Record<AdjustableStepField, unknown>>>;

/** What a caller sends: the whole patch, which replaces the stored one. */
export const adjustmentBodySchema = z.strictObject({
  steps: z.record(stepIdSchema, z.record(z.string().max(40), z.unknown()))
    .refine((s) => Object.keys(s).length <= MAX_STEPS, `at most ${MAX_STEPS} steps`),
});

/** A project's adjustment as the operations return it. */
export type KanbanPipelineAdjustment = {
  project: string;
  pipeline_id: string;
  steps: AdjustmentSteps;
  updated_by: string | null;
  updated_at: number;
};

/** The adjustment, and how the pipeline reads in its project now. */
export type AdjustmentReport = KanbanPipelineAdjustment & {
  /** Why the patch no longer fits the pipeline; empty when it does. */
  issues: KanbanPipelineIssue[];
};

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function fromRow(row: KanbanPipelineAdjustmentRow): KanbanPipelineAdjustment {
  let steps: AdjustmentSteps = {};
  try {
    const parsed: unknown = JSON.parse(row.steps);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) steps = parsed as AdjustmentSteps;
  } catch { steps = {}; }
  return { project: row.project, pipeline_id: row.pipeline_id, steps, updated_by: row.updated_by, updated_at: row.updated_at };
}

/** Field errors of the patch's own shape: fixed fields, unknown ones. Unknown
 *  keys came from the caller and are counted, never repeated. */
function shapeIssues(steps: Record<string, Record<string, unknown>>): KanbanPipelineIssue[] {
  const issues: KanbanPipelineIssue[] = [];
  for (const [stepId, fields] of Object.entries(steps)) {
    let unknown = 0;
    for (const key of Object.keys(fields)) {
      if ((ADJUSTABLE_STEP_FIELDS as readonly string[]).includes(key)) continue;
      const fixed = Object.hasOwn(FIXED_STEP_FIELDS, key) ? FIXED_STEP_FIELDS[key] : undefined;
      if (fixed) issues.push({ path: ['steps', stepId, key], message: `not adjusted per project: ${fixed}` });
      else unknown++;
    }
    if (unknown > 0) issues.push({ path: ['steps', stepId], message: `${unknown === 1 ? 'one field' : `${unknown} fields`} a project does not adjust` });
  }
  return issues;
}

/**
 * The pipeline's definition with `steps` on it, as raw input for the pipeline
 * checks, and the steps of the patch the pipeline no longer has. A changed
 * repository setting gives the step its kind again, and a changed pass rule
 * its proof (`withAgentTypeDefaults`), unless the patch sets those too.
 */
export function applyAdjustment(def: PipelineDefinition, steps: AdjustmentSteps): { raw: Record<string, unknown>; issues: KanbanPipelineIssue[] } {
  const issues: KanbanPipelineIssue[] = [];
  const known = new Set(def.steps.map((s) => s.id));
  for (const stepId of Object.keys(steps)) {
    if (!known.has(stepId)) issues.push({ path: ['steps', stepId], message: 'the pipeline has no step of this id any more' });
  }
  const remote = new Set(remoteWritingSteps(def).map((s) => s.id));
  const raw = structuredClone(def) as unknown as Record<string, unknown> & { steps: Record<string, unknown>[] };
  raw.steps = raw.steps.map((step) => {
    const patch = steps[step.id as string];
    if (!patch || Object.keys(patch).length === 0) return step;
    if (remote.has(step.id as string)) {
      issues.push({ path: ['steps', step.id as string], message: 'a step that writes on a remote is not adjusted per project: duplicate the pipeline to change it' });
      return step;
    }
    const out: Record<string, unknown> = { ...step };
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete out[key];
      else out[key] = structuredClone(value);
    }
    if (step.agentType !== undefined) {
      if ('repository' in patch) delete out.kind;
      if ('passWhen' in patch && !('proof' in patch) && Array.isArray(out.proof)) {
        // The proof the former pass rule compiled to; the new rule compiles its own.
        out.proof = (out.proof as { id?: unknown }[]).filter((p) => p?.id !== 'review_verdict' && p?.id !== 'approved_by_human');
      }
    }
    return out;
  });
  return { raw, issues };
}

/**
 * The pipeline `pipelineId` with `project`'s adjustment on it, judged: the
 * definition when it holds, else every issue. `steps` judges a patch about
 * to be stored instead of the stored one. The templates resolve as its owner
 * sees them, as the pipeline's own saves do.
 */
export function effectiveDefinition(
  def: PipelineDefinition,
  project: string,
  steps: AdjustmentSteps,
  opts: Pick<KanbanPipelineWriteOptions, 'checkModels' | 'agentKnown' | 'agentRepository' | 'userKnown' | 'templates' | 'authorize'> = {},
): { definition: PipelineDefinition } | { issues: KanbanPipelineIssue[] } {
  if (Object.keys(steps).length === 0) return { definition: def };
  const applied = applyAdjustment(def, steps);
  if (applied.issues.length) return { issues: applied.issues };
  let definition: PipelineDefinition;
  try {
    const owner = dbApi.getKanbanPipeline(def.id)?.owner_user_id ?? null;
    definition = validateUserPipeline(
      applied.raw, opts.checkModels, opts.agentKnown, opts.agentRepository,
      opts.templates ?? stepTemplateLookupForAccount(owner), opts.userKnown,
    );
  } catch (err) {
    if (!(err instanceof KanbanPipelineError)) throw err;
    if (!err.issues.length) return { issues: [{ path: [], message: err.message }] };
    // The steps keep their order: an index names the step by its id, as the
    // patch does.
    return {
      issues: err.issues.map((issue) => {
        const step = issue.path[0] === 'steps' && typeof issue.path[1] === 'number' ? def.steps[issue.path[1]] : undefined;
        return step ? { ...issue, path: ['steps', step.id, ...issue.path.slice(2)] } : issue;
      }),
    };
  }
  const unavailable = pipelineUnavailable(definition, project);
  if (unavailable) return { issues: [{ path: ['steps', unavailable.step], message: describePipelineUnavailable(unavailable) }] };
  const refusal = opts.authorize?.(definition);
  if (refusal) throw new KanbanPipelineError('denied', refusal);
  return { definition };
}

/** The stored adjustment of `pipelineId` in `project`, or null. */
export function getAdjustment(project: string, pipelineId: string): KanbanPipelineAdjustment | null {
  const row = dbApi.getKanbanPipelineAdjustment(project, pipelineId);
  return row ? fromRow(row) : null;
}

/** Why the stored adjustment no longer fits `def` in its project; empty when it does. */
export function adjustmentIssues(adjustment: KanbanPipelineAdjustment, def: PipelineDefinition): KanbanPipelineIssue[] {
  const judged = effectiveDefinition(def, adjustment.project, adjustment.steps);
  return 'issues' in judged ? judged.issues : [];
}

/**
 * The definition a chain root of `project` freezes for the user pipeline
 * `def`: `def` itself when the project adjusts nothing, the effective one
 * when the adjustment holds, else the issues (the root is then blocked).
 */
export function projectDefinitionOf(def: PipelineDefinition, project: string | null): { definition: PipelineDefinition } | { issues: KanbanPipelineIssue[] } {
  if (def.builtin || !project) return { definition: def };
  const adjustment = getAdjustment(project, def.id);
  if (!adjustment) return { definition: def };
  return effectiveDefinition(def, project, adjustment.steps);
}

/** The pipeline a viewer adjusts: one they see, never a built-in. */
function adjustablePipeline(pipelineId: string, viewer: DbViewer | null | undefined): PipelineDefinition {
  const pipeline = getKanbanPipeline(pipelineId, viewer);
  if (!pipeline) throw new KanbanPipelineError('not_found', `unknown pipeline "${pipelineId}"`);
  if (pipeline.builtin) throw new KanbanPipelineError('forbidden', `"${pipelineId}" is a built-in pipeline: duplicate it to adjust it`);
  return pipeline.definition;
}

/** Every adjustment of `project` whose pipeline the viewer sees, each with its issues. */
export function listProjectAdjustments(project: string, viewer: DbViewer | null | undefined): AdjustmentReport[] {
  const out: AdjustmentReport[] = [];
  for (const row of dbApi.listKanbanPipelineAdjustments({ project })) {
    const pipeline = getKanbanPipeline(row.pipeline_id, viewer);
    if (!pipeline || pipeline.builtin) continue;
    const adjustment = fromRow(row);
    out.push({ ...adjustment, issues: adjustmentIssues(adjustment, pipeline.definition) });
  }
  return out;
}

/** The adjustment of `pipelineId` in `project` (empty when none) and its issues. */
export function readProjectAdjustment(project: string, pipelineId: string, viewer: DbViewer | null | undefined): AdjustmentReport & { effective: PipelineDefinition | null } {
  const def = adjustablePipeline(pipelineId, viewer);
  const adjustment = getAdjustment(project, pipelineId) ?? { project, pipeline_id: pipelineId, steps: {}, updated_by: null, updated_at: 0 };
  const judged = effectiveDefinition(def, project, adjustment.steps);
  return 'issues' in judged
    ? { ...adjustment, issues: judged.issues, effective: null }
    : { ...adjustment, issues: [], effective: judged.definition };
}

/**
 * Stores `input` as `project`'s whole adjustment of `pipelineId`, replacing
 * the one before; only the fields that differ from the pipeline are kept, and
 * an adjustment left with none is removed. Refused (`invalid`, each field
 * named) when it sets a field a project does not set, or when the pipeline
 * with it on would not run in the project.
 */
export function putProjectAdjustment(
  project: string,
  pipelineId: string,
  input: unknown,
  viewer: DbViewer | null | undefined,
  opts: KanbanPipelineWriteOptions = {},
): AdjustmentReport & { effective: PipelineDefinition } {
  const def = adjustablePipeline(pipelineId, viewer);
  // The landing is the pipeline's alone: a project already has its own
  // integration setting, which a pipeline with no landing follows. Named
  // rather than refused as an unknown field, so the caller learns why.
  if (input && typeof input === 'object' && Object.hasOwn(input, 'landing')) {
    throw new KanbanPipelineError('invalid', 'invalid adjustment', [{
      path: ['landing'],
      message: 'not adjusted per project: the landing is the pipeline\'s; a pipeline with none follows the project\'s integration setting',
    }]);
  }
  const parsed = adjustmentBodySchema.safeParse(input);
  if (!parsed.success) {
    throw new KanbanPipelineError('invalid', 'invalid adjustment', parsed.error.issues.map((i) => ({
      // Record keys came from the caller: only a step id the schema accepts is repeated.
      path: i.path.map((p) => (typeof p === 'number' || stepIdSchema.safeParse(p).success ? p as string | number : '(field)')),
      message: i.code === 'unrecognized_keys' ? 'unknown field' : i.message,
    })));
  }
  const shape = shapeIssues(parsed.data.steps);
  if (shape.length) throw new KanbanPipelineError('invalid', 'invalid adjustment', shape);
  // Only what differs from the pipeline: the rest keeps following it.
  const byId = new Map(def.steps.map((s) => [s.id, s as Record<string, unknown>]));
  const steps: AdjustmentSteps = {};
  for (const [stepId, fields] of Object.entries(parsed.data.steps)) {
    const step = byId.get(stepId);
    const kept: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fields)) {
      if (step && sameJson(value, step[key])) continue;
      kept[key] = value;
    }
    if (Object.keys(kept).length > 0 || !step) steps[stepId] = kept;
  }
  const judged = effectiveDefinition(def, project, steps, opts);
  if ('issues' in judged) throw new KanbanPipelineError('invalid', 'invalid adjustment', judged.issues);
  const now = (opts.now ?? Date.now)();
  if (Object.keys(steps).length === 0) dbApi.deleteKanbanPipelineAdjustment(project, pipelineId);
  else dbApi.putKanbanPipelineAdjustment({ project, pipeline_id: pipelineId, steps: JSON.stringify(steps), updated_by: viewer?.id ?? null, updated_at: now });
  return { project, pipeline_id: pipelineId, steps, updated_by: viewer?.id ?? null, updated_at: now, issues: [], effective: judged.definition };
}

/** Removes `project`'s adjustment of `pipelineId`: the project follows the pipeline again. */
export function deleteProjectAdjustment(project: string, pipelineId: string, viewer: DbViewer | null | undefined): boolean {
  adjustablePipeline(pipelineId, viewer);
  return dbApi.deleteKanbanPipelineAdjustment(project, pipelineId);
}

/** The projects whose adjustment of `def` no longer fits it, each with why:
 *  what a pipeline's change reports. */
export function unfitAdjustments(def: PipelineDefinition): { project: string; issues: KanbanPipelineIssue[] }[] {
  if (def.builtin) return [];
  return dbApi.listKanbanPipelineAdjustments({ pipelineId: def.id })
    .map(fromRow)
    .map((a) => ({ project: a.project, issues: adjustmentIssues(a, def) }))
    .filter((a) => a.issues.length > 0);
}
