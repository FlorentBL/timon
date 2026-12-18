import { loadConfig, type AgentConfig } from './agent-config.js';
import { dbApi, type SeriesPlanLandingRecord, type TaskRow } from './db.js';
import {
  integrationBranchName, integrationBranchRefusal, isIntegrationMode, localBaseRef, type IntegrationMode,
} from './git-integration.js';
import { integrationBaseRef, readProjectIntegration } from './project-integration.js';
import { taskProjectSlug } from './task-project.js';

/**
 * Base branch a task inherits from the chain it belongs to: the first non-null
 * `base_branch` found walking `deps` upward (merge → review → code, or a
 * `code-group` merge → its code tasks). Bounded: a malformed cycle must not spin.
 */
export function inheritedBase(task: TaskRow): string | null {
  const seen = new Set<string>([task.id]);
  let level: TaskRow[] = [task];
  for (let depth = 0; depth < 6 && level.length > 0; depth++) {
    const next: TaskRow[] = [];
    for (const t of level) {
      let ids: unknown;
      try { ids = JSON.parse(t.deps); } catch { continue; }
      if (!Array.isArray(ids)) continue;
      for (const id of ids) {
        if (typeof id !== 'string' || seen.has(id)) continue;
        seen.add(id);
        const dep = dbApi.getTask(id);
        if (!dep) continue;
        if (dep.base_branch) return dep.base_branch;
        next.push(dep);
      }
    }
    level = next;
  }
  return null;
}

/**
 * How the chain lands, read up the `deps` like `inheritedBase`: the first task
 * that carries an `integration_mode` or a `base_ref`. A `code-group` final merge
 * finds it on its volets, a review or a merge on the code task of its chain.
 */
export function inheritedIntegration(task: TaskRow): { mode: string | null; baseRef: string | null } | null {
  const seen = new Set<string>([task.id]);
  let level: TaskRow[] = [task];
  for (let depth = 0; depth < 6 && level.length > 0; depth++) {
    const next: TaskRow[] = [];
    for (const t of level) {
      let ids: unknown;
      try { ids = JSON.parse(t.deps); } catch { continue; }
      if (!Array.isArray(ids)) continue;
      for (const id of ids) {
        if (typeof id !== 'string' || seen.has(id)) continue;
        seen.add(id);
        const dep = dbApi.getTask(id);
        if (!dep) continue;
        if (dep.integration_mode || dep.base_ref) {
          return { mode: dep.integration_mode ?? null, baseRef: dep.base_ref ?? null };
        }
        next.push(dep);
      }
    }
    level = next;
  }
  return null;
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
  task: Pick<TaskRow, 'project' | 'agent_name' | 'base_branch' | 'title'> & Partial<Pick<TaskRow, 'series_id'>>,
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
  try { cfg = loadConfig(task.agent_name); } catch { /* unknown agent: no project from it */ }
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
 * What the Kanban planner chose for the job of `task`'s series, when the task
 * starts from that branch (or names none). A task on another base was created
 * outside the plan: the plan does not decide for it.
 */
export function plannedLanding(
  task: Pick<TaskRow, 'base_branch'> & Partial<Pick<TaskRow, 'series_id'>>,
): SeriesPlanLandingRecord | null {
  if (!task.series_id) return null;
  const planned = dbApi.getSeriesPlanLanding(task.series_id);
  if (!planned || !isIntegrationMode(planned.mode) || planned.mode === 'local') return null;
  if (task.base_branch && task.base_branch !== planned.branch) return null;
  return planned;
}
