'use client';

/**
 * Activity of the projects and workspaces, as `/api/projects/activity`
 * answers it. Mirrors `projectsActivityResponseSchema`
 * (orchestrator/src/plugins-bundled/projects/activity.ts): the app and the
 * daemon are separate packages, no import possible.
 */
import { useEffect, useState } from 'react';
import { onAgentStateEvent } from '@/lib/active-agents';
import { AGENTS_CHANGED_EVENT } from '@/lib/agents-changed';

export const ACTIVITY_DAYS = 7;
const POLL_MS = 15_000;

export type ProjectsActivity = {
  /** Last known activity per project (lower-case slug), epoch ms. */
  activity: Record<string, number>;
  /** Agents with a running mission per project (lower-case slug), sorted; a project with none is absent. */
  inMission: Record<string, string[]>;
  /** The seven days the counts cover, oldest first (`YYYY-MM-DD`, the daemon's time zone). */
  days: string[];
  /** Missions started per day, aligned on `days`, per workspace slug. */
  workspaces: Record<string, { missionsPerDay: number[] }>;
};

export const EMPTY_PROJECTS_ACTIVITY: ProjectsActivity = { activity: {}, inMission: {}, days: [], workspaces: {} };

function record(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
}

/** The route's answer, or the empty value for what it does not hold: an older daemon sends `activity` alone. */
export function parseProjectsActivity(raw: unknown): ProjectsActivity {
  const body = record(raw);
  const activity: Record<string, number> = {};
  for (const [slug, at] of Object.entries(record(body.activity))) if (typeof at === 'number') activity[slug] = at;
  const inMission: Record<string, string[]> = {};
  for (const [slug, names] of Object.entries(record(body.in_mission))) {
    if (Array.isArray(names)) inMission[slug] = names.filter((n): n is string => typeof n === 'string');
  }
  const days = Array.isArray(body.days) && body.days.length === ACTIVITY_DAYS && body.days.every((d) => typeof d === 'string')
    ? body.days as string[]
    : [];
  const workspaces: Record<string, { missionsPerDay: number[] }> = {};
  if (days.length) {
    for (const [slug, entry] of Object.entries(record(body.workspaces))) {
      const perDay = record(entry).missions_per_day;
      if (Array.isArray(perDay) && perDay.length === ACTIVITY_DAYS && perDay.every((n) => typeof n === 'number')) {
        workspaces[slug] = { missionsPerDay: perDay as number[] };
      }
    }
  }
  return { activity, inMission, days, workspaces };
}

/**
 * When a project was last active: the activity route's reading, else the
 * project record's `last_activity` (only moved when a mission ends, but there
 * before the route answers). `null` when neither knows of any.
 */
export function projectLastActivity(activity: ProjectsActivity | null, project: { slug: string; last_activity?: number | null }): number | null {
  return Math.max(activity?.activity[project.slug.toLowerCase()] ?? 0, project.last_activity ?? 0) || null;
}

/** Agents in a mission on a project, slug compared without case. */
export function agentsInMission(activity: ProjectsActivity, slug: string): string[] {
  return activity.inMission[slug.toLowerCase()] ?? [];
}

/**
 * The activity, polled, and refetched as soon as a mission starts or ends or
 * the agents change. `null` until the first answer.
 */
export function useProjectsActivity(): ProjectsActivity | null {
  const [activity, setActivity] = useState<ProjectsActivity | null>(null);
  useEffect(() => {
    let alive = true;
    let inFlight = false;
    const refresh = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const r = await fetch('/api/ui/projects/activity', { cache: 'no-store' });
        if (r.ok && alive) setActivity(parseProjectsActivity(await r.json()));
      } catch {
        /* network down: keep the last known value, the next tick retries */
      } finally {
        inFlight = false;
      }
    };
    const reload = () => { void refresh(); };
    reload();
    const timer = setInterval(reload, POLL_MS);
    const stopStateEvents = onAgentStateEvent(reload);
    window.addEventListener(AGENTS_CHANGED_EVENT, reload);
    return () => {
      alive = false;
      clearInterval(timer);
      stopStateEvents();
      window.removeEventListener(AGENTS_CHANGED_EVENT, reload);
    };
  }, []);
  return activity;
}
