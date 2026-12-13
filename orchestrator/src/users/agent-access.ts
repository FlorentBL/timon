/**
 * Project sharing applied to agents (`users/project-access.ts`, TODO #1119).
 *
 * An agent attached to a project is part of that project: a member of X never
 * learns that Y exists, nor who works on it. So an account sees an agent when
 * it sees the agent's project, and reaches it with the actions its role there
 * gives. An agent attached to no project (the main agent, a generic helper, a
 * pole's lead) is not any project's: project sharing hides nothing of it, the
 * account's rights alone apply, as before.
 *
 * The project an agent belongs to is a REGISTERED project: the one its config
 * names, else the registered project whose folder holds its working directory.
 * The cwd fallback matters: an agent left pointing at a slug that no longer
 * resolves but still working in Y's folder is Y's, it would otherwise show Y's
 * path to anyone. A name that is no registered project and a folder outside
 * every project make the agent unattached.
 */
import { existsSync } from 'node:fs';
import { agentConfig } from '../paths.js';
import { canonicalAgentName, loadConfig } from '../agent-config.js';
import { dbApi, type DbViewer } from '../db.js';
import { projectFromCwd, projectFromRegisteredCwd, type RegisteredProject } from '../task-project.js';
import { projectAccess, projectSharingEnforced, visibleProjectSlugs, type ProjectAccess } from './project-access.js';

/** What locates an agent: its config's `project` and its working directory. */
export type AgentPlace = { project?: string | null; cwd?: string | null };

function registry(): RegisteredProject[] {
  return dbApi.listProjectRows().map((row) => ({ slug: row.slug, cwd: row.cwd }));
}

/**
 * The registered project `agent` belongs to, or null when it belongs to none.
 * `projects` is the registry, read once by a caller that places many agents.
 */
export function agentRegisteredProject(agent: AgentPlace, projects: readonly RegisteredProject[] = registry()): string | null {
  const bySlug = new Map(projects.map((p) => [p.slug.toLowerCase(), p.slug]));
  // The order every launch reads it in: the config, the `…/projects/<slug>`
  // marker of the cwd, then the registered root holding the cwd.
  for (const named of [agent.project, projectFromCwd(agent.cwd)]) {
    const slug = named ? bySlug.get(named.toLowerCase()) : undefined;
    if (slug) return slug;
  }
  return projectFromRegisteredCwd(agent.cwd, projects);
}

/**
 * The test a list applies to each agent for `viewer`, or null when nothing is
 * hidden (an install that never went members-only, the operator, a superadmin,
 * `projects:access:all`): the caller then skips the filter altogether.
 */
export function agentVisibility(viewer: DbViewer | null | undefined): ((agent: AgentPlace) => boolean) | null {
  if (!projectSharingEnforced()) return null;
  const visible = visibleProjectSlugs(viewer);
  if (visible === null) return null;
  const projects = registry();
  const seen = new Set([...visible].map((slug) => slug.toLowerCase()));
  return (agent) => {
    const slug = agentRegisteredProject(agent, projects);
    return slug === null || seen.has(slug.toLowerCase());
  };
}

/** `agents` without those of projects `viewer` may not see. */
export function filterVisibleAgents<T extends AgentPlace>(viewer: DbViewer | null | undefined, agents: readonly T[]): T[] {
  const visible = agentVisibility(viewer);
  return visible === null ? [...agents] : agents.filter(visible);
}

/**
 * How `viewer` reaches agent `name` through its project. `null` when the agent
 * does not exist or belongs to no project: project sharing then has nothing to
 * say, the route's own checks decide.
 */
export function agentProjectAccess(viewer: DbViewer | null | undefined, name: string): { project: string; access: ProjectAccess } | null {
  if (!projectSharingEnforced()) return null;
  let canonical: string;
  try {
    canonical = canonicalAgentName(name);
  } catch {
    return null; // not a name at all: the route answers it
  }
  if (!existsSync(agentConfig(canonical))) return null;
  let place: AgentPlace;
  try {
    place = loadConfig(canonical);
  } catch {
    return null; // an unreadable config: the route reports it, as before
  }
  const project = agentRegisteredProject(place);
  return project === null ? null : { project, access: projectAccess(viewer, project) };
}

/** Whether `viewer` may see agent `name` (an unknown or unattached agent: yes). */
export function agentVisibleTo(viewer: DbViewer | null | undefined, name: string): boolean {
  const reach = agentProjectAccess(viewer, name);
  return reach === null || reach.access.role !== null;
}
