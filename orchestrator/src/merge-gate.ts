/**
 * Dispatch gate: evaluates a task's dependencies before spawn.
 *
 * Why this module exists ("shipping fees overhaul" incident, L1→L7, 29-30/07):
 * the dispatcher considered a dep satisfied as soon as it had the DONE status,
 * without ever looking at the VERDICT carried by a `review` dep. Yet the
 * project orchestrators pre-wire the pipeline (code→review→merge→verify linked
 * by `deps` from creation): the `merge` task therefore left just as well on a
 * `changes_requested` as on a review closed without any verdict. Result on
 * that job: 3 unvalidated merges, including a batch where two bugs (N+1 on the hot
 * checkout path, silent exclusion of products from free shipping) stayed
 * on main for a day.
 *
 * The verification-loop, for its part, was correct (it only creates a merge on
 * `pass`) — but it does not control the PRE-CREATED merges. Hence a structural
 * guarantee here, at the dispatch point, rather than prose instructions in
 * the task descriptions.
 *
 * No SQLite import (`db.js` for its types only): testable without opening it.
 */
import type { TaskRow } from './db.js';
import { daemonMessage, type DaemonMessage } from './daemon-message.js';
import { builtinDefinitionFor } from './pipeline-modes.js';
import {
  entryStepOf, hasPartStepOfKind, partStepById, reachedTerminal, stepOutcome, type StepOutcome,
} from './pipeline-evaluator.js';
import { decidesOutcome, isHumanStepKind, type PipelineDefinition, type PipelineStep, type StepEvent } from './pipeline-definition.js';
import { parseReviewVerdict } from './review-verdict.js';

/** Result of the evaluation of a task's deps.
 *  - `ok`: the task can be dispatched.
 *  - `!ok` without `blockedReason`: normal wait (dep not finished yet).
 *  - `!ok` with `blockedReason`: final refusal — the task must go BLOCKED
 *    with this reason, otherwise a withheld merge is indistinguishable from a mere
 *    wait and nobody ever learns about it. */
export type DepGate =
  | { ok: true }
  | {
      ok: false;
      blockedReason: string | null;
      /** The code of `blockedReason`, for the webview to translate (TODO #1063). */
      blockedReasonCode?: DaemonMessage;
      waitingFor?: string;
      /** Set when the wait is "review requested changes, no repair iteration
       *  exists": the closure time of that review. The dispatcher turns a wait
       *  that outlasts `REPAIR_WAIT_BLOCK_MS` into a BLOCKED with a reason
       *  (`repairWaitStall`). Absent for every other wait. */
      awaitingRepairSince?: number;
      /** The refused review and its code task, set with `awaitingRepairSince`. */
      awaitingRepairOf?: { reviewId: string; codeId: string };
    };

const SATISFIED: DepGate = { ok: true };

/** Subset of TaskRow actually read here — lets the tests build minimal
 *  fixtures without fabricating a complete SQLite row. `iteration` and
 *  `verification_root_id` are optional: a dep outside a verification chain
 *  (code task created by hand, chore…) does not carry them. */
type GatedTask = Pick<TaskRow, 'type' | 'deps'> &
  Partial<Pick<TaskRow, 'base_branch' | 'landing' | 'parent_task_id' | 'verification_root_id' | 'chain_step_id'>>;
type DepTask = Pick<TaskRow, 'id' | 'type' | 'status' | 'done_comment'> &
  Partial<
    Pick<
      TaskRow,
      'iteration' | 'verification_root_id' | 'parent_task_id' | 'pipeline' | 'branch_name' | 'worktree_path' | 'deps' | 'updated_at'
      | 'merged_commit_sha' | 'base_branch' | 'integration_mode' | 'chain_step_id'
    >
  >;

/** Where a dependency's chain stands (`chain-landing.ts`), injected to keep
 *  this module SQLite-free. */
export type DepLanding = 'local' | 'integrated' | 'landed' | 'closed';
type LandingLookup = (dep: DepTask) => DepLanding;
const ALWAYS_LOCAL: LandingLookup = () => 'local';

/** All the tasks of a verification chain (same `verification_root_id`).
 *  Injected rather than imported: the module stays testable without SQLite. Empty
 *  default → behaviour from before the chain guard.
 *
 *  The `code` dependency guard injects a second, WIDER one
 *  (`evaluateDeps`, `listFullChain`): the root carries a null `verification_root_id`
 *  and the `merge` task is never labelled by the verification-loop, so
 *  the labelled lookup does not see them (see `dbApi.listVerificationChain`). The
 *  concurrent reviews guard keeps its own, unchanged. */
type ChainLookup = (rootId: string) => DepTask[];

const NO_CHAIN: ChainLookup = () => [];

