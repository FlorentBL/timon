'use client';

/**
 * The workspace selector of the Agents canvas, as its occupant reads it: the
 * choices on offer, the one in force, and the way to another. The canvas owns
 * the filter (its dimming, its camera, the `?workspace=` address); whatever
 * paints the choices only calls `select`.
 */
import { createContext, useContext } from 'react';
import type { Hierarchy } from '@/lib/hierarchy';

export { AGENTS_WORKSPACE_SELECTOR_SLOT } from '@/lib/plugin-host/slots';

/** Keys no workspace slug can take: every workspace, and what belongs to none. */
export const ALL_WORKSPACES_KEY = '*';
export const NO_WORKSPACE_KEY = '-';

/**
 * Marks each box that makes the selector's silhouette (the wheel's cards):
 * the canvas fades out under them and a little above, as under a drop
 * shadow, so nothing of the graph reads through or between them. A selector
 * that marks none leaves the canvas whole.
 */
export const WORKSPACE_SELECTOR_SHAPE_ATTR = 'data-workspace-selector-shape';

export type AgentsWorkspaceChoice = {
  /** The workspace's slug, `*` for all of them, `-` for what belongs to none. */
  key: string;
  kind: 'all' | 'workspace' | 'unassigned';
  /** Shown name; the two special choices are named in the user's language. */
  name: string;
  /** `#rrggbb`, or `null`: the theme's accent. */
  color: string | null;
  /** The workspace's own picture; absent when it has none. */
  logo?: string | null;
  projects: number;
  agents: number;
  /** Names of the choice's agents, its lead first. */
  members: readonly string[];
  /**
   * The faces a card shows: the lead of each of the choice's projects, the
   * most recently active project first, one per project (the main agent first
   * on "all"). When no project has a lead, the members. Optional for a
   * selector built before it: absent, read `members`.
   */
  faces?: readonly string[];
};

export type AgentsWorkspaceSelector = {
  /** Every choice, in order: all workspaces, each workspace, then what belongs to none when there is any. */
  workspaces: readonly AgentsWorkspaceChoice[];
  /** Key of the choice in force. */
  active: string;
  /** Applies a choice to the canvas. An unknown key does nothing. */
  select(key: string): void;
  /** The account may create and edit workspaces. */
  canManage: boolean;
  /** Opens the creation of a workspace. Does nothing without `canManage`. */
  create(): void;
  /** Opens the edition of a workspace (name, colour, lead, deletion). Does nothing without `canManage` or for a special choice. */
  edit(key: string): void;
  /**
   * Where the selector is painted: `dock`, the box at the bottom of the canvas
   * (absent means the same); `sheet`, a drawer risen from the bottom of a
   * phone's screen, which the drawer itself closes on a swipe down.
   */
  placement?: 'dock' | 'sheet';
  /** Closes the drawer holding the selector, once a choice is made. Absent in the dock. */
  close?(): void;
};

export const AgentsWorkspaceSelectorContext = createContext<AgentsWorkspaceSelector | null>(null);

/** The selector an `agents.workspace.selector` occupant paints. `null` outside the canvas. */
export function useAgentsWorkspaceSelector(): AgentsWorkspaceSelector | null {
  return useContext(AgentsWorkspaceSelectorContext);
}

type ChoiceAgent = { name: string; project?: string | null };
type ChoiceWorkspace = { slug: string; name: string; color: string | null; logo?: string | null };

/**
 * The choices of the selector, counted the way the canvas dims: a workspace
 * holds its lead, the agents of its projects, and the agents without a project
 * that report into it. The main agent belongs to none and is counted in "all"
 * only, as it stays lit under every focus. "No workspace" is offered only
 * when a project or an agent is unattached.
 */
