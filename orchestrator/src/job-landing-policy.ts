/**
 * One job's GitHub steps, decided once for the whole job.
 *
 * A job has one integration branch, one pull request and one last task, so it
 * follows one set of GitHub steps (`open_pr`, `wait_checks`,
 * `wait_remote_review`, `wait_remote_merge`), whatever pipeline each of its
 * groups runs. The planner resolves that set when a person answers the plan
 * (`combineGithubSteps`): every pipeline of the job that declares GitHub steps
 * must declare the same ones, or the plan is refused with what differs. The
 * set is then frozen per job, keyed by its branch (`job_pull_request_plans`),
 * so neither the order the groups' code roots start in nor a later plan of
 * the same series on another branch ever changes it.
 *
 * Kept free of the landing modules (no import of `pr-open.ts`,
 * `landing-repair.ts` or the wake loop), so each of them can read it.
 */
import { dbApi, type IntegrationRow, type JobPullRequestPlanRow, type TaskRow } from './db.js';
import { integrationOfTask } from './chain-landing.js';
import { usesIntegrationBranch } from './git-integration.js';
import {
  GITHUB_STEP_KINDS, githubSteps, pipelineStepSchema, requiresApproval,
  type GithubStepKind, type PipelineDefinition, type PipelineStep,
} from './pipeline-definition.js';

export type JobGithubSteps = Partial<Record<GithubStepKind, PipelineStep>>;

/**
 * What the daemon acts on in a set of GitHub steps, in words: the steps in
 * order, each `wait_*` failure mode, the approval before the push. Two sets
 * with the same text behave the same (their step ids may differ).
 */
export function githubPolicyText(steps: JobGithubSteps): string {
  const parts = GITHUB_STEP_KINDS.filter((kind) => steps[kind]).map((kind) => {
    const step = steps[kind]!;
    if (kind === 'open_pr') return requiresApproval(step) ? 'open_pr (approved by a person)' : 'open_pr';
    if (kind === 'wait_checks' || kind === 'wait_remote_review') return `${kind} (on failure: ${step.onFail ?? 'ask'})`;
    return kind;
  });
  return parts.length ? parts.join(', ') : 'no GitHub step';
}

export type GithubPolicy =
  | { ok: true; steps: JobGithubSteps | null }
  | { ok: false; conflict: string };

/**
 * The job's GitHub steps from the pipelines its parts run: those of the
 * pipelines that open a pull request, provided they all agree. A pipeline
 * without GitHub steps has no say (its part simply lands with the job). The
 * answer does not depend on the order of `defs`.
 */
export function combineGithubSteps(defs: readonly Pick<PipelineDefinition, 'id' | 'steps'>[]): GithubPolicy {
  let chosen: { id: string; steps: JobGithubSteps; text: string } | null = null;
  for (const def of defs) {
    const steps = githubSteps(def);
    // The schema refuses a `wait_*` without `open_pr`: no `open_pr`, no step.
    if (!steps.open_pr) continue;
    const text = githubPolicyText(steps);
    if (!chosen) chosen = { id: def.id, steps, text };
    else if (chosen.text !== text) {
      const [a, b] = [chosen, { id: def.id, text }].sort((x, y) => x.id.localeCompare(y.id));
      return {
        ok: false,
        conflict: `pipeline ${a!.id} ends the job with ${a!.text}, but pipeline ${b!.id} ends it with ${b!.text}`,
      };
    }
  }
  return { ok: true, steps: chosen?.steps ?? null };
}

/** The steps a record froze, as JSON; refused (null) if they no longer parse. */
export function parseFrozenSteps(json: string): JobGithubSteps | null {
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { return null; }
  if (!Array.isArray(raw)) return null;
  const out: JobGithubSteps = {};
  for (const item of raw) {
    const parsed = pipelineStepSchema.safeParse(item);
    if (!parsed.success) return null;
    const step = parsed.data;
    if ((GITHUB_STEP_KINDS as readonly string[]).includes(step.kind)) out[step.kind as GithubStepKind] ??= step;
  }
  return out.open_pr ? out : null;
}

/** The steps to freeze, in their order, as stored. */
export function freezeSteps(steps: JobGithubSteps): string {
  return JSON.stringify(GITHUB_STEP_KINDS.flatMap((kind) => (steps[kind] ? [steps[kind]] : [])));
}

/** What the planner decided for the job on this integration branch, if anything. */
export function plannedJobOf(row: { project: string | null; repo: string | null; branch: string }): JobPullRequestPlanRow | undefined {
  return dbApi.getJobPullRequestPlan(row.project, row.repo, row.branch);
}

/** The planner landed this job through a pull request in a project that merges locally. */
export function plannedForcedPullRequest(row: { project: string | null; repo: string | null; branch: string }): boolean {
  return plannedJobOf(row)?.forced === 1;
}

/** The code tasks merged into `row`'s branch, oldest first. */
function jobCodeRoots(row: IntegrationRow): TaskRow[] {
  return dbApi.listTasksByBaseBranch(row.branch).filter((t) =>
    t.type === 'code'
    && !t.verification_root_id
    && usesIntegrationBranch(t.integration_mode)
    && integrationOfTask(t)?.id === row.id);
}

/**
 * The GitHub steps the job follows, or null when it follows none: the set
 * the planner froze for its branch. A job planned before that record existed
 * (or created by hand) reads its code roots' frozen pipelines, which must
 * agree; if they do not, it follows none, and lands as every pull request
 * does (its dependents wait for the merge, nothing is repaired on its own,
 * nothing waits for an approval it never recorded).
 */
export function jobGithubSteps(row: IntegrationRow): JobGithubSteps | null {
  const planned = plannedJobOf(row);
  if (planned) return parseFrozenSteps(planned.github_steps);
  const combined = combineGithubSteps(jobCodeRoots(row).map((task) => dbApi.gateDefinitionOf(task)));
  return combined.ok ? combined.steps : null;
}
