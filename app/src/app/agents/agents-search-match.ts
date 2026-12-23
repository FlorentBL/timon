/**
 * What the Agents page's search looks through, and how it ranks: pure, so a
 * test pins it without a page.
 *
 * An agent is found by the name people read (`agentLabel`), its identifier,
 * its project and its workspace; accents and case do not count. Every word of
 * the query must hit one of those; a hit on the name outranks one on the
 * identifier, which outranks the project, then the workspace, and a hit at
 * the start of a word outranks one inside it.
 */
import type { ActiveState } from '@/lib/agent-state';
import { agentLabel } from '@/lib/agent-label';
import { resolveHierarchy, type Hierarchy } from '@/lib/hierarchy';
import { mainAgentOf } from '@/lib/main-agent';

/** At most this many agents are listed: past it, the query narrows. */
export const AGENT_SEARCH_LIMIT = 30;

export type AgentSearchSource = {
  name: string;
  display_name?: string | null;
  main?: boolean;
  role?: string | null;
  project?: string | null;
  reports_to?: string | null;
  emoji?: string | null;
  color?: string | null;
  icon_url?: string | null;
  look?: unknown;
  avatar?: unknown;
};

export type AgentSearchProject = { slug: string; name?: string; color?: string | null; icon?: string | null };
export type AgentSearchWorkspace = { slug: string; name: string; color: string | null; lead_agent: string | null; projects: string[]; logo?: string | null };

export type AgentSearchChip = { key: string; label: string; color: string | null; logo?: string };

export type AgentSearchEntry = {
  /** The identifier: what the canvas keys the node by. */
  name: string;
  /** The name people read. */
  label: string;
  project: AgentSearchChip | null;
  workspace: AgentSearchChip | null;
  state: ActiveState;
  /** What the avatar is drawn from. */
  agent: AgentSearchSource;
  /** Colour and icon of the agent's project, for the avatar's fallback. */
  projectMeta: { color: string | null; icon: string | null } | null;
};

/** Lower case, accents dropped: "Élodie" and "elodie" are one word. (french-ok: an accented name, the case folded) */
export function foldText(text: string): string {
  return text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
}

/** The workspace an agent stands in on the canvas: the one it leads, its project's, else its manager's. */
function workspaceResolver(hierarchy: Hierarchy, agents: readonly AgentSearchSource[]): (name: string) => string | null {
  const byName = new Map(agents.map((agent) => [agent.name, agent]));
  const memo = new Map<string, string | null>();
  const of = (name: string): string | null => {
    if (memo.has(name)) return memo.get(name)!;
    memo.set(name, null); // a reports_to cycle resolves to nothing
    let found: string | null = null;
    const agent = byName.get(name);
    if (agent && name !== hierarchy.main) {
      const project = agent.project?.toLowerCase();
      const parent = hierarchy.parentOf.get(name);
      if (hierarchy.workspaceOfLead.has(name)) found = hierarchy.workspaceOfLead.get(name)!;
      else if (project) found = hierarchy.workspaceOfProject.get(project) ?? null;
      else if (parent?.kind === 'workspace') found = parent.slug;
      else if (parent?.kind === 'project') found = hierarchy.workspaceOfProject.get(parent.slug) ?? null;
      else if (parent?.kind === 'agent') found = of(parent.id);
    }
    memo.set(name, found);
    return found;
  };
  return of;
}

/** The entries of the search, from the lists the daemon serves. */
export function agentSearchEntries(input: {
  agents: readonly AgentSearchSource[];
  projects: readonly AgentSearchProject[];
  workspaces: readonly AgentSearchWorkspace[];
  states: ReadonlyMap<string, ActiveState>;
}): AgentSearchEntry[] {
  const { agents, projects, workspaces, states } = input;
  const main = mainAgentOf(agents, workspaces.map((workspace) => workspace.lead_agent));
  const hierarchy = resolveHierarchy(agents, workspaces, main);
  const workspaceOf = workspaceResolver(hierarchy, agents);
  const projectBySlug = new Map(projects.map((project) => [project.slug.toLowerCase(), project]));
  const workspaceBySlug = new Map(workspaces.map((workspace) => [workspace.slug, workspace]));
  return agents.map((agent) => {
    const key = agent.project?.toLowerCase() ?? null;
    const project = key ? projectBySlug.get(key) : undefined;
    const slug = workspaceOf(agent.name);
    const workspace = slug ? workspaceBySlug.get(slug) : undefined;
    return {
      name: agent.name,
      label: agentLabel(agent),
      project: key && agent.project ? { key, label: project?.name || agent.project, color: project?.color ?? null } : null,
      workspace: workspace ? { key: workspace.slug, label: workspace.name, color: workspace.color, ...(workspace.logo ? { logo: workspace.logo } : {}) } : null,
      state: states.get(agent.name) ?? 'idle',
      agent,
      projectMeta: project ? { color: project.color ?? null, icon: project.icon ?? null } : null,
    };
  });
}

/** How well one word hits one field: at its start, at a word's start, inside, or not at all. */
function hit(field: string, word: string, weight: number): number {
  if (!field) return 0;
  if (field === word) return weight + 3;
  if (field.startsWith(word)) return weight + 2;
  const at = field.indexOf(word);
  if (at < 0) return 0;
  return /[\s\-_.·/]/.test(field[at - 1] ?? '') ? weight + 1 : weight;
}

/**
 * The agents `query` finds, best first, at most `limit`. An empty query lists
 * everyone, the main agent and those at work first, then by name.
 */
export function searchAgents(entries: readonly AgentSearchEntry[], query: string, limit = AGENT_SEARCH_LIMIT): AgentSearchEntry[] {
  const words = foldText(query).split(/\s+/).filter(Boolean);
  const byName = (a: AgentSearchEntry, b: AgentSearchEntry) => a.label.localeCompare(b.label) || a.name.localeCompare(b.name);
  if (!words.length) {
    const rank = (entry: AgentSearchEntry) => (entry.agent.main ? 0 : entry.state === 'idle' ? 2 : 1);
    return [...entries].sort((a, b) => rank(a) - rank(b) || byName(a, b)).slice(0, limit);
  }
  const scored: { entry: AgentSearchEntry; score: number }[] = [];
  for (const entry of entries) {
    const label = foldText(entry.label);
    const name = foldText(entry.name);
    const project = foldText(`${entry.project?.label ?? ''} ${entry.project?.key ?? ''}`.trim());
    const workspace = foldText(`${entry.workspace?.label ?? ''} ${entry.workspace?.key ?? ''}`.trim());
    let score = 0;
    for (const word of words) {
      const best = Math.max(hit(label, word, 40), hit(name, word, 30), hit(project, word, 20), hit(workspace, word, 10));
      if (!best) { score = 0; break; }
      score += best;
    }
    if (score > 0) scored.push({ entry, score });
  }
  return scored.sort((a, b) => b.score - a.score || byName(a.entry, b.entry)).slice(0, limit).map(({ entry }) => entry);
}