export function workspaceChoices(input: {
  agents: readonly ChoiceAgent[];
  workspaces: readonly ChoiceWorkspace[];
  /** Lower-cased keys of every project. */
  projects: readonly string[];
  /** Last known activity of each project, epoch ms, keyed like `projects`; a project absent has none. */
  lastActivity?: ReadonlyMap<string, number>;
  hierarchy: Hierarchy;
  labels: { all: string; unassigned: string };
}): AgentsWorkspaceChoice[] {
  const { agents, workspaces, projects, lastActivity, hierarchy, labels } = input;
  const projectOf = new Map(agents.map((agent) => [agent.name, agent.project?.toLowerCase() ?? null]));
  const resolved = new Map<string, string | null>();
  const workspaceOf = (name: string): string | null => {
    if (resolved.has(name)) return resolved.get(name)!;
    resolved.set(name, null); // a reporting cycle belongs nowhere
    let workspace: string | null = null;
    if (name !== hierarchy.main) {
      const led = hierarchy.workspaceOfLead.get(name);
      const project = projectOf.get(name);
      if (led) workspace = led;
      else if (project) workspace = hierarchy.workspaceOfProject.get(project) ?? null;
      else {
        const parent = hierarchy.parentOf.get(name);
        workspace = !parent ? null
          : parent.kind === 'workspace' ? parent.slug
            : parent.kind === 'project' ? hierarchy.workspaceOfProject.get(parent.slug) ?? null
              : workspaceOf(parent.id);
      }
    }
    resolved.set(name, workspace);
    return workspace;
  };

  const members = new Map<string, string[]>([[NO_WORKSPACE_KEY, []], ...workspaces.map((w): [string, string[]] => [w.slug, []])]);
  for (const agent of agents) {
    if (agent.name === hierarchy.main) continue;
    const list = members.get(workspaceOf(agent.name) ?? NO_WORKSPACE_KEY) ?? members.get(NO_WORKSPACE_KEY)!;
    if (hierarchy.workspaceOfLead.has(agent.name)) list.unshift(agent.name);
    else list.push(agent.name);
  }
  const projectCount = new Map<string, number>();
  for (const project of new Set(projects)) {
    const slug = hierarchy.workspaceOfProject.get(project) ?? NO_WORKSPACE_KEY;
    const key = members.has(slug) ? slug : NO_WORKSPACE_KEY;
    projectCount.set(key, (projectCount.get(key) ?? 0) + 1);
  }

  // Every project a lead can come from, the most recently active first; the
  // ones never active keep the list's order (a stable sort).
  const allProjects = new Set(projects);
  for (const project of hierarchy.workspaceOfProject.keys()) allProjects.add(project);
  for (const project of projectOf.values()) if (project) allProjects.add(project);
  const byActivity = [...allProjects].sort((a, b) => (lastActivity?.get(b) ?? 0) - (lastActivity?.get(a) ?? 0));
  const leadsBySlot = new Map<string, string[]>();
  for (const project of byActivity) {
    const lead = hierarchy.leadOfProject.get(project);
    if (!lead || lead === hierarchy.main) continue;
    const slug = hierarchy.workspaceOfProject.get(project) ?? NO_WORKSPACE_KEY;
    const key = members.has(slug) ? slug : NO_WORKSPACE_KEY;
    const leads = leadsBySlot.get(key);
    if (leads) leads.push(lead);
    else leadsBySlot.set(key, [lead]);
  }
  // A lead counted in another workspace (it leads that one) is not this card's face.
  const facesOf = (list: readonly string[], leads: readonly string[], first: readonly string[] = []): string[] => {
    const own = new Set(list);
    const faces = [...new Set([...first, ...leads.filter((lead) => own.has(lead))])];
    return faces.length > first.length ? faces : [...list];
  };

  const mainFirst = hierarchy.main && projectOf.has(hierarchy.main) ? [hierarchy.main] : [];
  const allMembers = [...mainFirst, ...agents.map((a) => a.name).filter((name) => name !== hierarchy.main)];
  const allLeads = byActivity.map((project) => hierarchy.leadOfProject.get(project)).filter((lead): lead is string => !!lead && lead !== hierarchy.main);
  const choices: AgentsWorkspaceChoice[] = [{
    key: ALL_WORKSPACES_KEY, kind: 'all', name: labels.all, color: null,
    projects: new Set(projects).size, agents: agents.length,
    members: allMembers,
    faces: facesOf(allMembers, allLeads, mainFirst),
  }];
  for (const workspace of workspaces) {
    const list = members.get(workspace.slug)!;
    choices.push({
      key: workspace.slug, kind: 'workspace', name: workspace.name, color: workspace.color,
      ...(workspace.logo ? { logo: workspace.logo } : {}),
      projects: projectCount.get(workspace.slug) ?? 0, agents: list.length, members: list,
      faces: facesOf(list, leadsBySlot.get(workspace.slug) ?? []),
    });
  }
  const loose = members.get(NO_WORKSPACE_KEY)!;
  const looseProjects = projectCount.get(NO_WORKSPACE_KEY) ?? 0;
  if (loose.length > 0 || looseProjects > 0) {
    choices.push({
      key: NO_WORKSPACE_KEY, kind: 'unassigned', name: labels.unassigned, color: null,
      projects: looseProjects, agents: loose.length, members: loose,
      faces: facesOf(loose, leadsBySlot.get(NO_WORKSPACE_KEY) ?? []),
    });
  }
  return choices;
}

/**
 * The workspaces in the order of their cards on the wheel, without the cards
 * that filter (all workspaces, no workspace) or act (create one): the order
 * the canvas's arrangements lay the workspaces out in, so the line reads like
 * the wheel and the ring turns the same way.
 */
export function workspaceCardOrder(choices: readonly AgentsWorkspaceChoice[]): string[] {
  return choices.filter((choice) => choice.kind === 'workspace').map((choice) => choice.key);
}
