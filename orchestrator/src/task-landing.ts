import { loadConfig, type AgentConfig } from './agent-config.js';
import { dbApi, type SeriesPlanLandingRecord, type TaskRow } from './db.js';
import {
  integrationBranchName, integrationBranchRefusal, integrationTargetRefusal, isIntegrationMode, localBaseRef,
  usesIntegrationBranch, type IntegrationMode,
} from './git-integration.js';
import { integrationBaseRef, readProjectIntegration } from './project-integration.js';
import { taskProjectSlug } from './task-project.js';

type Lineage = { id?: string; deps?: string | string[] };
type ReadTask = (id: string) => TaskRow | undefined;

// A task stays PENDING throughout the fetch and checkout. An edit in that
// window would be silently overwritten when the worktree records its base.
const preparing = new Set<string>();

export function taskBaseInUse(id: string): boolean {
  return preparing.has(id);
}

export function claimTaskBase(id: string): (() => void) | null {
  if (preparing.has(id)) return null;
  preparing.add(id);
  return () => { preparing.delete(id); };
}

/** Walk dependencies nearest first, within the caller's view on a write.
 * The depth limit and visited set also bound malformed cycles. */
function* ancestors(task: Lineage, read: ReadTask): Generator<TaskRow> {
  const seen = new Set<string>(task.id ? [task.id] : []);
  let level: Lineage[] = [task];
  for (let depth = 0; depth < 6 && level.length > 0; depth++) {
    const next: TaskRow[] = [];
    for (const t of level) {
      let ids: unknown;
      try { ids = typeof t.deps === 'string' ? JSON.parse(t.deps) : t.deps; } catch { continue; }
      if (!Array.isArray(ids)) continue;
      for (const id of ids) {
        if (typeof id !== 'string' || seen.has(id)) continue;
        seen.add(id);
        const dep = read(id);
        if (!dep) continue;
        yield dep;
        next.push(dep);
      }
    }
    level = next;
  }
}

function baseAncestor(task: Lineage, read: ReadTask): TaskRow | null {
  for (const dep of ancestors(task, read)) {
    if (dep.base_branch) return dep;
  }
  return null;
}

export function inheritedBase(task: Lineage): string | null {
  return baseAncestor(task, dbApi.getTask)?.base_branch ?? null;
}

/**
 * How the chain lands, read up the `deps` like `inheritedBase`: the first task
 * that carries an `integration_mode` or a `base_ref`. A `code-group` final merge
 * finds it on its volets, a review or a merge on the code task of its chain.
 */
export function inheritedIntegration(task: Lineage, read: ReadTask = dbApi.getTask): { mode: string | null; baseRef: string | null } | null {
  for (const dep of ancestors(task, read)) {
    if (dep.integration_mode || dep.base_ref) {
      return { mode: dep.integration_mode ?? null, baseRef: dep.base_ref ?? null };
    }
  }
  return null;
}

/** Validate a named base before it reaches a checkout or a follow-up task.
 * As at dispatch, a chain keeps its mode across changes to the project. */
export function taskIntegrationBaseRefusal(
  task: Lineage & Pick<TaskRow, 'project' | 'agent_name' | 'title'> &
    Partial<Pick<TaskRow, 'integration_mode' | 'base_ref' | 'landing' | 'series_id'>>,
  base: string,
  read: ReadTask = dbApi.getTask,
): string | null {
  let chain = task.integration_mode || task.base_ref
    ? { mode: task.integration_mode, baseRef: task.base_ref }
    : inheritedIntegration(task, read);
  if (!chain) {
    // A queued dependency can already name a branch before dispatch freezes
    // its PR mode. Only a chain that has started can establish a local base.
    const ancestor = baseAncestor(task, read);
    if (!ancestor || (!ancestor.worktree_path && !ancestor.branch_name &&
      ancestor.status !== 'IN_PROGRESS' && ancestor.status !== 'DONE')) {
      const landing = projectLanding({ ...task, base_branch: base });
      if (landing.kind === 'refused') return landing.detail;
      if (landing.kind === 'integration') chain = landing;
    }
  }
  if (!usesIntegrationBranch(chain?.mode) && !task.landing) return null;
  const ref = chain?.baseRef;
  return integrationBranchRefusal(base) ?? (ref ? integrationTargetRefusal(base, ref) : null);
}

/** How a root task lands, read from its project's setting. */
export type ProjectLanding =
  | { kind: 'local' }
  | { kind: 'integration'; mode: Extract<IntegrationMode, 'branch' | 'pr'>; baseRef: string; branch: string }
  | { kind: 'refused'; branch: string; baseRef: string; detail: string };

