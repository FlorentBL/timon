/**
 * The pipeline evaluator: given a finished step of a code chain and the
 * chain's definition, says what comes next.
 *
 * A finished task is identified by its STEP (`tasks.chain_step_id`, read by
 * `chainStepOf` in `pipeline-chain.ts`), never by its type: a part may hold
 * several steps of one kind (two reviews), and a transition may lead to any
 * step of the part, an earlier one included.
 *
 * Three answers, no more:
 *  - `spawned`: the definition names the next step and the daemon creates it;
 *  - `waiting`: the chain goes on, but not through the daemon now: the
 *    step's output cannot be read (an unreadable review verdict), a loop
 *    reached its bound (the finished step sent the work back `maxIterations`
 *    times, or the step it leads to spent its visit budget), it waits for a person's approval
 *    (`approved_by_human`), or that person asked for changes the step has no
 *    `fail` transition for; a person or the pilot decides;
 *  - `ended`: the definition has nothing after this step (its terminal step,
 *    a step with no transition for this outcome, or a step it does not
 *    declare at all, such as a review in a code-only chain).
 *
 * What the evaluator does NOT decide: the built-in behaviours of a step kind
 * (`STEP_KIND_BEHAVIOURS`). A review only when the branch has changes, nothing
 * after a code task already marked merged, the review that blocks on an
 * unreadable verdict, the doc only with a librarian: the callers apply them
 * around the evaluator, as before. Nor does it assume a DONE step stays DONE
 * (a merge can be reopened by the integrity check, a root blocked at the
 * cap): it reads one finished step at a time, and the idempotence guards of
 * the callers stay where they are.
 *
 * Pure (no SQLite, no I/O): the dispatch gate (`merge-gate.ts`) and the wake
 * digest read it, and both must stay testable without the database.
 */
import {
  decidesOutcome, isHumanStepKind, requiresApproval, visitBudgetOf, type ChainStepKind, type PipelineDefinition, type PipelineStep, type StepEvent,
} from './pipeline-definition.js';
import { readReviewOutput, type ContractSource } from './pipeline-contracts.js';
import { parseReviewVerdict } from './review-verdict.js';

/** How a finished step left: its contract read as `pass`, as `fail`, not
 *  readable at all, or, for a person's step, past its deadline (`timeout`).
 *  Only a review or a person's step can fail; only a review is unreadable. */
export type StepOutcome = 'pass' | 'fail' | 'unreadable' | 'timeout';

/**
 * The first line of the comment the daemon closes a person's step with when
 * its deadline passed (`human-step.ts`). A person's step task is only ever
 * closed by the daemon, so its comment says how it left: this line, or the
 * verdict line its `review_verdict` proof read, or nothing (a pass).
 */
export const HUMAN_STEP_TIMEOUT_LINE = 'timeout: the step\'s deadline passed before anyone closed it';

/** Where a person's approval of a finished step stands (`chain_approvals`):
 *  absent until the chain asks for one. */
export type ApprovalState = 'pending' | 'approved' | 'changes_requested';

/**
 * What a user pipeline's chain already holds, read from its tasks
 * (`chainCountsOf` in `pipeline-chain.ts`), never counting a task that already
 * follows the finished step: a replay must not charge it twice.
 */
export type ChainCounts = {
  /** How many times the chain ran the step, however it reached it. */
  visits: (stepId: string) => number;
  /** How many times the step itself sent the work back to an earlier step:
   *  its own rounds, whatever other steps sent back. */
  sentBack: (stepId: string) => number;
};

/** Which bound stopped a loop: the `rounds` of the step that sends the work
 *  back, or the `visits` of the step it leads to. */
export type LoopBound = 'rounds' | 'visits';

export type ChainNext =
  | {
      kind: 'spawned';
      step: PipelineStep;
      /** Iteration of the step to create: one more when the transition goes
       *  back to a step written before the finished one (a loop), the same
       *  otherwise. */
      iteration: number;
    }
  | {
      kind: 'waiting';
      /** `awaiting_approval`: the step passed its other proofs and waits for
       *  a person. `changes_requested`: that person asked for changes and the
       *  step has no `fail` transition to send them to. `max_iterations`: a
       *  loop reached its bound (`max`, `bound`, `by`). */
      reason: 'unreadable_output' | 'max_iterations' | 'awaiting_approval' | 'changes_requested';
      /** The finished step. */
      step: PipelineStep;
      /** `max_iterations` only: the bound that was reached, and the step that
       *  carries it: the finished step (its `maxIterations`), or the step the
       *  loop leads back to (its visit budget). */
      max?: number;
      bound?: PipelineStep;
      by?: LoopBound;
    }
  | { kind: 'ended'; reason: 'terminal' | 'no_transition' | 'not_in_definition' };

/** A step of the part's chain: once per part, created by the daemon (or, for
 *  the entry step, by the plan). A step of another scope (the grouped merge
 *  the pilot creates for a whole job) is not one of them. */
