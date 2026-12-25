/**
 * The servers a mission runs with: its agent's own (`cfg.mcp_servers`), the
 * mission's, and those every agent gets (`McpServer.scope: 'all'`). The spawn
 * composes them here, the OAuth MCP relay reads them again at every request
 * (`mcp-relay-server.ts`), and every backend and launch path goes through the
 * spawn. A mission that must reach none (read-only, conversion) empties the
 * list after this.
 */
import type { AgentConfig } from './agent-config.js';
import { globalMcpServerIds } from './mcp.js';

export type MissionMcpColumns = {
  mcp_servers_override?: string | null;
  extra_mcp_servers?: string | null;
  source_channel?: string | null;
};

/** The dispatcher writes a task's list as an override (`dispatcher.ts`, `taskMcpServers`). */
const TASK_LIST_CHANNEL = 'dispatcher';

export function applyMissionMcpServers(
  cfg: Pick<AgentConfig, 'mcp_servers' | 'excluded_mcp_servers'>,
  missionRow: MissionMcpColumns | undefined,
): void {
  const everyAgent = globalMcpServerIds();
  const excluded = new Set(cfg.excluded_mcp_servers ?? []);
  const shared = everyAgent.filter((id) => !excluded.has(id));
  // The agent's exclusion also wins over its own list for a server every agent gets:
  // there the list adds nothing, and the exclusion is the only way to say "not this one".
  const own = (cfg.mcp_servers ?? []).filter((id) => !(excluded.has(id) && everyAgent.includes(id)));
  const override = missionRow?.mcp_servers_override;
  // MCP: if mcp_servers_override is defined (even empty), it entirely
  // replaces the list. The dispatcher's is the exception: it stands in for the
  // agent's OWN servers on a Kanban task ("zero MCP by default"), not for what a
  // person gave to every agent.
  if (override !== null && override !== undefined) {
    const listed = idList(override);
    cfg.mcp_servers = missionRow?.source_channel === TASK_LIST_CHANNEL ? union(listed, shared) : listed;
    return;
  }
  // Otherwise, extra_mcp_servers is additive (legacy behavior for manual
  // spawns from the chat).
  cfg.mcp_servers = union(union(own, idList(missionRow?.extra_mcp_servers)), shared);
}

/** A column holding a JSON array of ids; anything else holds none. */
function idList(column: string | null | undefined): string[] {
  if (!column) return [];
  try {
    const parsed: unknown = JSON.parse(column);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function union(first: readonly string[], second: readonly string[]): string[] {
  return [...new Set([...first, ...second])];
}