/** The definition a `code` dependency's chain follows. Injected, like the
 *  chain lookups: the frozen copy lives in SQLite. */
export type DefinitionLookup = (dep: DepTask) => PipelineDefinition;

/** The dependency's OWN pipeline, built-ins only: what this gate has always
 *  read (see `codeChainGate`). */
const BUILTIN_OF_ROW: DefinitionLookup = (dep) => builtinDefinitionFor(dep.pipeline);

/** Where a dependency stands on a person's approval (`approved_by_human`,
 *  `chain-approval.ts` `depApprovalOf`): its own step's (null when that step
 *  waits for none), and, for a `code` dependency, its chain's terminal
 *  step's. */
export type DepApproval = {
  own: 'unasked' | 'pending' | 'approved' | 'changes_requested' | null;
  terminal: 'none' | 'not_asked' | 'asked' | 'approved';
};
/** Injected: the approvals live in SQLite. Default: none, as before approvals
 *  existed. */
export type ApprovalLookup = (dep: DepTask) => DepApproval;
const NO_APPROVAL: ApprovalLookup = () => ({ own: null, terminal: 'none' });

/** The user pipeline chain a dependency stands in: its root's frozen copy and
 *  the root's id. Null for a built-in chain, a chain with no frozen copy, and
 *  a task outside any chain. Injected: the copy lives in SQLite. Default:
 *  none, as before user pipelines existed. */
export type UserChainLookup = (dep: DepTask) => { definition: PipelineDefinition; rootId: string } | null;
const NO_USER_CHAIN: UserChainLookup = () => null;

/** How a finished step of a user pipeline's chain left. Injected: a person's
 *  step is read from its settlement, which lives in SQLite
 *  (`human-step.ts` `chainStepOutcome`). Default: its task's comment. */
export type OutcomeLookup = (kind: string, task: DepTask, step?: PipelineStep) => StepOutcome;
const OUTCOME_OF_COMMENT: OutcomeLookup = (kind, task, step) =>
  stepOutcome(kind, { done_comment: task.done_comment, merged_commit_sha: task.merged_commit_sha ?? null }, step);

/** Other reviews living on the same state of the code as `dep`: same verification
 *  chain, iteration >= its own.
 *
 * The iteration filter is load-bearing: a healthy chain almost always contains
 * `changes_requested` reviews from earlier iterations (that is what
 * triggered the following iterations) — counting them would block every
 * legitimate merge. What we look for are the CONCURRENT reviews of the same
 * state of the code, or more recent ones (in which case the verdict the merge depends on
 * is stale).
 */
function concurrentReviews(dep: DepTask, listChain: ChainLookup): DepTask[] {
  const rootId = dep.verification_root_id;
  if (!rootId) return [];
  const minIteration = dep.iteration ?? 0;
  return listChain(rootId).filter(
    (t) => t.type === 'review' && t.id !== dep.id && (t.iteration ?? 0) >= minIteration,
  );
}

/** Refusal reason carried by a DONE review, or null if it approves.
 *
 * `changes_requested` AND `unknown` (empty or unparsable done_comment) both
 * block: we prefer a readable stall to an unvalidated merge — the absence of a
 * verdict is precisely what let batch L5 through. The feedback is
 * copied into the reason so that the divergence is readable on the Kanban without having
 * to reopen the review.
 */
function verdictGate(review: DepTask): DepGate | null {
  const { verdict, feedback } = parseReviewVerdict(review.done_comment);
  if (verdict === 'pass') return null;
  if (verdict === 'changes_requested') {
    const finding = feedback?.trim() ?? '';
    return {
      ok: false,
      blockedReason:
        `Merge held: review ${review.id} carries the verdict "changes_requested". ` +
        `Address the feedback (new code iteration), then run a review again before merging.` +
        (finding ? `\n\nFinding:\n${finding}` : ''),
      blockedReasonCode: daemonMessage('merge_held_changes_requested', {
        reviewId: review.id,
        finding: finding || 'none',
      }),
    };
  }
  return {
    ok: false,
    blockedReasonCode: daemonMessage('merge_held_no_verdict', { reviewId: review.id }),
    blockedReason:
      `Merge held: review ${review.id} is DONE but its done_comment carries NO ` +
      `usable verdict (expected a first line \`verdict: pass\` or \`verdict: changes_requested\`). ` +
      `Without an explicit verdict there is no merge. Have the review closed again with a verdict, ` +
      `or unblock it by hand after reading the diff.`,
  };
}

/** Readable reason for waiting on a `code` dependency whose chain has not
 *  reached a DONE merge yet. */
