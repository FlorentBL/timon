/**
 * Kanban writes stay inside the caller's project (TODO #1265).
 *
 * On 29/11/2026 an inbox wake of another project's orchestrator put 23 tasks
 * of a project it had nothing to do with back in the queue, six of them
 * running. TODO #1263 stopped the double launch that followed; this closes
 * the door itself: a mission of an agent attached to a project may change,
 * close or delete only the tasks of that project.
 *
 * Who passes:
 * - a person (browser session) and an operator credential without a mission
 *   claim: `delegatingAgent` returns null for them, the board and the
 *   terminal CLI keep every right their permissions give;
 * - the instance's main agent, the cross-project orchestrator by design;
 * - an agent attached to no project (a generic helper, a workspace hub);
 * - the task the caller's own mission runs, whatever its project;
 * - the agent piloting the task's series, which may have created it for
 *   another project through its `orchestrates` list.
 *
 * A task with no project is refused to an attached agent: it is not that
 * agent's project either, and the narrower rule is the safe one.
 *
 * Reads are untouched: `kanban_list` with `project: "*"` still lists them.
 */
import type { Request, Response } from 'express';
import { loadConfig } from '../../agent-config.js';
import { apiError } from '../../api-error.js';
import { registeredProjects } from '../../browser-project.js';
import { dbApi, setTaskProjectResolver, type TaskRow } from '../../db.js';
import { delegatingAgent, UNKNOWN_CALLER } from '../../delegation-guard.js';
import { mainAgentName } from '../../main-agent.js';
import { projectFromRegisteredCwd, taskProjectSlug, type RegisteredProject } from '../../task-project.js';
import { auditRequest } from '../../users/audit-actor.js';
import { ownMissionTaskId } from './own-task.js';

/**
 * The project an agent belongs to: `cfg.project`, else its cwd's
 * `…/projects/<slug>` marker, else the registered project whose root holds
 * that cwd (a folder outside the marker layout, macOS `~/Documents/<name>`).
 * Null for an unknown agent and for one attached to nothing.
 */
export function agentProject(agent: string, registry?: readonly RegisteredProject[]): string | null {
  let cfg: ReturnType<typeof loadConfig>;
  try { cfg = loadConfig(agent); } catch { return null; }
  const slug = taskProjectSlug({}, cfg);
  if (slug) return slug;
  return cfg.cwd ? projectFromRegisteredCwd(cfg.cwd, [...(registry ?? registeredProjects())]) : null;
}

/** A task's project: its own `project`, else its agent's (same resolver as the caller's). */
export function taskProject(task: Pick<TaskRow, 'project' | 'agent_name'>): string | null {
  return task.project || agentProject(task.agent_name);
}

/**
 * How long an agent's project is kept for the scoped task reads, which ask it
 * for every row of a board: one config read per agent and per list, not per
 * task. A moved agent is seen after this delay at most.
 */
const AGENT_PROJECT_TTL_MS = 2_000;

/** Gives `db.ts` the agent's project of a task, so project sharing covers tasks with no `project` of their own. */
export function installTaskProjectResolver(): void {
  const cache = new Map<string, { slug: string | null; at: number }>();
  // `registry` is handed in: this runs inside a query, which may not read the database.
  setTaskProjectResolver((project, agentName, registry) => {
    if (project) return project;
    if (!agentName) return null;
    const now = Date.now();
    const hit = cache.get(agentName);
    if (hit && now - hit.at < AGENT_PROJECT_TTL_MS) return hit.slug;
    const slug = agentProject(agentName, registry);
    cache.set(agentName, { slug, at: now });
    return slug;
  });
}

/** The agent piloting the task's series, when one does. */
function pilotAgent(task: Pick<TaskRow, 'creator_mission_id' | 'series_id'>): string | null {
  const pilotId = task.creator_mission_id
    ?? (task.series_id ? dbApi.seriesPilotMission(task.series_id) ?? task.series_id : null);
  return pilotId ? dbApi.getMission(pilotId)?.agent_name ?? null : null;
}

export type CrossProjectRefusal = {
  agent: string;
  agentProject: string;
  taskProject: string | null;
};

/** Why the caller may not write `task`, or null when it may. */
export function crossProjectRefusal(req: Request, task: TaskRow): CrossProjectRefusal | null {
  const caller = delegatingAgent(req);
  if (caller === null) return null;
  if (ownMissionTaskId(req) === task.id) return null;
  // A mission-bound token whose mission is gone: no project to check against,
  // so it fails closed rather than passing for an unattached agent.
  if (caller === UNKNOWN_CALLER) return { agent: 'unknown', agentProject: 'unknown', taskProject: taskProject(task) };
  if (caller === mainAgentName()) return null;
  const own = agentProject(caller);
  if (own === null) return null;
  const target = taskProject(task);
  if (target === own) return null;
  if (pilotAgent(task) === caller) return null;
  return { agent: caller, agentProject: own, taskProject: target };
}

/**
 * Sends the 403 and audits it when the caller may not write `task`. Called
 * once the task is known to be visible (a 404 first, so a refusal confirms
 * nothing the caller could not already read) and before any write.
 */
export function rejectCrossProject(req: Request, res: Response, task: TaskRow): boolean {
  const refusal = crossProjectRefusal(req, task);
  if (!refusal) return false;
  const where = refusal.taskProject ? `project "${refusal.taskProject}"` : 'no project';
  const detail = refusal.agent === 'unknown'
    ? `this mission no longer exists, so it may not change task ${task.id}`
    : `agent "${refusal.agent}" belongs to project "${refusal.agentProject}" and may not change task ${task.id}, which belongs to ${where}`;
  auditRequest(req, 'task.cross_project_denied', `${refusal.agent} (${refusal.agentProject}) → ${task.id} (${refusal.taskProject ?? 'none'})`);
  res.status(403).json(apiError('task_other_project', `task refused: ${detail}`, {
    agent: refusal.agent,
    agentProject: refusal.agentProject,
  }));
  return true;
}
