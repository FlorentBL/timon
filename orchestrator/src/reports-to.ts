/**
 * Validation of an agent's `reports_to` — the single source of the agents
 * hierarchy (graph, Company chart). It also opens a messaging exemption for
 * an agent in a team (agent-messages.ts), so it is checked on write.
 */
import { canonicalAgentName, loadConfig, type AgentConfig as StoredConfig } from './agent-config.js';
import { getAgent } from './agent.js';

/** Returns the canonical manager name, or null to fall back on the default
 *  (project lead, pole lead, main agent). Throws on an unknown agent, the
 *  agent itself, or a manager that already reports to it (a cycle). */
export function checkReportsTo(agent: string, value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string') throw new Error('reports_to must be an agent name or null');
  const manager = canonicalAgentName(value.trim());
  let exists = false;
  try { exists = !!getAgent(manager); } catch { exists = false; }
  if (!exists) throw new Error(`reports_to: unknown agent "${value}"`);
  const self = canonicalAgentName(agent);
  if (manager === self) throw new Error('reports_to: an agent cannot report to itself');
  const seen = new Set<string>();
  let current: string | null = manager;
  while (current && !seen.has(current)) {
    if (current === self) throw new Error(`reports_to: "${manager}" already reports to "${self}"`);
    seen.add(current);
    let next: string | null | undefined = null;
    try { next = loadConfig(current).reports_to; } catch { next = null; }
    current = next ? canonicalAgentName(next) : null;
  }
  return manager;
}

const projectKey = (value: unknown): string => (typeof value === 'string' ? value.trim().toLowerCase() : '');

/**
 * Whether a config patch must drop the agent's stored `reports_to`: it moves
 * the agent to another project, or makes it an orchestrator, while the stored
 * manager sits outside that project (an agent of another project, or of
 * none). Such a line wins over the default and keeps the agent drawn under
 * that manager, so its project loses it. The agent editor and the canvas
 * apply the same rule (`dropsReportsTo` in app/src/lib/hierarchy.ts), so the
 * MCP and the CLI follow it too. An unknown manager is left alone: the graph
 * already ignores it.
 */
export function patchDropsReportsTo(agent: string, patch: Record<string, unknown>): boolean {
  if ('reports_to' in patch || !('project' in patch || 'role' in patch)) return false;
  let current: StoredConfig;
  try { current = loadConfig(agent); } catch { return false; }
  const manager = current.reports_to ? canonicalAgentName(current.reports_to) : null;
  if (!manager || manager === canonicalAgentName(agent)) return false;
  const project = projectKey('project' in patch ? patch.project : current.project);
  const moved = projectKey(current.project) !== project;
  const promoted = patch.role === 'orchestrator' && current.role !== 'orchestrator';
  if (!project || (!moved && !promoted)) return false;
  try {
    if (!getAgent(manager)) return false;
  } catch {
    return false;
  }
  let managerProject: unknown;
  try { managerProject = loadConfig(manager).project; } catch { return false; }
  return projectKey(managerProject) !== project;
}