function chainWait(
  dep: DepTask,
  chainTasks: DepTask[],
  reviewed = true,
  definition?: PipelineDefinition,
): { reason: string; awaitingRepairSince?: number; awaitingRepairOf?: { reviewId: string; codeId: string } } {
  const reviews = chainTasks.filter((t) => t.type === 'review');
  const codes = chainTasks.filter((t) => t.type === 'code');
  const lastIter = Math.max(0, ...[...reviews, ...codes].map((t) => t.iteration ?? 1));
  const newestCode = codes.filter((t) => (t.iteration ?? 1) === lastIter && t.status !== 'DONE')[0];
  if (newestCode) {
    return { reason: `code ${dep.id} DONE, but repair iteration ${lastIter} (${newestCode.id}) is ${newestCode.status}` };
  }
  // A user pipeline's chain waiting for a person (a step after a refused
  // review, after a skipped one, anywhere): a wait with no limit, the person
  // or the step's own deadline ends it, never a repair round.
  const rootId = dep.verification_root_id ?? dep.id;
  const user = definition && !definition.builtin ? definition : undefined;
  const person = user
    ? [...chainTasks].reverse().find((t) => t.status !== 'DONE' && isHumanStepKind(partStepById(user, stepIdOfChainTask(t, rootId, user))?.kind ?? ''))
    : undefined;
  if (person) return { reason: `step ${person.chain_step_id ?? '?'} (${person.id}) of the chain of code ${dep.id} waits for a person` };
  // A pipeline with no review step merges the code task itself.
  if (!reviewed) {
    const merge = latestMerge(chainTasks, codes.filter((t) => (t.iteration ?? 1) === lastIter));
    return { reason: merge ? `merge ${merge.id} of code ${dep.id} is ${merge.status}` : `code ${dep.id} DONE, its merge has not been created yet` };
  }
  const latest = reviews.filter((t) => (t.iteration ?? 1) === lastIter);
  if (latest.length === 0) {
    return { reason: `code ${dep.id} DONE, its review has not been created yet` };
  }
  const open = latest.find((t) => t.status !== 'DONE');
  if (open) return { reason: `review ${open.id} of code ${dep.id} is ${open.status}` };
  const refused = latest.find((t) => parseReviewVerdict(t.done_comment).verdict !== 'pass');
  if (refused) {
    const { verdict } = parseReviewVerdict(refused.done_comment);
    // The step a refused review of a user pipeline leads to on `fail`: only a
    // code step is the repair round the stall limit waits for. Another step
    // (a person's, a merge) is the chain going on, read from its own tasks.
    const reviewStep = user ? partStepById(user, stepIdOfChainTask(refused, rootId, user)) : undefined;
    const failsTo = user && reviewStep ? partStepById(user, reviewStep.on.fail) : undefined;
    if (verdict === 'changes_requested' && failsTo && failsTo.kind !== 'code') {
      return { reason: `review ${refused.id} of code ${dep.id} requested changes, its chain goes on to step ${failsTo.id}` };
    }
    return verdict === 'changes_requested'
      ? {
          reason: `review ${refused.id} of code ${dep.id} requested changes, waiting for the repair iteration`,
          awaitingRepairSince: refused.updated_at,
          awaitingRepairOf: { reviewId: refused.id, codeId: dep.id },
        }
      : { reason: `review ${refused.id} of code ${dep.id} has no usable verdict` };
  }
  const merge = latestMerge(chainTasks, latest);
  if (merge) return { reason: `merge ${merge.id} of code ${dep.id} is ${merge.status}` };
  return { reason: `review of code ${dep.id} passed, its merge has not been created yet` };
}

function dependsOnAny(task: DepTask, ids: Set<string>): boolean {
  try {
    return (JSON.parse(task.deps ?? '[]') as string[]).some((d) => ids.has(d));
  } catch {
    return false;
  }
}

/** Merge attached (through `deps`) to one of the given reviews; prefers a DONE merge. */
function latestMerge(chainTasks: DepTask[], reviews: DepTask[]): DepTask | undefined {
  const ids = new Set(reviews.map((r) => r.id));
  const merges = chainTasks.filter((t) => t.type === 'merge' && dependsOnAny(t, ids));
  return merges.find((m) => m.status === 'DONE') ?? merges[merges.length - 1];
}

/**
 * The step of a user pipeline a task of `dep`'s chain stands for: the one
 * the daemon recorded on it, the entry step for the root, else, for a task
 * written before step ids existed, the only part step of its kind.
 */
function stepIdOfChainTask(task: DepTask, rootId: string, definition: PipelineDefinition): string | undefined {
  if (task.chain_step_id) return task.chain_step_id;
  if (task.id === rootId) return entryStepOf(definition)?.id;
  const ofKind = definition.steps.filter((s) => s.kind === task.type && s.scope === 'part' && s.createdBy === 'daemon');
  return ofKind.length === 1 ? ofKind[0]!.id : undefined;
}