export function isPartChainStep(step: Pick<PipelineStep, 'scope' | 'createdBy'>): boolean {
  return step.scope === 'part' && step.createdBy === 'daemon';
}

/** The part step `id` names, or undefined (a job step, or no such step). */
export function partStepById(def: PipelineDefinition, id: string | null | undefined): PipelineStep | undefined {
  if (!id) return undefined;
  return def.steps.find((s) => s.id === id && isPartChainStep(s));
}

/** The entry step: the first step, the one the chain's root task (the code
 *  task the plan creates) stands for. Undefined when it is not a part step. */
export function entryStepOf(def: PipelineDefinition): PipelineStep | undefined {
  const first = def.steps[0];
  return first && isPartChainStep(first) ? first : undefined;
}

/**
 * The FIRST part step of a kind. Only for what a kind decides as a whole (does
 * the chain review at all, a task created before step ids existed whose step
 * is inferred from its type, once, by the migration): never to say which step
 * a task stands for.
 */
export function partStepOf(def: PipelineDefinition, kind: string): PipelineStep | undefined {
  return def.steps.find((s) => s.kind === kind && isPartChainStep(s));
}

/** Does the part's chain hold a step of this kind? */
export function hasPartStepOfKind(def: PipelineDefinition, kind: string): boolean {
  return partStepOf(def, kind) !== undefined;
}

/** The part step whose completion releases the chain's dependents. */
export function terminalStepOf(def: PipelineDefinition): PipelineStep | undefined {
  return def.steps.find((s) => s.terminal && s.scope === 'part');
}

/**
 * What comes after the finished `step` (a step object, or its id), at
 * iteration `iteration`, that left with `outcome`.
 *
 * A step carrying `approved_by_human` is judged in order: its contract was
 * checked when it closed, its field proofs gave `outcome`, and only a step
 * that passed them waits for the person (`approval`, absent until the chain
 * asks). A step that failed them takes its `fail` transition without asking
 * anyone. Approved, it takes its `pass` transition; sent back, its `fail`
 * transition, bounded like any loop.
 *
 * A loop is a transition to a step written before the finished one: the step
 * it leads to belongs to one more iteration of the chain, the round every
 * task of it is numbered with. Two bounds stop a user pipeline's chain, both
 * read from its tasks (`counts`):
 *  - the rounds of the finished step: the `maxIterations`-th time IT sends the
 *    work back, the chain stops. The chain's iteration says nothing about it:
 *    another step may have started those rounds;
 *  - the visits of the step the transition leads to, a loop or not
 *    (`visitBudgetOf`): the global bound. Every task of a chain is a visit and
 *    every budget is finite, so every chain ends whatever its graph.
 * Without `counts` neither is checked: the answer is where the transition
 * leads, for a caller that creates nothing on it.
 *
 * A built-in has one step that loops: its iteration is that step's count, and
 * stays its only bound. Past a bound the chain waits for a person or the pilot.
 */
export function nextStep(
  def: PipelineDefinition,
  finished: {
    step: PipelineStep | string | null | undefined;
    outcome: StepOutcome;
    iteration: number;
    approval?: ApprovalState | null;
    counts?: ChainCounts;
  },
): ChainNext {
  // Read back by id: the caller's step object may come from another read of
  // the same definition.
  const step = partStepById(def, typeof finished.step === 'string' ? finished.step : finished.step?.id);
  if (!step) return { kind: 'ended', reason: 'not_in_definition' };
  if (finished.outcome === 'unreadable') return { kind: 'waiting', reason: 'unreadable_output', step };
  let event: StepEvent = finished.outcome;
  if (event === 'pass' && requiresApproval(step)) {
    if (finished.approval === 'changes_requested') {
      if (step.on.fail === undefined) return { kind: 'waiting', reason: 'changes_requested', step };
      event = 'fail';
    } else if (finished.approval !== 'approved') {
      return { kind: 'waiting', reason: 'awaiting_approval', step };
    }
  }
  const target = step.on[event];
  if (target === undefined) return { kind: 'ended', reason: step.terminal ? 'terminal' : 'no_transition' };
  const from = def.steps.indexOf(step);
  const to = def.steps.findIndex((s) => s.id === target);
  const next = def.steps[to];
  // The schema refuses a transition to a missing step, or to itself; a frozen
  // copy that slipped past it ends the chain rather than inventing a step.
  if (!next || to === from) return { kind: 'ended', reason: 'no_transition' };
  const iteration = to < from ? finished.iteration + 1 : finished.iteration;
  if (to < from) {
    // The rounds this step had, the one it starts now included.
    const rounds = def.builtin ? finished.iteration : finished.counts ? finished.counts.sentBack(step.id) + 1 : 0;
    if (rounds >= step.maxIterations) {
      return { kind: 'waiting', reason: 'max_iterations', step, max: step.maxIterations, bound: step, by: 'rounds' };
    }
  }
  // Every visit counts against the budget of the step it reaches, forward
  // ones included: a loop may re-enter a step through a forward arrow
  // (review A → review B → review A runs review B again).
  const budget = visitBudgetOf(next);
  if (finished.counts && finished.counts.visits(next.id) + 1 > budget) {
    return { kind: 'waiting', reason: 'max_iterations', step, max: budget, bound: next, by: 'visits' };
  }
  return { kind: 'spawned', step: next, iteration };
}

