/**
 * The GitHub steps of a job's pipeline, run by the daemon on top of the pull
 * request landing (`docs/KANBAN-PR-PIPELINE.md`). They never reimplement it:
 * the landing pushes, opens, polls and repairs; these steps only read where it
 * stands and pull its existing switches.
 *
 * - **Where the job stands** (`jobGithubStage`): the first of its steps not
 *   met yet, read from the integration row and the checks the landing stored
 *   (`integrations.checks`), never from the network. `open_pr` until the pull
 *   request is open, `wait_checks` until every check passed (skipped ones
 *   count as passed), `wait_remote_review` until the forge says approved,
 *   `wait_remote_merge` until it merged. Read again on every pass: a repair
 *   pushed after an approval sends the job back to its checks. Only a reading
 *   of the pull request and head the job records counts
 *   (`checksOfCurrentHead`): one of an earlier head never releases a
 *   dependent nor asks a repair.
 * - **Dependents** (`releasedBeforeLanding`): with `wait_remote_merge` the
 *   job's dependents wait for the merge, as every pull request landing does.
 *   Without it the job ends once its last step is met (the pull request
 *   opened, its checks green, its review approved): a dependent on another
 *   base starts then. TO DO closures and doc tasks still wait for the merge
 *   (`chain-landing.ts`): this only answers the dependency gate.
 * - **Failures** (`advanceJobGithubSteps`, once per landing poller pass): a
 *   step with `onFail: 'repair'` asks the landing for the very repair a person
 *   would click (`requestRepair`, same brief, same untrusted-data block), once
 *   per head of the branch and kind, one at a time, within `REPAIR_CAP`. Past
 *   the cap the job is a person's to take over: its pilot and owner are told,
 *   once. `onFail: 'ask'` (the default) never asks for one: the board offers
 *   the repair as it always did.
 *
 * A job has one pull request, so one set of GitHub steps: the set the planner
 * froze for its branch (`job-landing-policy.ts`). A job planned before that
 * record existed reads its code roots' frozen pipelines, which must agree; if
 * they do not, it follows none, and lands as every pull request does (its
 * dependents wait for the merge, nothing is repaired on its own).
 */
import { dbApi, type IntegrationRow } from './db.js';
import { checksOfCurrentHead, refreshIntegrationChecks, type PreviewDeps, type StoredChecks } from './integration-preview.js';
import { REPAIR_CAP, requestRepair, type RepairDeps, type RepairKind } from './landing-repair.js';
import { jobGithubSteps, type JobGithubSteps } from './job-landing-policy.js';
import type { GithubStepKind } from './pipeline-definition.js';
import { notifyJobTakeover } from './wake.js';

export { jobGithubSteps, type JobGithubSteps } from './job-landing-policy.js';

/** `released`: every step met before the merge, and no `wait_remote_merge`. */
export type JobGithubStage = GithubStepKind | 'released' | 'landed' | 'closed';

/** Every check passed or was skipped: none failing, none still running. */
export function checksGreen(checks: StoredChecks | null): boolean {
  return checks !== null && checks.items.every((c) => c.status === 'pass' || c.status === 'skipped');
}

export function checksFailing(checks: StoredChecks | null): boolean {
  return checks?.items.some((c) => c.status === 'fail') ?? false;
}

/** Where a job stands on its GitHub steps; pure. */
export function jobGithubStage(
  row: Pick<IntegrationRow, 'state'>, steps: JobGithubSteps, checks: StoredChecks | null,
): JobGithubStage {
  if (row.state === 'merged') return 'landed';
  if (row.state === 'closed') return 'closed';
  if (row.state !== 'open') return 'open_pr';
  if (steps.wait_checks && !checksGreen(checks)) return 'wait_checks';
  if (steps.wait_remote_review && checks?.review !== 'approved') return 'wait_remote_review';
  if (steps.wait_remote_merge) return 'wait_remote_merge';
  return 'released';
}

/**
 * The dependency gate's question for a job that has not landed: has its
 * pipeline ended before the merge (no `wait_remote_merge`, every other step
 * met)? False for a job without GitHub steps: it lands as it always did.
 */