/**
 * The project's integration setting (`project-integration.ts`) applied to a
 * task that starts a chain. No setting, a project Timon does not know or mode
 * `local`: `local`, and nothing is written, as before the setting existed.
 *
 * Mode `pr`: the chain is cut from `<remote>/<target>` on the task's own base
 * when it names one (the series plan gives every volet the branch of the job),
 * else on `<prefix><slug of its title>`. A base under embargo (`sec/`) lands by
 * hand (`branch`), never through a pull request. Refused, never guessed: a
 * setting that no longer validates, a base that is the target itself, a name
 * that is not a valid public branch.
 */
export function projectLanding(
  task: Pick<TaskRow, 'project' | 'agent_name' | 'base_branch' | 'title'> & Partial<Pick<TaskRow, 'series_id' | 'pipeline'>>,
  /** The agent whose repository the task works in (`taskRepoAgentOf`), when not its own. */
  repoAgent: string = task.agent_name,
): ProjectLanding {
  // The branch the Kanban planner chose for the job comes first: it may give a
  // job of a project that merges locally a branch of its own, or start a job
  // of either kind from a branch the repository already has.
  const planned = plannedLanding(task);
  if (planned) {
    const mode: Extract<IntegrationMode, 'branch' | 'pr'> = planned.mode === 'pr' ? 'pr' : 'branch';
    return { kind: 'integration', mode, baseRef: planned.base_ref, branch: planned.branch };
  }
  let cfg: AgentConfig | null = null;
  try { cfg = loadConfig(repoAgent); } catch { /* unknown agent: no project from it */ }
  const slug = taskProjectSlug(task, cfg);
  if (!slug) return { kind: 'local' };
  let read: ReturnType<typeof readProjectIntegration>;
  try { read = readProjectIntegration(slug); } catch { return { kind: 'local' }; }
  const branchShown = task.base_branch ?? 'none';
  if (read.invalid) {
    return {
      kind: 'refused', branch: branchShown, baseRef: 'none',
      detail: `the integration setting of project ${slug} is invalid (${read.invalid}); fix it with \`timon project set-integration\``,
    };
  }
  const setting = read.integration;
  if (setting.mode !== 'pr') {
    // A task on the branch of a job this project runs on a branch of its own
    // (a task created outside the plan's series, a sequential job's last task
    // created by another mission) carries on in that job's mode.
    const row = task.base_branch && cfg?.cwd ? dbApi.getIntegration(cfg.cwd, task.base_branch) : undefined;
    if (row && row.remote === '' && row.state === 'branch') {
      return { kind: 'integration', mode: 'branch', baseRef: localBaseRef(row.target), branch: row.branch };
    }
    // A job the planner landed through a pull request (its pipeline opens
    // one) keeps that mode for its own branch, whatever the series planned
    // after it: its pull request task created later still publishes it. Read
    // from the store directly: `job-landing-policy.ts` would close an import cycle.
    const job = task.base_branch ? dbApi.getJobPullRequestPlan(slug, cfg?.cwd ?? null, task.base_branch) : undefined;
    if (job?.forced === 1) return { kind: 'integration', mode: 'pr', baseRef: job.base_ref, branch: job.branch };
    return { kind: 'local' };
  }
  const baseRef = integrationBaseRef(setting);
  const branch = task.base_branch ?? integrationBranchName(task.title, { prefix: setting.branch_prefix });
  if (!branch) {
    return {
      kind: 'refused', branch: 'none', baseRef,
      detail: 'no branch name can be drawn from the task title; give the task a base (--base <prefix><topic>)',
    };
  }
  if (branch === setting.target || branch === baseRef) {
    return {
      kind: 'refused', branch, baseRef,
      detail: `project ${slug} lands through a pull request into ${setting.target}, so its jobs start from an ` +
        `integration branch, never from ${setting.target} itself; remove the base or name a topic branch`,
    };
  }
  const refusal = integrationBranchRefusal(branch);
  if (refusal) return { kind: 'refused', branch, baseRef, detail: refusal };
  return { kind: 'integration', mode: branch.startsWith('sec/') ? 'branch' : 'pr', baseRef, branch };
}

/**
 * What the Kanban planner chose for the job of `task`'s series on the branch
 * the task starts from. A series holds one record per job branch (one per
 * pipeline of a plan), each found by its branch. A task that names no base
 * takes the branch its pipeline was planned on, else the series' latest plan
 * when that plan was made for the whole series (as before several branches);
 * a task on a base the series never planned was created outside the plan:
 * the plan does not decide for it.
 */
export function plannedLanding(
  task: Pick<TaskRow, 'base_branch'> & Partial<Pick<TaskRow, 'series_id' | 'pipeline'>>,
): SeriesPlanLandingRecord | null {
  if (!task.series_id) return null;
  const planned = task.base_branch
    ? dbApi.getSeriesPlanLanding(task.series_id, task.base_branch)
    : dbApi.seriesPlanLandingForPipeline(task.series_id, task.pipeline);
  if (!planned || !isIntegrationMode(planned.mode) || planned.mode === 'local') return null;
  return planned;
}
