/**
 * What `/api/projects/activity` adds to the last activity of each project:
 * who is in a mission right now, per project, and how many missions each
 * workspace started on each of the last seven days.
 *
 * Both are scoped to the viewer's missions, like the activity strip
 * (`/api/agents/active`): another account's running mission must not show
 * its agent's name.
 */
import { z } from 'zod';
import { missionTurnActive, type AgentSummary } from '../../agent.js';
import { dbApi, type DbViewer } from '../../db.js';
import type { Workspace } from '../../workspaces.js';

export const ACTIVITY_DAYS = 7;

export const projectsActivityResponseSchema = z.object({
  /** Last known activity of each project (lower-case slug), epoch ms. */
  activity: z.record(z.string(), z.number()),
  /** Agents whose mission is in a turn right now, per project (lower-case slug), sorted. A project with none is absent. */
  in_mission: z.record(z.string(), z.array(z.string())),
  /** The seven local days the counts cover, oldest first (`YYYY-MM-DD`, the daemon's time zone). */
  days: z.array(z.string()).length(ACTIVITY_DAYS),
  /** Missions started per day, aligned on `days`, per workspace slug. */
  workspaces: z.record(z.string(), z.object({
    missions_per_day: z.array(z.number().int().nonnegative()).length(ACTIVITY_DAYS),
  }).strict()),
}).strict();

export type ProjectsActivityResponse = z.infer<typeof projectsActivityResponseSchema>;

/** Local midnights of the last seven days, oldest first; the last one is today's. */
export function dayStarts(now: number): number[] {
  const starts: number[] = [];
  for (let back = ACTIVITY_DAYS - 1; back >= 0; back--) {
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);
    day.setDate(day.getDate() - back);
    starts.push(day.getTime());
  }
  return starts;
}

function localDate(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Agents at work, per project: a running mission counts only while its turn
 * is active, the rule of `/api/agents/active`. A persistent backend keeps its
 * mission `running` between turns until the idle reaper, so the status alone
 * would show an agent that finished as still working. `turnActive` is the
 * seam a test uses in place of the live processes.
 */
export function agentsInMission(
  agents: readonly AgentSummary[],
  viewer: DbViewer | null,
  now: number,
  turnActive: (missionId: string) => boolean = missionTurnActive,
): Record<string, string[]> {
  const projectOf = new Map<string, string>();
  for (const a of agents) if (a.project) projectOf.set(a.name, a.project.toLowerCase());
  const byProject = new Map<string, Set<string>>();
  // `endedSince = now`: only the running ones come back.
  for (const m of dbApi.listActiveMissions(now, viewer)) {
    if (m.status !== 'running' || !turnActive(m.id)) continue;
    const slug = projectOf.get(m.agent_name);
    if (!slug) continue;
    const names = byProject.get(slug) ?? new Set<string>();
    names.add(m.agent_name);
    byProject.set(slug, names);
  }
  return Object.fromEntries([...byProject].map(([slug, names]) => [slug, [...names].sort()]));
}

/**
 * Missions started per workspace over the last seven days. A mission counts
 * for the workspace its agent leads, else for the workspace of its agent's
 * project; a mission of an agent that belongs to none is not counted.
 */
export function workspaceMissionsPerDay(
  workspaces: readonly Workspace[],
  agents: readonly AgentSummary[],
  viewer: DbViewer | null,
  now: number,
): Pick<ProjectsActivityResponse, 'days' | 'workspaces'> {
  const starts = dayStarts(now);
  const workspaceOfProject = new Map<string, string>();
  for (const w of workspaces) for (const p of w.projects) workspaceOfProject.set(p.toLowerCase(), w.slug);
  const workspaceOfAgent = new Map<string, string>();
  for (const a of agents) {
    const slug = a.project ? workspaceOfProject.get(a.project.toLowerCase()) : undefined;
    if (slug) workspaceOfAgent.set(a.name, slug);
  }
  // The lead of a workspace counts for it, whatever project its own config names.
  for (const w of workspaces) if (w.lead_agent) workspaceOfAgent.set(w.lead_agent, w.slug);

  const counts = new Map<string, number[]>(workspaces.map((w) => [w.slug, new Array<number>(ACTIVITY_DAYS).fill(0)]));
  for (const row of dbApi.missionStartsByDay(starts, viewer)) {
    const slug = workspaceOfAgent.get(row.agent_name);
    const perDay = slug ? counts.get(slug) : undefined;
    if (perDay && row.day >= 0 && row.day < ACTIVITY_DAYS) perDay[row.day] = (perDay[row.day] ?? 0) + row.n;
  }
  return {
    days: starts.map(localDate),
    workspaces: Object.fromEntries([...counts].map(([slug, perDay]) => [slug, { missions_per_day: perDay }])),
  };
}