export function releasedBeforeLanding(row: IntegrationRow): boolean {
  if (row.state !== 'open') return false;
  const steps = jobGithubSteps(row);
  if (!steps?.open_pr || steps.wait_remote_merge) return false;
  return jobGithubStage(row, steps, checksOfCurrentHead(row)) === 'released';
}

/**
 * - `requested`: a repair was asked, its task created.
 * - `busy`: a repair of the job is under way.
 * - `tried`: a repair of that kind already ran on this head: a new one waits
 *   for the branch to move (a person's click is still offered).
 * - `exhausted`: the job used its repairs; its pilot and owner were told.
 * - `refused`: the landing refused (the forge sees nothing to repair…).
 */
export type AutoRepairOutcome = 'requested' | 'busy' | 'tried' | 'exhausted' | 'refused';

export type JobStepsDeps = {
  /** What reading the checks reaches (`integration-preview.ts`). */
  preview?: PreviewDeps;
  /** What asking for a repair reaches (`landing-repair.ts`). */
  repairs?: RepairDeps;
  /** Stands in for the takeover notice (tests). */
  notify?: (row: IntegrationRow, kind: RepairKind) => void;
};

async function autoRepair(row: IntegrationRow, kind: RepairKind, deps: JobStepsDeps): Promise<AutoRepairOutcome> {
  const repairs = dbApi.listLandingRepairs(row.id);
  if (repairs.some((r) => r.state === 'running')) return 'busy';
  if (repairs.length >= REPAIR_CAP) {
    if (dbApi.claimAutoRepairsExhausted(row.id)) (deps.notify ?? notifyRepairsExhausted)(row, kind);
    return 'exhausted';
  }
  if (repairs.some((r) => r.kind === kind && r.head_before === row.head_sha)) return 'tried';
  // No person behind it: the repair is the pipeline's, recorded as such.
  const out = await requestRepair(row, kind, null, deps.repairs ?? {});
  if (!out.ok) {
    console.warn(`[job-github-steps] automatic ${kind} repair of ${row.branch} refused: ${out.reason}`);
    return 'refused';
  }
  console.log(`[job-github-steps] automatic ${kind} repair of ${row.branch} → code task ${out.task_id}`);
  return 'requested';
}

function notifyRepairsExhausted(row: IntegrationRow, kind: RepairKind): void {
  const what = kind === 'checks' ? 'failing checks' : 'review changes';
  notifyJobTakeover(row, [
    `Its pipeline repairs the pull request on its own, and the job used its ${REPAIR_CAP} repairs: the ${what} are left for a person.`,
    'Take the job over by hand: fix the branch, or ask a repair from the board once the cause is known.',
  ]);
}

/**
 * One pass over the jobs whose pull request is open and whose pipeline waits
 * on it: reads their checks (at most once per `CHECKS_MIN_INTERVAL_MS`, shared
 * with the board), then asks the repair a failing step's `onFail: 'repair'`
 * calls for. Returns what was done per integration, for the tests and logs.
 */
export async function advanceJobGithubSteps(deps: JobStepsDeps = {}): Promise<Map<string, AutoRepairOutcome | JobGithubStage>> {
  const results = new Map<string, AutoRepairOutcome | JobGithubStage>();
  for (const listed of dbApi.listOpenIntegrations()) {
    try {
      const steps = jobGithubSteps(listed);
      if (!steps?.open_pr || (!steps.wait_checks && !steps.wait_remote_review)) continue;
      const read = await refreshIntegrationChecks(listed, deps.preview ?? {});
      if (!read.ok) continue;
      const row = dbApi.getIntegrationById(listed.id) ?? listed;
      const checks = checksOfCurrentHead(row);
      const stage = jobGithubStage(row, steps, checks);
      let kind: RepairKind | null = null;
      if (stage === 'wait_checks' && checksFailing(checks) && steps.wait_checks?.onFail === 'repair') kind = 'checks';
      if (stage === 'wait_remote_review' && checks?.review === 'changes_requested' && steps.wait_remote_review?.onFail === 'repair') {
        kind = 'comments';
      }
      results.set(row.id, kind ? await autoRepair(row, kind, deps) : stage);
    } catch (err) {
      console.error(`[job-github-steps] ${listed.branch}: ${(err as Error).message}`);
    }
  }
  return results;
}
