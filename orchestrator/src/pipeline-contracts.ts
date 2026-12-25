/**
 * Output contracts of the built-in step kinds, read from today's task fields.
 *
 * A built-in step hands over what its agent already writes: the close
 * comment (`done_comment`) and, for a merge, the merged commit
 * (`merged_commit_sha`). Some closings carry no typed object at all (the
 * automatic close, "mark merged", an edit from the board, a backend without
 * Timon tools), so this slice reads those fields with one parser per step
 * kind and never refuses a closing: strict validation is for user pipelines.
 *
 * Pure: no SQLite, no I/O; only the review comment parsers, themselves pure.
 */
import { parsePlainSuggestedFixes, parseReviewJsonDetails, parseReviewVerdict } from './review-verdict.js';
import { isChainStepKind, type ChainStepKind, type PipelineStep } from './pipeline-definition.js';

/** The task fields a built-in contract is read from. */
export type ContractSource = {
  done_comment: string | null;
  merged_commit_sha: string | null;
};

export type CodeOutput = { summary: string | null; merged_sha: string | null };
export type ReviewOutput = {
  verdict: 'pass' | 'changes_requested';
  findings: string[] | null;
  suggested_fixes: string | null;
};
export type MergeOutput = { merged_sha: string };
export type DocOutput = { summary: string | null };

/** `ok: false` names why the output is unusable; the caller keeps today's
 *  behaviour for it (an unreadable verdict blocks the review, a merge
 *  without a sha is refused or blocked by its own guard). */
export type ContractReading<T> = { ok: true; output: T } | { ok: false; reason: 'unreadable_verdict' | 'missing_merged_sha' };

function text(value: string | null): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** The details of a review, read as the coder's feedback is read today:
 *  the JSON block (repaired when truncated), then the plain-text
 *  `suggested_fixes:` paragraph, then, for changes requested with nothing
 *  structured, the whole comment, so a negative verdict always hands over
 *  something to act on. They inform, they never decide. */
function reviewDetails(comment: string, verdict: ReviewOutput['verdict']): Pick<ReviewOutput, 'findings' | 'suggested_fixes'> {
  const json = parseReviewJsonDetails(comment);
  const findings = json.findings && json.findings.length > 0 ? json.findings : null;
  const fallback = verdict === 'changes_requested' && findings === null ? text(comment) : null;
  return { findings, suggested_fixes: json.suggested_fixes ?? parsePlainSuggestedFixes(comment) ?? fallback };
}

export function readCodeOutput(task: ContractSource): ContractReading<CodeOutput> {
  return { ok: true, output: { summary: text(task.done_comment), merged_sha: text(task.merged_commit_sha) } };
}

export function readReviewOutput(task: ContractSource): ContractReading<ReviewOutput> {
  const { verdict } = parseReviewVerdict(task.done_comment);
  if (verdict === 'unknown') return { ok: false, reason: 'unreadable_verdict' };
  return { ok: true, output: { verdict, ...reviewDetails(task.done_comment ?? '', verdict) } };
}

export function readMergeOutput(task: ContractSource): ContractReading<MergeOutput> {
  const sha = text(task.merged_commit_sha);
  return sha ? { ok: true, output: { merged_sha: sha } } : { ok: false, reason: 'missing_merged_sha' };
}

export function readDocOutput(task: ContractSource): ContractReading<DocOutput> {
  return { ok: true, output: { summary: text(task.done_comment) } };
}

type OutputOf = { code: CodeOutput; review: ReviewOutput; merge: MergeOutput; doc: DocOutput; chore: DocOutput };

const READERS: { [K in ChainStepKind]: (task: ContractSource) => ContractReading<OutputOf[K]> } = {
  code: readCodeOutput,
  review: readReviewOutput,
  merge: readMergeOutput,
  doc: readDocOutput,
  // Only a step run by an agent type is a chore of its chain, and it closes
  // on its own contract: its comment is all a built-in reading has.
  chore: readDocOutput,
};

/** The output of a built-in step of kind `kind`, read from its task. */
export function readStepOutput<K extends ChainStepKind>(kind: K, task: ContractSource): ContractReading<OutputOf[K]> {
  return READERS[kind](task);
}

/**
 * What a built-in step hands over: its kind's reading, kept to the fields its
 * contract declares. A task can carry more than its step declares (the close
 * route accepts a merged sha on any code task, so a `full` or `code-group`
 * part may hold one); the next step must only see the declared fields, or the
 * contract would not be what the definition says.
 */
export function readBuiltinStepOutput(
  step: Pick<PipelineStep, 'kind' | 'output'>,
  task: ContractSource,
): ContractReading<Record<string, unknown>> {
  // A step with no task of its own (a GitHub step) hands nothing over.
  if (!isChainStepKind(step.kind)) return { ok: true, output: {} };
  const reading = readStepOutput(step.kind, task);
  if (!reading.ok) return reading;
  const declared = new Set(Object.keys(step.output));
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(reading.output)) {
    if (declared.has(key)) output[key] = value;
  }
  return { ok: true, output };
}
