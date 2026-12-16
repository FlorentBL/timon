/**
 * The tools the `timon` MCP server lists for one mission served its core toolset (`bin/mcp-toolset.mjs`), kept by
 * the daemon so that the next server process of the same mission lists them again, in the same order.
 *
 * The server dies with its CLI (claude's idle reap, a new codex process per turn) while the conversation goes on,
 * and the history names the tools `tool_get` opened: a new process that started again from the core would leave
 * the model calling a tool no longer listed. The server runs in the mission's sandbox and cannot write under the
 * Timon home, so it hands its list to `PUT /api/missions/:id/mcp-toolset` at each opening and reads it back from
 * `GET` when it starts. Each mission has its own list: a new mission starts from the core.
 */
import { z } from 'zod';
import { dbApi } from './db.js';
import { timonToolAccess } from './mcp-tool-access.js';
import { loadMcpCatalog } from './remote-mcp/catalog.js';

/** Room for the catalogue to grow (about 160 tools), far below anything that weighs on the database. */
export const MAX_TOOLSET_NAMES = 512;

const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/;

export const McpToolsetBodySchema = z.object({
  names: z.array(z.string().regex(TOOL_NAME)).max(MAX_TOOLSET_NAMES),
}).strict();

/** `names` lists the first offending tools, for the webview's message. */
export type McpToolsetRefusal =
  | { code: 'duplicate_tool'; message: string }
  | { code: 'unknown_tool' | 'tool_denied'; message: string; names: string };

/** The list a mission's server last wrote, null when it never opened a tool (the server then starts from its core). */
export function readMissionToolset(missionId: string): string[] | null {
  return dbApi.getMissionMcpToolset(missionId);
}

/**
 * Stores the list after checking it against the catalogue and the agent's red list, so that what the next process
 * replays only names tools it could have opened. Order is kept as given: it is the order the model was shown.
 * Throws when the agent's rules cannot be read; the caller answers 500 and stores nothing.
 */
export async function writeMissionToolset(missionId: string, agentName: string, names: readonly string[]): Promise<McpToolsetRefusal | null> {
  if (new Set(names).size !== names.length) return { code: 'duplicate_tool', message: 'each tool is named once' };
  const { TOOLS } = await loadMcpCatalog();
  const known = new Set(TOOLS.map((tool) => tool.name));
  const unknown = names.filter((name) => !known.has(name));
  if (unknown.length) {
    const listed = unknown.slice(0, 5).join(', ');
    return { code: 'unknown_tool', message: `not a tool of the timon server: ${listed}`, names: listed };
  }
  const { denied } = await timonToolAccess(missionId, agentName);
  const refused = new Set(denied);
  const blocked = names.filter((name) => refused.has(name));
  if (blocked.length) {
    const listed = blocked.slice(0, 5).join(', ');
    return { code: 'tool_denied', message: `not allowed for this agent: ${listed}`, names: listed };
  }
  dbApi.setMissionMcpToolset(missionId, names);
  return null;
}