/**
 * Has `dep`'s chain reached `step` of its user pipeline? The latest task of
 * that step is DONE, a review on a `pass` verdict, and no later code round of
 * the chain still runs (a loop that will reach the step again), as the
 * built-in rule reads a newer code iteration.
 */
function stepReached(
  step: PipelineStep, dep: DepTask, chainTasks: DepTask[], definition: PipelineDefinition, outcomeOf: OutcomeLookup,
): boolean {
  const rootId = dep.verification_root_id ?? dep.id;
  const tasks = chainTasks.some((t) => t.id === dep.id) ? chainTasks : [dep, ...chainTasks];
  const of = tasks.filter((t) => stepIdOfChainTask(t, rootId, definition) === step.id);
  const latest = of[of.length - 1];
  if (!latest || latest.status !== 'DONE') return false;
  // A step that decides (a review's verdict, an agent type's decision) is
  // reached on its pass; a step run by an agent type that passes on its
  // contract is reached once DONE, a review included.
  if (step.agentType !== undefined) {
    if (decidesOutcome(step) && outcomeOf(step.kind, latest, step) !== 'pass') return false;
  } else if (step.kind === 'review' && parseReviewVerdict(latest.done_comment).verdict !== 'pass') return false;
  // A person's step reaches the terminal only on a pass: a failed verdict or
  // a deadline that passed leads elsewhere, or ends the chain unreached.
  if (isHumanStepKind(step.kind) && outcomeOf(step.kind, latest) !== 'pass') return false;
  return !tasks.slice(tasks.indexOf(latest) + 1).some((t) => t.status !== 'DONE' && t.type === 'code');
}

/**
 * Is `task` the step the daemon created after `dep` on the transition `dep`'s
 * step took, in a user pipeline's chain? It carries a step of that chain
 * (`chain_step_id`), was created after `dep` (`parent_task_id`), belongs to
 * the same root, and `dep`'s step leads to that step on the event its outcome
 * selects (`fail` when a person sent `dep` back). Such a task is the chain
 * going on, as the evaluator decided: the gates that guard a dependent
 * against an unfinished or refused chain (the terminal wait, a review's
 * verdict) do not apply to it. A built-in chain, a task created by hand or a
 * transition the outcome did not select never qualifies.
 */
function chainTransitionOf(
  task: GatedTask,
  dep: DepTask,
  chain: { definition: PipelineDefinition; rootId: string } | null,
  sentBack: boolean,
  outcomeOf: OutcomeLookup = OUTCOME_OF_COMMENT,
): boolean {
  if (!chain || chain.definition.builtin) return false;
  if (!task.chain_step_id || !task.parent_task_id || task.parent_task_id !== dep.id) return false;
  if (task.verification_root_id && task.verification_root_id !== chain.rootId) return false;
  if (dep.id !== chain.rootId && dep.verification_root_id && dep.verification_root_id !== chain.rootId) return false;
  const to = partStepById(chain.definition, task.chain_step_id);
  const from = partStepById(chain.definition, stepIdOfChainTask(dep, chain.rootId, chain.definition));
  if (!to || !from) return false;
  let event: StepEvent;
  if (sentBack) event = 'fail';
  else {
    const outcome = outcomeOf(from.kind, dep, from);
    if (outcome === 'unreadable') return false;
    event = outcome;
  }
  return from.on[event] === to.id;
}

/** The tasks `task` was chained after, parent by parent, up to its root:
 *  the steps whose outcomes the evaluator already read to reach it. */
function lineageOf(task: GatedTask, getTask: (id: string) => DepTask | undefined): Set<string> {
  const seen = new Set<string>();
  let parent = task.parent_task_id ?? null;
  while (parent && !seen.has(parent)) {
    seen.add(parent);
    parent = getTask(parent)?.parent_task_id ?? null;
  }
  return seen;
}

/** The user pipeline chain a task is a step of, and the step it follows. */
export type OwnChain = { rootId: string; parentId: string };

/**
 * The user pipeline chain `task` is itself a step of, or null for anything
 * that merely depends on a chain. A step is judged on the transition that led
 * to it: the task it was created after (`parent_task_id`, one of its
 * dependencies) took the transition that leads to its step
 * (`chainTransitionOf`). A review round also depends on the code task it
 * reads: that dependency is of its own chain without being the step it
 * follows, and must not hold it (`evaluateDeps`), or it would wait for a
 * terminal step it is on the way to.
 *
 * Only the daemon writes the fields read here, no route or plugin does: a
 * task made by hand carries no step. One filled field would not be enough
 * either, the parent's outcome has to select the step.
 */
