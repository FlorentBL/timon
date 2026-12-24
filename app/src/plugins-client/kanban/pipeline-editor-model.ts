/**
 * What the pipeline editor draws, read from a definition and nothing else:
 * the stack of the steps run once per part, the steps run once per job below
 * it, and the arrows of the transitions. Pure, so the layout of the three
 * built-ins is tested without a DOM.
 */
import type { KanbanPipelineView, PipelineStepKind, PipelineStepProof, PipelineStepView } from './pipeline-types';
import { isDaemonRunKind, isPluginStepKind, STEP_KIND_BEHAVIOURS } from './pipeline-types';
import { MAX_VISITS } from './pipeline-edit-model';
import { decidesOutcome } from './agent-type-model';

/**
 * The canvas, top to bottom. The chain of one part is drawn once, as a stack
 * ("× N parts, in parallel"); a step run once per job (the grouped merge of
 * `code-group`, created by the pilot) waits for every part, so it sits below
 * the stack, outside it.
 */
export type CanvasLayout = { stack: PipelineStepView[]; job: PipelineStepView[] };

export function canvasLayout(pipeline: Pick<KanbanPipelineView, 'steps'>): CanvasLayout {
  return {
    stack: pipeline.steps.filter((s) => s.scope === 'part'),
    job: pipeline.steps.filter((s) => s.scope === 'job'),
  };
}

/**
 * One arrow of the canvas, one per transition of a step, so each keeps the
 * outcome it stands for: `pass` (green), `fail` (a forward failure path,
 * red), `loop` (a `fail` back to an earlier step: dashed red, with its round
 * bound) and `timeout` (muted). Any event may lead back to an earlier step
 * (the free graph): such an arrow is `back`, drawn on the loop side of the
 * column and bounded like the repair loop. `adjacent`: a pass to the very next
 * card of the stack, drawn as a short connector between the two cards; any
 * other arrow is drawn as an arc beside the column.
 */
export type CanvasArrowKind = 'pass' | 'fail' | 'loop' | 'timeout';

export type CanvasArrow = {
  from: string;
  to: string;
  kind: CanvasArrowKind;
  adjacent: boolean;
  /** The round bound of an arrow back (`maxIterations` of the step it leaves). */
  max?: number;
  /** A `pass` or a `timeout` that leads back to an earlier step (a backward
   *  `fail` is a `loop`). */
  back?: true;
  /** Set when the definition declares the transition but the daemon does not
   *  run it (see `transitionRuns`): the canvas draws it as declared only. */
  declared?: true;
};

export function canvasArrows(pipeline: Pick<KanbanPipelineView, 'steps'>): CanvasArrow[] {
  const { stack } = canvasLayout(pipeline);
  const index = new Map(stack.map((s, i) => [s.id, i]));
  const arrows: CanvasArrow[] = [];
  stack.forEach((step, i) => {
    for (const event of ['pass', 'fail', 'timeout'] as const) {
      const to = step.on[event];
      if (!to || !index.has(to)) continue;
      const back = index.get(to)! < i;
      let arrow: CanvasArrow;
      if (event === 'fail' && back) arrow = { from: step.id, to, kind: 'loop', adjacent: false, max: step.maxIterations };
      else if (back) arrow = { from: step.id, to, kind: event, adjacent: false, max: step.maxIterations, back: true };
      else arrow = { from: step.id, to, kind: event, adjacent: event === 'pass' && index.get(to) === i + 1 };
      arrows.push(transitionRuns(pipeline, step, event) ? arrow : { ...arrow, declared: true });
    }
  });
  return arrows;
}

/** Does the step's transition on `event` lead back to an earlier step? */
export function goesBack(pipeline: Pick<KanbanPipelineView, 'steps'>, step: PipelineStepView, event: 'pass' | 'fail' | 'timeout'): boolean {
  const target = step.on[event];
  if (!target) return false;
  const to = pipeline.steps.findIndex((s) => s.id === target);
  return to >= 0 && to < pipeline.steps.indexOf(step);
}

/**
 * Does the step's `fail` lead back to an earlier step? Then it is a loop the
 * daemon bounds by `maxIterations` (as it bounds any arrow back); a forward
 * `fail` is a plain path, with no round count (`nextStep` in
 * `pipeline-evaluator.ts`).
 */
export function failGoesBack(pipeline: Pick<KanbanPipelineView, 'steps'>, step: PipelineStepView): boolean {
  return goesBack(pipeline, step, 'fail');
}

/** Does any of the step's transitions lead back? Then `maxIterations` bounds its rounds. */
export function anyGoesBack(pipeline: Pick<KanbanPipelineView, 'steps'>, step: PipelineStepView): boolean {
  return (['pass', 'fail', 'timeout'] as const).some((event) => goesBack(pipeline, step, event));
}