/**
 * The person's step a finished code step's chain still asks when the steps
 * after it that work on its branch (reviews, merges) have nothing to work on:
 * no Git, no changes, or a branch already marked merged. The daemon skips
 * those steps (`verification-loop.ts`) and follows their `pass` transitions,
 * as if each had passed, to the first person's step: a sign-off the pipeline
 * requires is never dropped because the branch is empty. `from` is the last
 * skipped step, the one whose `pass` leads to `person`. Null for a built-in,
 * and when that way reaches anything else first (a code step, a doc, its end):
 * the chain then ends at the code step, as it always did.
 */
export function personPastBranchSteps(
  def: PipelineDefinition, step: PipelineStep | undefined,
): { from: PipelineStep; person: PipelineStep } | null {
  if (def.builtin || !step) return null;
  const seen = new Set<string>([step.id]);
  let from = step;
  for (let next = partStepById(def, step.on.pass); next && !seen.has(next.id); next = partStepById(def, next.on.pass)) {
    if (isHumanStepKind(next.kind)) return from === step ? null : { from, person: next };
    if (next.kind !== 'review' && next.kind !== 'merge') return null;
    seen.add(next.id);
    from = next;
  }
  return null;
}

/** Does the chain create a step of `kind` right after this finished step? */
export function spawnsNext<K extends ChainStepKind>(
  next: ChainNext, kind: K,
): next is Extract<ChainNext, { kind: 'spawned' }> & { step: { kind: K } } {
  return next.kind === 'spawned' && next.step.kind === kind;
}

/**
 * The bound of the repair loop that starts at the step `stepId`: its
 * `maxIterations`. Undefined when the definition does not declare the step.
 */
export function maxIterationsOf(def: PipelineDefinition, stepId: string): number | undefined {
  return partStepById(def, stepId)?.maxIterations;
}

/**
 * The outcome of a finished task, read through its step kind's contract
 * (`pipeline-contracts.ts`). A review passes or fails on its verdict and is
 * unreadable without one; every other built-in kind leaves on `pass` when it
 * is DONE (a merge without a sha is refused or blocked by its own guard
 * before it gets here).
 */
export function stepOutcome(
  kind: string, task: ContractSource, step?: Pick<PipelineStep, 'kind' | 'proof' | 'agentType'>,
): StepOutcome {
  if (isHumanStepKind(kind)) {
    // Written by the daemon alone (`human-step.ts`), never by the person.
    if (task.done_comment?.startsWith(HUMAN_STEP_TIMEOUT_LINE)) return 'timeout';
    return parseReviewVerdict(task.done_comment).verdict === 'changes_requested' ? 'fail' : 'pass';
  }
  // A step run by an agent type decides only through its pass rule: a
  // decision is the verdict line its checked closing was stored with
  // (`withVerdictLine`), whatever its kind; a contract passes once DONE.
  if (step?.agentType !== undefined) {
    if (!decidesOutcome(step)) return 'pass';
  } else if (kind !== 'review') return 'pass';
  const reading = readReviewOutput(task);
  if (!reading.ok) return 'unreadable';
  return reading.output.verdict === 'pass' ? 'pass' : 'fail';
}

/**
 * Has the chain reached its terminal step? `done` says whether a step of the
 * chain is complete, as the caller reads it (for a full chain: the merge of
 * the last iteration DONE behind reviews that all passed). A definition
 * without a terminal step never releases its dependents.
 */
export function reachedTerminal(def: PipelineDefinition, done: (step: PipelineStep) => boolean): boolean {
  const terminal = terminalStepOf(def);
  return terminal ? done(terminal) : false;
}

/**
 * The doc step that documents a finished `step`: the doc step its `pass`
 * transition leads to, else the chain's first doc step. Undefined when the
 * part has none.
 */
export function docStepFor(def: PipelineDefinition, step: PipelineStep | undefined): PipelineStep | undefined {
  const after = partStepById(def, step?.on.pass);
  if (after?.kind === 'doc') return after;
  return partStepOf(def, 'doc');
}

/**
 * Is a finished task standing for `step` documented by its chain? The doc
 * goes on any terminal task, not only after the merge (a code task with no
 * changes gets it directly), so the question is whether the definition has a
 * doc step at all. A task that stands for none of the part's steps (a review
 * or merge created by hand, the grouped merge of a job: `step` undefined) is
 * documented, as every terminal task outside a pipeline is.
 */
export function documentsStep(def: PipelineDefinition, step: PipelineStep | undefined): boolean {
  if (!step) return true;
  return hasPartStepOfKind(def, 'doc');
}