export function ownChainOf(
  task: GatedTask,
  getTask: (id: string) => DepTask | undefined,
  approvalOf: ApprovalLookup,
  userChainOf: UserChainLookup,
  outcomeOf: OutcomeLookup,
): OwnChain | null {
  if (!task.chain_step_id || !task.parent_task_id || task.landing || !depIdsOf(task).includes(task.parent_task_id)) return null;
  const parent = getTask(task.parent_task_id);
  if (!parent || parent.status !== 'DONE') return null;
  const chain = userChainOf(parent);
  if (!chain) return null;
  const sentBack = approvalOf(parent).own === 'changes_requested';
  return chainTransitionOf(task, parent, chain, sentBack, outcomeOf) ? { rootId: chain.rootId, parentId: parent.id } : null;
}

function depIdsOf(task: Pick<TaskRow, 'deps'>): string[] {
  try {
    const deps: unknown = JSON.parse(task.deps);
    return Array.isArray(deps) ? deps as string[] : [];
  } catch {
    return [];
  }
}

/**
 * `code` dependency guard: a `code` task of the `full` pipeline goes DONE
 * BEFORE its review and its merge exist, so a dependent started on a
 * `main` without its dependency's work (ACP job, 29/09/2026; only
 * the `scheduled_at` spacing made up for it).
 *
 * The dependency is satisfied only if the merge of the LAST iteration of its
 * chain is DONE. Always a wait (never BLOCKED): chain in progress,
 * blocked or in changes_requested, chain not created yet — a human or a
 * repair iteration unblocks it, and the reason is logged.
 *
 * Exceptions, where no chain can (or must) exist:
 *  - code-self / code-group pipeline: the code step is the terminal step of
 *    their definition (the coder, or a group merge, integrates);
 *  - `review`, `merge` or `doc` dependent: it is the chain itself (the review
 *    depends on the code, the merge on the review, the doc on the merge) — waiting for it here
 *    would be a deadlock. Not one outside a user pipeline's chain (`ownChainOf`) while a
 *    terminal approval is not given: it waits like any dependent. Not the `merge` that ends a job on its branch
 *    (`landing = 'pr'` opens the pull request, `'local'` merges the branch into
 *    its target): it depends on the job's code tasks and lands what their
 *    chains merged, so it waits for those merges like any dependent;
 *  - dependency without a branch or worktree (agent outside git): the verification-loop
 *    creates neither review nor merge (no diff);
 *  - `code` task of the chain marked merged (`merged_commit_sha`): integrated
 *    outside the chain.
 */