/** Can a person's step fail? When it proves a verdict on what they hand over. */
function humanFails(step: Pick<PipelineStepView, 'kind' | 'proof'>): boolean {
  return step.kind === 'human' && step.proof.some((p) => p.id === 'review_verdict');
}

/**
 * Does the daemon run this declared transition of the step? A definition may
 * declare more than the daemon executes; the editor draws what is declared
 * and says what is not run. As the daemon reads it (`executableEvents` of
 * `pipeline-definition.ts`), to whichever part step it names:
 *  - `pass`: always run;
 *  - `fail`: a review (its verdict), a step a person approves (their request
 *    for changes), a person's step proving a verdict on what they hand over;
 *  - `timeout`: a person's step with a deadline.
 */
export function transitionRuns(
  _pipeline: Pick<KanbanPipelineView, 'steps'>,
  step: PipelineStepView,
  outcome: 'pass' | 'fail' | 'timeout',
): boolean {
  const target = step.on[outcome];
  if (!target) return false;
  if (outcome === 'pass') return true;
  if (outcome === 'timeout') return step.kind === 'human' && step.deadlineHours !== undefined;
  return decidesOutcome(step) || hasApproval(step) || humanFails(step);
}

/** The events a step can actually leave on (`executableEvents` of the daemon). */
export function stepEvents(step: PipelineStepView): ('pass' | 'fail' | 'timeout')[] {
  if (step.kind === 'human') return ['pass', ...(humanFails(step) ? ['fail' as const] : []), ...(step.deadlineHours !== undefined ? ['timeout' as const] : [])];
  return decidesOutcome(step) || hasApproval(step) ? ['pass', 'fail'] : ['pass'];
}

/** How many times one chain may run the step (`visitBudgetOf` of the daemon):
 *  its `maxVisits`, else the ceiling. Its `maxIterations` says nothing of it:
 *  that one counts what the step itself sends back. */
export function visitBudget(step: Pick<PipelineStepView, 'maxVisits'>): number {
  return Math.min(step.maxVisits ?? MAX_VISITS, MAX_VISITS);
}

/**
 * The part steps a chain can run more than once: those on a cycle of the
 * transitions the daemon runs. Their visit budget is what stops the loop, so
 * the canvas shows it on them.
 */
export function stepsInLoops(pipeline: Pick<KanbanPipelineView, 'steps'>): Set<string> {
  const part = pipeline.steps.filter((s) => s.scope === 'part');
  const ids = new Set(part.map((s) => s.id));
  const edges = new Map(part.map((s) => [s.id, stepEvents(s).map((e) => s.on[e]).filter((t): t is string => !!t && ids.has(t))]));
  const looped = new Set<string>();
  for (const start of part) {
    // Can `start` be reached again from its own successors?
    const seen = new Set<string>();
    const queue = [...(edges.get(start.id) ?? [])];
    while (queue.length) {
      const at = queue.shift()!;
      if (at === start.id) { looped.add(start.id); break; }
      if (seen.has(at)) continue;
      seen.add(at);
      queue.push(...(edges.get(at) ?? []));
    }
  }
  return looped;
}

/** Does a person approve the step once its other proofs pass? */
export function hasApproval(step: Pick<PipelineStepView, 'proof'>): boolean {
  return step.proof.some((p) => p.id === 'approved_by_human');
}

/**
 * What the daemon does when the person approving the step requests changes:
 *  - `loop`: back to the earlier step its `fail` names, bounded by
 *    `maxIterations` and that step's visit budget;
 *  - `forward`: on to the later step its `fail` names;
 *  - `waits`: no `fail`: the chain waits, and its pilot is told.
 */
export type ApprovalOtherwise = 'loop' | 'forward' | 'waits';

export function approvalOtherwise(pipeline: Pick<KanbanPipelineView, 'steps'>, step: PipelineStepView): ApprovalOtherwise {
  const target = step.on.fail ? pipeline.steps.find((s) => s.id === step.on.fail) : undefined;
  if (!target) return 'waits';
  return failGoesBack(pipeline, step) ? 'loop' : 'forward';
}

/**
 * What the daemon does when the step's verdict proof is not met (a review, or
 * a person's step proving a verdict):
 *  - `loop`: back to the earlier step its `fail` names, bounded by
 *    `maxIterations` and that step's visit budget;
 *  - `forward`: on to the later step its `fail` names;
 *  - `end`: no `fail`: the chain stops after it, nothing is blocked;
 *  - `declared`: the same stop, but the definition declares a `fail` the
 *    daemon does not run (see `transitionRuns`);
 *  - `block`: any other kind (a merge without a real sha is refused or
 *    blocked by its own guard).
 * An unreadable review verdict is apart: the review itself is blocked.
 */
