/**
 * The strict output contract of a user pipeline step: what its agent must
 * hand over when it closes the step's task, checked field by field.
 *
 * A built-in step never goes through here: its contract is read from today's
 * fields (`pipeline-contracts.ts`) and never refuses a closing. A user
 * pipeline declares its own fields (`output` on a step), so a closing that
 * does not meet them is refused with the faulty field named, and the agent
 * closes again.
 *
 * What an agent sends: an `output` object (MCP `kanban_mark_as_done`,
 * `timon task done --output-file`), plus the closing fields every task has,
 * which fill the contract where it names them, so that a pipeline duplicated
 * from a built-in closes exactly as before:
 *  - `verdict` fills the field the step's `review_verdict` proof reads;
 *  - `merged_sha` fills the field the step's `merged_sha` proof reads;
 *  - the comment fills a `summary` field of type text or markdown the output
 *    leaves out (an explicit summary wins, whatever the comment says).
 * A verdict or sha given both ways must agree.
 *
 * Closings with no agent behind them carry no typed object and are not
 * checked here (see `step-output-close.ts` for the rule each one follows).
 *
 * Pure: no SQLite, no I/O.
 */
import { verdictPasses, type OutputField, type PipelineStep } from './pipeline-definition.js';

export type StepOutputIssue = { path: (string | number)[]; message: string };

/** What a closing hands in. `output` is whatever the caller sent. */
export type StepCloseInput = {
  output?: unknown;
  comment?: string | null;
  verdict?: string | null;
  mergedSha?: string | null;
};

export type StepOutputReading =
  | {
      ok: true;
      /** The output as stored: the declared fields that were given, nothing else. */
      output: Record<string, unknown>;
      /** The verdict the step's `review_verdict` proof reads, null without one. */
      verdict: 'pass' | 'changes_requested' | null;
      /** The sha the step's `merged_sha` proof reads, null without one. */
      mergedSha: string | null;
    }
  | { ok: false; issues: StepOutputIssue[] };

/** Bounds: a contract is data handed to the next step, not a file store. */
export const MAX_OUTPUT_BYTES = 64 * 1024;
const MAX_TEXT = 20_000;
const MAX_ITEMS = 200;
const SHA = /^[0-9a-f]{7,40}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUrl(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function isEmpty(value: unknown): boolean {
  return value === undefined || value === null
    || (typeof value === 'string' && value.trim() === '')
    || (Array.isArray(value) && value.length === 0);
}

/**
 * Why `value` is not a `field`, or null when it is. The messages say what was
 * expected, never what was sent: a credential pasted into the wrong field
 * must not travel back in an error.
 */
export function typeDefect(field: OutputField, value: unknown): string | null {
  switch (field.type) {
    case 'text':
    case 'markdown':
      return typeof value === 'string' && value.length <= MAX_TEXT ? null : `expected ${field.type} (a string of at most ${MAX_TEXT} characters)`;
    case 'enum':
      return typeof value === 'string' && field.values.includes(value) ? null : `expected one of: ${field.values.join(', ')}`;
    case 'boolean':
      return typeof value === 'boolean' ? null : 'expected true or false';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'expected a number';
    case 'git_sha':
      return typeof value === 'string' && SHA.test(value) ? null : 'expected a commit sha (7 to 40 hex characters, the full 40 preferred)';
    case 'url':
      return isUrl(value) ? null : 'expected an http(s) URL';
    case 'list':
    case 'file_list':
      return Array.isArray(value) && value.length <= MAX_ITEMS
        && value.every((v) => typeof v === 'string' && v.trim() !== '' && v.length <= MAX_TEXT)
        ? null
        : `expected a list of at most ${MAX_ITEMS} non-empty strings`;
    case 'link_list':
      return Array.isArray(value) && value.length <= MAX_ITEMS && value.every(isUrl)
        ? null
        : `expected a list of at most ${MAX_ITEMS} http(s) URLs`;
  }
}

/** Puts `value` into `fields[key]` unless the output already gave it; a
 *  different value given both ways is an issue. */
function fill(
  fields: Record<string, unknown>,
  key: string | undefined,
  value: string | null | undefined,
  from: string,
  issues: StepOutputIssue[],
): void {
  if (!key || value === undefined || value === null || value === '') return;
  if (fields[key] === undefined) {
    fields[key] = value;
  } else if (fields[key] !== value) {
    issues.push({ path: ['output', key], message: `differs from the ${from} given with the closing: give it once` });
  }
}

/**
 * Checks what an agent hands over against `step`'s output contract. Returns
 * the output to store and what its proofs read, or every issue, each naming
 * the faulty field by its path (`output.<field>`).
 */
export function readUserStepOutput(step: Pick<PipelineStep, 'output' | 'proof'>, input: StepCloseInput): StepOutputReading {
  const issues: StepOutputIssue[] = [];
  let given: Record<string, unknown> = {};
  if (input.output !== undefined && input.output !== null) {
    if (!isRecord(input.output)) return { ok: false, issues: [{ path: ['output'], message: 'expected an object of named fields' }] };
    if (JSON.stringify(input.output).length > MAX_OUTPUT_BYTES) {
      return { ok: false, issues: [{ path: ['output'], message: `larger than ${MAX_OUTPUT_BYTES} bytes` }] };
    }
    given = { ...input.output };
  }
  const declared = Object.keys(step.output);
  // A key the contract does not declare came from the caller: counted, never
  // repeated, as the pipeline routes do with an unknown field.
  const unknown = Object.keys(given).filter((k) => !Object.hasOwn(step.output, k));
  if (unknown.length > 0) {
    issues.push({
      path: ['output'],
      message: `${unknown.length === 1 ? 'one field' : `${unknown.length} fields`} not in the step's contract `
        + `(it hands over: ${declared.length ? declared.join(', ') : 'nothing'})`,
    });
    for (const key of unknown) delete given[key];
  }

  const verdictProof = step.proof.find((p) => p.id === 'review_verdict');
  const shaProof = step.proof.find((p) => p.id === 'merged_sha');
  fill(given, verdictProof?.field, input.verdict, 'verdict', issues);
  fill(given, shaProof?.field, input.mergedSha, 'merged sha', issues);
  // The comment is the closing's required prose, not a second copy of the
  // summary: it stands in only for a summary the output leaves out, and an
  // explicit summary that differs from it is the agent's handover, kept.
  const summary = step.output.summary;
  const comment = input.comment?.trim();
  if (summary && (summary.type === 'text' || summary.type === 'markdown') && comment && isEmpty(given.summary)) {
    given.summary = comment;
  }

  for (const [key, field] of Object.entries(step.output)) {
    const value = given[key];
    if (isEmpty(value)) {
      if (field.required) issues.push({ path: ['output', key], message: `required by the step's contract (${field.type})` });
      delete given[key];
      continue;
    }
    const defect = typeDefect(field, value);
    if (defect) issues.push({ path: ['output', key], message: defect });
  }
  if (issues.length > 0) return { ok: false, issues };

  let verdict: 'pass' | 'changes_requested' | null = null;
  if (verdictProof && verdictProof.id === 'review_verdict') {
    verdict = verdictPasses(verdictProof, given[verdictProof.field]) ? 'pass' : 'changes_requested';
  }
  const sha = shaProof ? given[shaProof.field] : undefined;
  return { ok: true, output: given, verdict, mergedSha: typeof sha === 'string' ? sha : null };
}

/** One line per issue, `output.<field>: <message>`, for an error text. */
export function describeStepOutputIssues(issues: readonly StepOutputIssue[]): string {
  return issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
}