function codeChainGate(
  task: GatedTask,
  dep: DepTask,
  listChain: ChainLookup,
  definitionOf: DefinitionLookup = BUILTIN_OF_ROW,
  terminalApproval: DepApproval['terminal'] = 'none',
  own = false,
  outcomeOf: OutcomeLookup = OUTCOME_OF_COMMENT,
): DepGate | null {
  if (dep.type !== 'code') return null;
  // A step of a user pipeline's chain, on a code task of that chain (code A →
  // code B on the same branch, a second review and the code it reads), is the
  // chain itself, as a review after its code task is: waiting for the chain's
  // terminal step here would be a deadlock, the step being on the way to it.
  if (own) return null;
  // A terminal step that carries `approved_by_human` holds the chain's
  // dependents until a person approves it, but not the chain's own steps
  // (`own`, above): they must run to reach that approval, or to answer a
  // rejection. For any other dependent the hold comes before the exceptions
  // and the shortcuts below, which say a task belongs to the chain or that
  // the work landed, never that a person approved it.
  const approvalHolds = terminalApproval === 'asked' || terminalApproval === 'not_asked';
  const held: DepGate = { ok: false, blockedReason: null, waitingFor: `the chain of ${dep.type} ${dep.id} waits for a person's approval` };
  // Asked and not given: always a wait, the decision frees it.
  if (approvalHolds && terminalApproval === 'asked') return held;
  if (!approvalHolds) {
    if (task.type === 'review' || task.type === 'doc') return null;
    if (task.type === 'merge' && !task.landing) return null;
  }
  // The dependency's OWN pipeline, not its chain root's frozen copy, for a
  // built-in: an iteration carries the root's value, and this gate has always
  // read it from the row it is handed. A dependency naming a user pipeline is
  // judged on its chain's frozen copy, never on the live row, which can be
  // edited or deleted while the chain runs (the caller's `definitionOf`).
  const definition = definitionOf(dep);
  // Reached, the terminal step frees the dependents only once approved.
  const released = (): DepGate | null => approvalHolds ? held : null;
  // The dependency is DONE: a pipeline whose terminal step is the code step
  // itself (code-self, code-group), its entry step, has reached it.
  const entry = entryStepOf(definition);
  if (reachedTerminal(definition, (step) => (definition.builtin ? step.kind === 'code' : step.id === entry?.id))) return released();
  // A person not asked yet: the chain below says whether it reached its
  // terminal step. No branch, or a sha marked merged, would release first.
  if (!approvalHolds && !dep.branch_name && !dep.worktree_path) return null;
  // Marked merged (TIM-0109): the branch landed outside the chain — a PR
  // merged on GitHub, a merge by hand — and no merge task will ever say so.
  if (!approvalHolds && dep.merged_commit_sha) return null;

  const chainTasks = listChain(dep.verification_root_id ?? dep.id);
  if (!approvalHolds && chainTasks.some((t) => t.type === 'code' && t.status === 'DONE' && t.merged_commit_sha)) return null;
  const reviews = chainTasks.filter((t) => t.type === 'review');
  const codes = chainTasks.filter((t) => t.type === 'code');
  const lastIter = Math.max(0, ...[...reviews, ...codes].map((t) => t.iteration ?? 1));

  // A newer code iteration or any review of the last iteration still open or
  // refusing means the chain has not converged.
  const pendingCode = codes.some((t) => (t.iteration ?? 1) === lastIter && t.status !== 'DONE');
  // A chain whose pipeline has no review step (a user pipeline merging right
  // after its code step) converges on its last code iteration alone, and its
  // merge hangs off that code task. With a review step, as always.
  const reviewed = hasPartStepOfKind(definition, 'review');
  const latest = reviewed
    ? reviews.filter((t) => (t.iteration ?? 1) === lastIter)
    : codes.filter((t) => (t.iteration ?? 1) === lastIter);
  const approved =
    !pendingCode &&
    latest.length > 0 &&
    latest.every((t) => t.status === 'DONE' && (!reviewed || parseReviewVerdict(t.done_comment).verdict === 'pass'));
  const merge = approved ? latestMerge(chainTasks, latest) : undefined;
  // Released once the chain reached its terminal step, not merely ended: a
  // code task with no changes ends its chain without a merge, and its
  // dependents keep waiting (as they always have).
  // A built-in has one step per kind: its terminal step is read by kind, as
  // it always was. A user pipeline's by step: two steps may share a kind.
  const done = (step: PipelineStep): boolean => definition.builtin
    ? step.kind === 'code' || (step.kind === 'review' && approved) || (step.kind === 'merge' && merge?.status === 'DONE')
    : stepReached(step, dep, chainTasks, definition, outcomeOf);
  if (reachedTerminal(definition, done)) return released();

  const wait = chainWait(dep, chainTasks, reviewed, definition);
  return {
    ok: false,
    blockedReason: null,
    waitingFor: wait.reason,
    ...(wait.awaitingRepairSince !== undefined ? { awaitingRepairSince: wait.awaitingRepairSince } : {}),
    ...(wait.awaitingRepairOf ? { awaitingRepairOf: wait.awaitingRepairOf } : {}),
  };
}

/**
 * The user pipeline chain `dep` stands in when its frozen definition holds a
 * person's step, else null. Read from the chain lookup for any task of the
 * chain; a `code` dependency the lookup does not place is judged on its own
 * gate definition, its chain rooted where its verification metadata says.
 */
function personChainOf(
  dep: DepTask, userChainOf: UserChainLookup, definitionOf: DefinitionLookup,
): { definition: PipelineDefinition; rootId: string } | null {
  const chain = userChainOf(dep)
    ?? (dep.type === 'code' ? { definition: definitionOf(dep), rootId: dep.verification_root_id ?? dep.id } : null);
  if (!chain || chain.definition.builtin) return null;
  return chain.definition.steps.some((s) => isHumanStepKind(s.kind)) ? chain : null;
}

/**
 * The whole-chain wait of a chain that holds a person's step: any dependent
 * from outside the chain, of any task of it and whatever its type, waits
 * until the chain reached its terminal step, as a built-in's dependents wait
 * for its merge. None of the shortcuts of `codeChainGate` applies (a review,
 * doc or merge dependent, no branch, a sha marked merged): each says a task
 * belongs to the chain or that the work landed, never that the person
 * answered. A chain that stops short of its terminal step (a step past its
 * budget, a deadline with nowhere to go, a task blocked) keeps holding them:
 * a person unblocks it, as for a built-in. Null once the terminal is reached.
 */