export type ProofOtherwise = 'loop' | 'forward' | 'end' | 'declared' | 'block';

export function proofOtherwise(pipeline: Pick<KanbanPipelineView, 'steps'>, step: PipelineStepView): ProofOtherwise {
  if (!decidesOutcome(step) && !humanFails(step)) return 'block';
  if (!step.on.fail) return 'end';
  if (!transitionRuns(pipeline, step, 'fail')) return 'declared';
  // A code step placed after the review: created, with no round count.
  return failGoesBack(pipeline, step) ? 'loop' : 'forward';
}

/** The step a pass leads to, or null at the end of the chain. */
export function passTarget(pipeline: Pick<KanbanPipelineView, 'steps'>, step: PipelineStepView): PipelineStepView | null {
  return step.on.pass ? pipeline.steps.find((s) => s.id === step.on.pass) ?? null : null;
}

/** The built-in behaviours of a step, as ids of `STEP_KIND_BEHAVIOURS`, plus
 *  the wait of a step run once per job. Read-only, from the daemon's code. */
export function stepBehaviours(step: PipelineStepView): string[] {
  // A plugin's kind has the plugin step's behaviour, kept in the daemon too.
  if (isPluginStepKind(step.kind)) return ['plugin_runs_once_parts_complete', 'plugin_holds_dependents'];
  const own = [...(STEP_KIND_BEHAVIOURS[step.kind] ?? [])];
  // A wait step follows the pull request, not the parts.
  return step.scope === 'job' && !isDaemonRunKind(step.kind) ? ['waits_for_every_part', ...own] : own;
}

/** A proof in plain words: the dictionary key and its arguments. */
export function proofText(proof: PipelineStepProof): { key: string; vars: Record<string, string> } {
  switch (proof.id) {
    case 'review_verdict': return { key: 'kanbanPipelines.proof.review_verdict', vars: { field: proof.field, value: (proof.passing ?? [proof.equals]).join(' / ') } };
    case 'merged_sha': return { key: 'kanbanPipelines.proof.merged_sha', vars: { field: proof.field } };
    case 'approved_by_human': return { key: 'kanbanPipelines.proof.approved_by_human', vars: {} };
    case 'checks_green': return { key: 'kanbanPipelines.proof.checks_green', vars: {} };
    case 'pr_merged': return { key: 'kanbanPipelines.proof.pr_merged', vars: {} };
    default: return { key: 'kanbanPipelines.proof.plugin', vars: { proof: proof.id, field: proof.field } };
  }
}

/**
 * What the "Leaves when" band of a step says: its proofs in plain words, and
 * for a GitHub step the exit its kind has whatever it names (the pull request
 * opened, its checks green, approved on the forge, merged), once.
 */
export function leavesWhen(step: PipelineStepView): { key: string; vars: Record<string, string> }[] {
  const lines = step.proof.map(proofText);
  const own: Partial<Record<PipelineStepKind, string>> = {
    open_pr: 'kanbanPipelines.proof.pr_opened',
    wait_checks: 'kanbanPipelines.proof.checks_green',
    wait_remote_review: 'kanbanPipelines.proof.remote_review_approved',
    wait_remote_merge: 'kanbanPipelines.proof.pr_merged',
  };
  const key = own[step.kind];
  if (key && !lines.some((l) => l.key === key)) lines.push({ key, vars: {} });
  return lines;
}

/** The steps' chain in words for the list: `code → review → merge → doc`,
 *  the steps run once per job after a `+`. */
export function chainSummary(pipeline: Pick<KanbanPipelineView, 'steps'>): { part: PipelineStepKind[]; job: PipelineStepKind[] } {
  const { stack, job } = canvasLayout(pipeline);
  return { part: stack.map((s) => s.kind), job: job.map((s) => s.kind) };
}

/** Does the step carry its own instructions? (A built-in never does.) */
export function hasOwnInstructions(step: PipelineStepView): boolean {
  return step.instructions.trim().length > 0;
}

/** Built-ins first (in the daemon's order), then the account's pipelines by name. */
export function orderPipelines(pipelines: readonly KanbanPipelineView[]): { builtin: KanbanPipelineView[]; mine: KanbanPipelineView[] } {
  return {
    builtin: pipelines.filter((p) => p.builtin),
    mine: pipelines.filter((p) => !p.builtin).sort((a, b) => a.name.localeCompare(b.name)),
  };
}
