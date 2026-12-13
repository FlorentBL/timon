/**
 * Which tools of Timon's own `timon` MCP server one mission may use, read from the rules its calls are judged on
 * (`missionToolRules`: the agent's config, its skills' `allowed-tools`, the mission's `extra_allowed_tools`).
 *
 * The server serves a core toolset to a model with a small context window (`TIMON_MCP_TOOLSET`,
 * `bin/mcp-toolset.mjs`) and opens the rest on demand. It reads this answer so that its listing shows no tool the
 * agent's red list refuses, so that it refuses to open one, and so that the tools the agent's grants name are open
 * from the start. The per-call judges (the CLI's own rules, `sessionPermissionGate`) stay as they are: this only
 * keeps the on-demand catalogue from offering what they would refuse.
 */
import { missionToolRules } from './agent.js';
import { mcpToolDenied } from './approval-rules.js';
import { loadMcpCatalog } from './remote-mcp/catalog.js';

/** The server's key in every MCP config Timon writes, hence the `mcp__timon__…` of the rules. */
const TIMON_SERVER = 'timon';

export type TimonToolAccess = {
  /** Tools the agent's grants name one by one (`mcp__timon__<tool>`), in catalogue order, none of them refused. */
  readonly granted: readonly string[];
  /** Tools a refusal covers, by name, by server or as every MCP tool, in catalogue order. */
  readonly denied: readonly string[];
};

/** Throws when the agent's config cannot be read: the caller then opens nothing (fail closed). */
export async function timonToolAccess(missionId: string, agentName: string): Promise<TimonToolAccess> {
  const rules = missionToolRules(missionId, agentName);
  const { TOOLS } = await loadMcpCatalog();
  const names = TOOLS.map((tool) => tool.name);
  const denied = names.filter((name) => mcpToolDenied(rules.disallowed, TIMON_SERVER, name));
  const refused = new Set(denied);
  // A wildcard grant (`mcp__timon__*`) pre-approves calls; it does not ask for the whole catalogue up front.
  const named = new Set(rules.allowed.map((rule) => rule.trim()));
  const granted = names.filter((name) => !refused.has(name) && named.has(`mcp__${TIMON_SERVER}__${name}`));
  return { granted, denied };
}
