'use client';

/**
 * What a project's panel reads besides the record its host holds: the
 * project's agents and the missions they run, its workspace, its activity,
 * and the problems its state lines report (`project.signal`) with the
 * commands its agents wait on. Git, the containers and their gestures are
 * the lines' own: the panel paints them, it does not read them.
 *
 * The same routes as the agents grid, read for one project while the panel is
 * open.
 */

import { useEffect, useMemo, useState } from 'react';
import { useActiveAgents } from '@/lib/active-agents';
import type { ActiveAgent } from '@/lib/agent-state';
import { AGENTS_CHANGED_EVENT } from '@/lib/agents-changed';
import { usePendingCommandRequests } from '@/lib/use-pending-command-requests';
import { useReportedProblems } from '@/components/project-signal/problems';
import { commandsProblem, projectProblems, type ProjectProblem } from '@/app/agents-grid/project-health';
import type { Agent, Project } from '@/app/agents-grid/types';

/** The panel is open on one project: a slow read is enough, a gesture answers at once. */
const POLL_MS = 15_000;

export type ProjectWorkspace = { slug: string; name: string; color: string | null; logo?: string | null };

export type ProjectPanelData = {
  /** The record as the projects list gives it (activity, status), `null` until read. */
  record: Project | null;
  /** Its agents, the orchestrator first. */
  agents: Agent[];
  /** The missions its agents run now. */
  missions: ActiveAgent[];
  workspace: ProjectWorkspace | null;
  /** Every workspace, in the order the projects page lists them: the form's choices. Read on a creation too. */
  workspaces: ProjectWorkspace[];
  /** Last activity in epoch ms, 0 when none is known. */
  lastActivity: number;
  pendingCommands: number;
  /** What the project's lines report, and the commands waiting: the overview's "To do". */
  problems: ProjectProblem[];
};

const same = (a: string | null | undefined, b: string) => (a ?? '').toLowerCase() === b.toLowerCase();

/** The orchestrator first, then by name: the order of the card. */
function byRole(a: Agent, b: Agent): number {
  const lead = (x: Agent) => (x.role === 'orchestrator' || x.orchestrator === true ? 0 : 1);
  return lead(a) - lead(b) || a.name.localeCompare(b.name);
}

async function readJson<T>(url: string, signal: AbortSignal): Promise<T | null> {
  try {
    const r = await fetch(url, { cache: 'no-store', signal });
    return r.ok ? (await r.json()) as T : null;
  } catch {
    return null;
  }
}

export function useProjectPanelData(slug: string | null): ProjectPanelData {
  const [record, setRecord] = useState<Project | null>(null);
  const [allAgents, setAllAgents] = useState<Agent[]>([]);
  const [workspaces, setWorkspaces] = useState<ProjectWorkspace[]>([]);
  const [activity, setActivity] = useState(0);
  const [round, setRound] = useState(0);
  const reported = useReportedProblems(slug);
  const active = useActiveAgents();
  const pending = usePendingCommandRequests();

  useEffect(() => {
    if (!slug) return;
    const again = () => setRound((n) => n + 1);
    const timer = setInterval(again, POLL_MS);
    window.addEventListener(AGENTS_CHANGED_EVENT, again);
    return () => {
      clearInterval(timer);
      window.removeEventListener(AGENTS_CHANGED_EVENT, again);
    };
  }, [slug]);

  useEffect(() => {
    setRecord(null);
    setActivity(0);
  }, [slug]);

  // A creation has no project to read yet, but its form offers the workspaces.
  useEffect(() => {
    if (slug) return;
    const controller = new AbortController();
    void readJson<{ workspaces?: ProjectWorkspace[] }>('/api/ui/workspaces', controller.signal).then((ws) => {
      if (ws && !controller.signal.aborted) setWorkspaces(ws.workspaces ?? []);
    });
    return () => controller.abort();
  }, [slug]);

  useEffect(() => {
    if (!slug) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      const [projects, agents, ws, act] = await Promise.all([
        readJson<{ projects?: Project[] }>('/api/ui/projects', signal),
        readJson<{ agents?: Agent[] }>('/api/ui/agents', signal),
        readJson<{ workspaces?: ProjectWorkspace[] }>('/api/ui/workspaces', signal),
        readJson<{ activity?: Record<string, number> }>('/api/ui/projects/activity', signal),
      ]);
      if (signal.aborted) return;
      // A failed read keeps what is shown: an empty panel would read as a project emptied.
      if (projects) setRecord(projects.projects?.find((p) => same(p.slug, slug)) ?? null);
      if (agents) setAllAgents(agents.agents ?? []);
      if (ws) setWorkspaces(ws.workspaces ?? []);
      if (act?.activity) {
        const at = Object.entries(act.activity).find(([key]) => same(key, slug))?.[1];
        setActivity(typeof at === 'number' ? at : 0);
      }
    })();
    return () => controller.abort();
  }, [slug, round]);

  return useMemo(() => {
    const agents = slug ? allAgents.filter((a) => same(a.project, slug)).sort(byRole) : [];
    const names = new Set(agents.map((a) => a.name));
    const missions = slug
      ? active.filter((a) => (names.has(a.name) || same(a.project, slug)) && a.state !== 'idle' && a.liveness !== 'ended')
      : [];
    const tag = record?.workspace?.trim() ?? '';
    const workspace = tag ? workspaces.find((w) => same(w.slug, tag) || same(w.name, tag)) ?? { slug: tag, name: tag, color: null } : null;
    const lastActivity = Math.max(activity, record?.last_activity ?? 0);
    const pendingCommands = slug ? pending.projects.find((p) => p.project !== null && same(p.project, slug))?.pending ?? 0 : 0;
    const problems = projectProblems(reported, [commandsProblem(pendingCommands)]);
    return { record, agents, missions, workspace, workspaces, lastActivity, pendingCommands, problems };
  }, [slug, allAgents, active, record, workspaces, activity, pending, reported]);
}
