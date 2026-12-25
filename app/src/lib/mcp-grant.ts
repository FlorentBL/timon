/** Which MCP servers one agent is given, and what a click on one of them writes. */

export type GrantServer = { id: string; source?: string; transport_type: string; scope?: 'all' | 'agents' };
export type GrantLists = { mcp_servers?: readonly string[]; excluded_mcp_servers?: readonly string[] };

/** The account's own connectors, and what all of Timon gets: on unless the agent is excluded. */
function onByDefault(server: GrantServer): boolean {
  return server.source === 'claude_ai' || server.transport_type === 'external' || server.scope === 'all';
}

export function mcpGiven(server: GrantServer, agent: GrantLists): boolean {
  if (agent.excluded_mcp_servers?.includes(server.id)) return false;
  return onByDefault(server) || agent.mcp_servers?.includes(server.id) === true;
}

export function toggledMcp(server: GrantServer, agent: GrantLists): { mcp_servers?: string[]; excluded_mcp_servers?: string[] } {
  const held = agent.mcp_servers ?? [];
  const excluded = agent.excluded_mcp_servers ?? [];
  const without = (list: readonly string[]) => list.filter((id) => id !== server.id);
  if (onByDefault(server)) {
    return { excluded_mcp_servers: excluded.includes(server.id) ? without(excluded) : [...excluded, server.id] };
  }
  if (mcpGiven(server, agent)) return { mcp_servers: without(held) };
  return {
    mcp_servers: [...without(held), server.id],
    // An exclusion left from the time the server was everyone's would win over the list.
    ...(excluded.includes(server.id) ? { excluded_mcp_servers: without(excluded) } : {}),
  };
}
