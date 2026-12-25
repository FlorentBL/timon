/**
 * Where a chain stands on a person's approval (`approved_by_human`): read
 * only. What asks for the approval and what a decision sets off live in
 * `chain-approval-flow.ts`; this half is what the rest of the chain reads (the
 * chain run, the doc, the dependency gate, the pilot's return), so it imports
 * nothing that would bring the wake loop back into them.
 *
 * An approval is not a task status: the step's task stays DONE, and what
 * waits is its chain. A step waits only once its contract was accepted at its
 * closing and its field proofs passed (`stepOutcome`): a review whose verdict
 * sends the work back takes its `fail` transition without asking anyone.
 */
import { CHAIN_DONE, CHAIN_FAILED, dbApi, type ChainApprovalRow, type TaskRow } from './db.js';
import { requiresApproval, type PipelineDefinition, type PipelineStep } from './pipeline-definition.js';
import { stepOutcome, terminalStepOf, type ApprovalState } from './pipeline-evaluator.js';
import { userPipelineStepOf } from './user-pipeline-step.js';
import type { DepApproval } from './merge-gate.js';

/** Longest comment a person leaves with a decision. */
export const APPROVAL_COMMENT_MAX = 4000;

/** A closed step whose chain needs a person's approval to go on. */
export type ApprovalGate = {
  definition: PipelineDefinition;
  step: PipelineStep;
  rootId: string;
  /** The approval its closing asked for, absent until the chain asks. */
  approval: ChainApprovalRow | undefined;
};

/**
 * The approval gate a closed task stands at, or null when it stands at none:
 * not DONE, not a step of a user pipeline (a built-in never waits), a step
 * that carries no `approved_by_human`, or one whose field proofs failed.
 */
export function approvalGateOf(task: TaskRow): ApprovalGate | null {
  if (task.status !== 'DONE') return null;
  const user = userPipelineStepOf(task);
  if (!user || !requiresApproval(user.step)) return null;
  if (stepOutcome(user.step.kind, task, user.step) !== 'pass') return null;
  const rootId = dbApi.chainDefinitionOf(task).rootId;
  if (!rootId) return null;
  return { definition: user.definition, step: user.step, rootId, approval: dbApi.chainApprovalOfTask(task.id) };
}

/** The decision a task's closing is waiting on or got, for the evaluator. */
export function approvalStateOf(task: Pick<TaskRow, 'id'>): ApprovalState | null {
  return dbApi.chainApprovalOfTask(task.id)?.status ?? null;
}

/** Does the chain of this closed task wait for a person before it goes on? */
export function awaitsApproval(task: TaskRow): boolean {
  const gate = approvalGateOf(task);
  return !!gate && gate.approval?.status !== 'approved';
}

/**
 * Is a person's approval of this closed task still unsettled for its batch?
 * True while its chain has not asked yet, while the request is pending, and
 * once decided until the chain that carries the decision out has run (it may
 * still create the next step). `chainRan`: the caller is that very chain,
 * which has just carried it out. A decision whose chain ran is settled: what
 * it created is a task of the batch in its own right, or the pilot was told.
 */
export function approvalUnsettled(task: TaskRow, chainRan = false): boolean {
  const gate = approvalGateOf(task);
  if (!gate) return false;
  const approval = gate.approval;
  if (!approval || approval.status === 'pending') return true;
  return !chainRan && task.chain_ran !== CHAIN_DONE && task.chain_ran !== CHAIN_FAILED;
}

/**
 * Where a dependency stands on the approvals that hold its dependents
 * (`merge-gate.ts`, `DepApproval`):
 *  - `own`: the approval of the dependency's own step, `unasked` while its
 *    chain has not asked yet, null when the step carries none or failed its
 *    field proofs (it took its `fail` transition without asking anyone);
 *  - `terminal`: for a `code` dependency, the approval of its chain's
 *    terminal step. A terminal step that carries `approved_by_human` releases
 *    the chain's dependents only once a person approved it: the latest
 *    approval asked on that step, every iteration together, must say so.
 */
export function depApprovalOf(dep: Pick<TaskRow, 'id'>): DepApproval {
  const row = dbApi.getTask(dep.id);
  if (!row) return { own: null, terminal: 'none' };
  const gate = approvalGateOf(row);
  const own = gate ? gate.approval?.status ?? 'unasked' : null;
  return { own, terminal: row.type === 'code' ? terminalApprovalOf(row) : 'none' };
}

/** `asked`: requested and not given (pending, sent back, or a terminal task
 *  closed whose chain has not asked yet); `approved`; `not_asked`: the chain
 *  has not reached its terminal step; `none`: no terminal approval in its
 *  pipeline (a built-in, or no frozen copy of a user pipeline). */
function terminalApprovalOf(row: TaskRow): DepApproval['terminal'] {
  const chain = dbApi.chainDefinitionOf(row);
  if (chain.source !== 'frozen' || chain.definition.builtin || !chain.rootId) return 'none';
  const terminal = terminalStepOf(chain.definition);
  if (!terminal || !requiresApproval(terminal)) return 'none';
  const latest = dbApi.latestChainApproval(chain.rootId, terminal.id);
  if (latest && latest.status !== 'approved') return 'asked';
  // A terminal task closed whose chain has not run yet has no row so far,
  // but its person will be asked: no shortcut may release it in between.
  const rootId = chain.rootId;
  const unasked = dbApi.listVerificationChain(rootId).some((t) =>
    t.status === 'DONE' && dbApi.chainStepOf(t, chain.definition, rootId)?.id === terminal.id
    && !dbApi.chainApprovalOfTask(t.id) && approvalGateOf(t) !== null);
  if (unasked) return 'asked';
  return latest ? 'approved' : 'not_asked';
}