function personChainHold(
  chain: { definition: PipelineDefinition; rootId: string },
  getTask: (id: string) => DepTask | undefined,
  listChain: ChainLookup,
  outcomeOf: OutcomeLookup,
): DepGate | null {
  const { definition, rootId } = chain;
  const root = getTask(rootId);
  if (!root) return { ok: false, blockedReason: null, waitingFor: `the chain of code ${rootId} has a person's step and its root is gone` };
  const chainTasks = listChain(rootId);
  if (reachedTerminal(definition, (step) => stepReached(step, root, chainTasks, definition, outcomeOf))) return null;
  const wait = chainWait(root, chainTasks, hasPartStepOfKind(definition, 'review'), definition);
  return {
    ok: false,
    blockedReason: null,
    waitingFor: wait.reason,
    ...(wait.awaitingRepairSince !== undefined ? { awaitingRepairSince: wait.awaitingRepairSince } : {}),
    ...(wait.awaitingRepairOf ? { awaitingRepairOf: wait.awaitingRepairOf } : {}),
  };
}

/**
 * Landing guard: a dependency integrated into an integration branch
 * (`feat/<topic>`) is in that branch only. A dependent of the same job (same
 * base, or no base yet: it inherits the dependency's) starts from the branch
 * and has what it needs. A dependent of ANY other base would start without the
 * work, so it waits until the branch lands (`docs/KANBAN-PR-PIPELINE.md`
 * §2.7). Always a wait: a pull request merged later frees it, and one closed
 * without a merge says so in the reason.
 */
function landingGate(task: GatedTask, dep: DepTask, landingOf: LandingLookup): DepGate | null {
  if (!task.base_branch || !dep.base_branch || task.base_branch === dep.base_branch) return null;
  const landing = landingOf(dep);
  if (landing === 'local' || landing === 'landed') return null;
  return {
    ok: false,
    blockedReason: null,
    waitingFor: landing === 'closed'
      ? `${dep.type} ${dep.id} is in ${dep.base_branch}, whose pull request was closed without a merge`
      : `${dep.type} ${dep.id} is integrated into ${dep.base_branch}, which has not landed in ${task.base_branch} yet`,
  };
}

/**
 * A DONE `code` task whose chain has not landed: a `code` task depending on it
 * still waits. The board offers "Merged outside Timon?" on it (TIM-0109), for
 * the PR merged on GitHub that no merge task will ever report.
 */
export function codeAwaitsMerge(dep: DepTask, listChain: ChainLookup, definitionOf: DefinitionLookup = BUILTIN_OF_ROW): boolean {
  if (dep.status !== 'DONE') return false;
  return codeChainGate({ type: 'code', deps: '[]' }, dep, listChain, definitionOf) !== null;
}

/**
 * How long a dependent may wait for a repair iteration that nobody creates.
 *
 * The verification loop creates iteration N+1 within milliseconds of the
 * review's closure, and `reconcileMissingChangesRequested` replays a lost one
 * every 120 s. Ten minutes therefore means the chain is stuck, not slow
 * (TODO #322: a series frozen on "waiting for the repair iteration", logged
 * once, with no BLOCKED and no one woken).
 */
export const REPAIR_WAIT_BLOCK_MS = 10 * 60 * 1000;

/** Blocked reason for a dependent stuck behind a refused review with no repair
 *  iteration, or null while the wait is still plausible. Pure: the dispatcher
 *  passes `now`. `code` is null only for a gate built without the refused
 *  review's ids, whose English the translation could not mirror. */
export function repairWaitStall(gate: DepGate, now: number): { reason: string; code: DaemonMessage | null } | null {
  if (gate.ok || gate.awaitingRepairSince === undefined) return null;
  const waitedMs = now - gate.awaitingRepairSince;
  if (waitedMs < REPAIR_WAIT_BLOCK_MS) return null;
  const waited = Math.round(waitedMs / 60_000);
  const limit = Math.round(REPAIR_WAIT_BLOCK_MS / 60_000);
  const of = gate.awaitingRepairOf;
  return {
    reason:
      `${gate.waitingFor ?? 'Waiting for a repair iteration'} — no iteration has appeared in ` +
      `${waited} min (limit ${limit} min). ` +
      `The verification loop did not create one (iteration cap reached, chain root gone, or a lost event). ` +
      `Create the repair iteration by hand, or re-run the review, then unblock this task.`,
    code: of
      ? daemonMessage('repair_wait_stalled', { reviewId: of.reviewId, codeId: of.codeId, waited, limit })
      : null,
  };
}

