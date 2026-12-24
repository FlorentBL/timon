/**
 * The output contract of a user pipeline step, at the close routes
 * (`POST /api/tasks/close`, `PUT /api/tasks/:id` with status DONE).
 *
 * An agent closing a task of a user pipeline step must hand over what the
 * step's contract declares (`pipeline-step-output.ts`): a closing that does
 * not is refused (400 `step_output_invalid`) with each faulty field named, and
 * the agent closes again. A built-in step is never checked here: it keeps
 * reading today's fields, and its closings are unchanged.
 *
 * The closings with no agent behind them carry no typed object. The rule each
 * one follows on a user pipeline step:
 *  - the automatic close (the mission ended without closing its task) never
 *    satisfies a contract with a required field: the task goes BLOCKED with
 *    the fields it lacks (`dispatcher.ts`, `autoCloseTask`); a contract with
 *    no required field closes DONE as before;
 *  - a backend without Timon tools cannot close at all: its mission ends,
 *    and the automatic close above decides;
 *  - "mark merged" (a person records the sha of a branch merged outside
 *    Timon) is a person's proof: no contract is checked, the sha is recorded
 *    as for any task;
 *  - a person closing from the board (a browser session) decides: the
 *    contract is not enforced, and the chain reads today's fields (a review
 *    without a readable verdict line blocks, as a built-in one does). A person
 *    who does send an `output` gets it checked like an agent's.
 */
import type express from 'express';
import { isPersonAuth } from '../../users/identity.js';
import type { TaskRow } from '../../db.js';
import { describeStepOutputIssues, readUserStepOutput, type StepOutputIssue } from '../../pipeline-step-output.js';
import { userPipelineStepOf } from '../../user-pipeline-step.js';
import { parseReviewVerdict } from '../../review-verdict.js';
import type { PipelineStep } from '../../pipeline-definition.js';
import { humanStepCloseRefusal } from '../../human-step.js';
import { apiError } from '../../api-error.js';

export type StepCloseCheck =
  | {
      ok: true;
      /** Set when the contract was checked: what to store and what it proves. */
      accepted: {
        stepId: string;
        output: Record<string, unknown>;
        verdict: 'pass' | 'changes_requested' | null;
        mergedSha: string | null;
      } | null;
    }
  | {
      ok: false;
      error: {
        code: 'step_output_invalid' | 'step_output_unexpected' | 'human_step_form_only';
        message: string;
        issues: StepOutputIssue[];
        step?: string;
        /** 403 for a person's step closed here, 400 otherwise. */
        status: 400 | 403;
      };
    };

/**
 * Checks a DONE closing of `task` against its user pipeline step, if it has
 * one. `mergedSha` is the sha the closing declares, or the one already
 * recorded on the task (`timon task done --merged-sha` records it first).
 */
export function checkStepClose(
  req: Pick<express.Request, 'auth'>,
  task: TaskRow,
  input: { output: unknown; comment: string | null | undefined; verdict: string | null | undefined; mergedSha: string | null | undefined },
): StepCloseCheck {
  const sent = input.output !== undefined && input.output !== null;
  // A person's step is closed by its assignee through its form, never here:
  // not by an agent or a token, and not by a person bypassing its contract.
  const personOnly = humanStepCloseRefusal(task);
  if (personOnly) {
    return {
      ok: false,
      error: { code: 'human_step_form_only', message: personOnly, issues: [], step: task.chain_step_id ?? '', status: 403 },
    };
  }
  const user = userPipelineStepOf(task);
  if (!user) {
    if (!sent) return { ok: true, accepted: null };
    return {
      ok: false,
      error: {
        code: 'step_output_unexpected',
        message: 'output is only for a task of a Kanban pipeline step with an output contract: close with comment, verdict and merged_sha',
        issues: [{ path: ['output'], message: 'this task has no step contract' }],
        status: 400,
      },
    };
  }
  if (isPersonAuth(req.auth) && !sent) return { ok: true, accepted: null };
  const reading = readUserStepOutput(user.step, {
    output: input.output,
    comment: input.comment ?? null,
    verdict: input.verdict || commentVerdict(user.step, input.output, input.comment),
    mergedSha: input.mergedSha ?? null,
  });
  if (!reading.ok) {
    return {
      ok: false,
      error: {
        code: 'step_output_invalid',
        message: `the closing does not meet the contract of step "${user.step.id}": ${describeStepOutputIssues(reading.issues)}. Fix these fields and close again.`,
        issues: reading.issues,
        step: user.step.id,
        status: 400,
      },
    };
  }
  return {
    ok: true,
    accepted: { stepId: user.step.id, output: reading.output, verdict: reading.verdict, mergedSha: reading.mergedSha },
  };
}

/**
 * The verdict line of the comment (`verdict: pass`), for a closing that has no
 * other channel for it (`timon task done --comment`, the board): read only
 * when the output does not give the verdict field itself, which then wins.
 */
function commentVerdict(step: PipelineStep, output: unknown, comment: string | null | undefined): string | null {
  const proof = step.proof.find((p) => p.id === 'review_verdict');
  if (!proof) return null;
  if (output && typeof output === 'object' && Object.hasOwn(output, proof.field)) return null;
  const { verdict } = parseReviewVerdict(comment ?? null);
  return verdict === 'unknown' ? null : verdict;
}

/**
 * The comment a checked review closing is stored with: its first line says
 * the verdict the step's proof read, in the plain form every reader of a
 * review parses (`parseReviewVerdict`), whatever enum values the pipeline
 * chose. The rest of the daemon (the dependency gate, the wake digest, the
 * catch-up rules) then reads a user review as it reads a built-in one. A
 * closing with no comment at all is stored with the verdict line alone.
 */
export function withVerdictLine(comment: string, verdict: 'pass' | 'changes_requested' | null): string {
  if (!verdict) return comment;
  const line = `verdict: ${verdict}`;
  if (!comment.trim()) return line;
  return comment.startsWith(`${line}\n`) || comment === line ? comment : `${line}\n\n${comment}`;
}

/** The 400 body of a refused closing: `issues` beside the translated body,
 *  since `params` carries scalars only. */
export function stepCloseErrorBody(error: Extract<StepCloseCheck, { ok: false }>['error']): Record<string, unknown> {
  const body = error.code === 'step_output_invalid'
    ? apiError('step_output_invalid', error.message, { detail: error.message, step: error.step ?? '' })
    : error.code === 'human_step_form_only'
      ? apiError('human_step_form_only', error.message, { step: error.step ?? '' })
      : apiError('step_output_unexpected', error.message, { detail: error.message });
  return { ...body, issues: error.issues };
}