/**
 * Evaluates a task's deps. General rule unchanged: every dep must
 * be DONE. Extra rule for `merge` tasks ONLY: a DONE `review`
 * dep is satisfied only if its verdict is `pass`.
 *
 * `changes_requested` AND `unknown` (empty or unparsable done_comment) both
 * block: we prefer a readable stall to an unvalidated merge — the absence of a
 * verdict is precisely what let batch L5 through.
 *
 * The other task types (`code`, `chore`, `doc`…) keep the historical
 * behaviour, even when their dep is a review: only the merge is concerned.
 *
 * Second rule, on the dependency itself: a `code` dep of the `full` pipeline
 * is satisfied only once the merge of its chain is DONE (`codeChainGate`).
 * Third: a dep integrated into an integration branch frees a dependent of
 * another base only once that branch landed (`landingGate`).
 *
 * A step of a user pipeline's chain never waits for its own chain
 * (`ownChainOf`): the rules that hold a dependent until a chain ends are for
 * what depends on it from outside.
 */
export function evaluateDeps(
  task: GatedTask,
  getTask: (id: string) => DepTask | undefined,
  listChain: ChainLookup = NO_CHAIN,
  listFullChain: ChainLookup = listChain,
  landingOf: LandingLookup = ALWAYS_LOCAL,
  definitionOf: DefinitionLookup = BUILTIN_OF_ROW,
  approvalOf: ApprovalLookup = NO_APPROVAL,
  userChainOf: UserChainLookup = NO_USER_CHAIN,
  outcomeOf: OutcomeLookup = OUTCOME_OF_COMMENT,
): DepGate {
  let deps: string[];
  try {
    deps = JSON.parse(task.deps) as string[];
  } catch {
    return SATISFIED;
  }
  if (!Array.isArray(deps) || deps.length === 0) return SATISFIED;

  // Only a task carrying a step id can be one: nothing else is looked up.
  const ownChain = ownChainOf(task, getTask, approvalOf, userChainOf, outcomeOf);
  for (const depId of deps) {
    const dep = getTask(depId);
    if (!dep || dep.status !== 'DONE') return { ok: false, blockedReason: null };
    // The step the evaluator chose after `dep` in a user pipeline's chain.
    const internal = ownChain?.parentId === dep.id;
    // A dependency of the task's own chain: that step, or one before it (the
    // code task a second review reads).
    const own = internal || (ownChain !== null && userChainOf(dep)?.rootId === ownChain.rootId);
    // A step a person approves holds its direct dependents, whatever their
    // type and before any other rule, until that person approves it. What its
    // rejection frees is the follow-up the decision itself created (its `fail`
    // transition), and the steps the chain took since: that path answers the
    // comment.
    const approval = approvalOf(dep);
    const followUp = approval.own === 'changes_requested'
      && ((!!task.parent_task_id && task.parent_task_id === dep.id) || own);
    if (!followUp && approval.own && approval.own !== 'approved') {
      return {
        ok: false,
        blockedReason: null,
        waitingFor: approval.own === 'changes_requested'
          ? `${dep.type} ${dep.id} was sent back by a person: its chain's next round replaces it`
          : `${dep.type} ${dep.id} waits for a person's approval`,
      };
    }
    // A chain with a person's step holds every dependent from outside it
    // until its terminal step, before any other rule and its shortcuts.
    const personChain = own ? null : personChainOf(dep, userChainOf, definitionOf);
    const personHold = personChain ? personChainHold(personChain, getTask, listFullChain, outcomeOf) : null;
    if (personHold) return personHold;
    const chainGate = codeChainGate(task, dep, listFullChain, definitionOf, followUp ? 'none' : approval.terminal, own, outcomeOf);
    if (chainGate) return chainGate;
    const landed = landingGate(task, dep, landingOf);
    if (landed) return landed;
    if (task.type !== 'merge' || dep.type !== 'review') continue;

    // A merge the pipeline puts on a review's `fail` transition was chosen
    // for that very verdict: its definition, not this guard, says a refused
    // review merges.
    const refused = internal ? null : verdictGate(dep);
    if (refused) return refused;

    // Chain guard: the dep's verdict is not enough if ANOTHER review
    // lives on the same state of the code (nimbus incident of 2026-08-15: two
    // iter:4 reviews in parallel on commit 224c7ec, diverging verdicts, merge left
    // on the `pass` while the other's finding was real). In a user pipeline's
    // chain, the reviews this merge was chained after (review A refused, then
    // review B passed, then this merge) are earlier steps of its own path, not
    // concurrent ones: the evaluator already read their outcomes.
    const lineage = internal ? lineageOf(task, getTask) : null;
    for (const sibling of concurrentReviews(dep, listChain)) {
      if (lineage?.has(sibling.id)) continue;
      // Concurrent review still alive: a mere wait, NEVER BLOCKED —
      // a future tick will see it finished, whereas a blocked task stays stuck
      // until a human sees it.
      if (sibling.status !== 'DONE') return { ok: false, blockedReason: null };
      const divergent = verdictGate(sibling);
      if (divergent) return divergent;
    }
  }
  return SATISFIED;
}
