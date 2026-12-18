/**
 * Hooking the `timon-browser` MCP server onto the mission's native browser
 * profile.
 *
 * The container engine this module used to point `chrome-devtools-mcp` at is
 * gone (GH #127): the only browser an agent drives is the native one, through
 * `bin/browser-mcp.mjs`, which asks the daemon for the profile the mission
 * token is bound to.
 */
import { fileURLToPath } from 'node:url';
import { apiBaseUrl } from './api-url.js';

/** Key of the server in the MCP config. Deliberately DISTINCT from `chrome-devtools`:
 *  that name stays the user's (their own Chrome, their own server), Timon
 *  imposes nothing. If the built-in browser breaks after an update,
 *  the user therefore keeps a working `chrome-devtools` alongside. The
 *  tools are the same (`navigate_page`, `take_snapshot`…), under the prefix
 *  `mcp__timon-browser__*` (codex: `mcp__timon_browser__*`). */
export const CHROME_DEVTOOLS_MCP_KEY = 'timon-browser';

export type McpStdioEntry = { command: string; args: string[]; env?: Record<string, string> };

/**
 * `timon-browser` MCP entry for a mission, or `null`.
 *
 * A mission whose browser profile was resolved (`browser_profile_id` set,
 * even to `null` for "no browser") gets the server: even a disabled profile
 * overrides any user-scoped Chrome MCP, and the daemon derives the authorized
 * profile from the mission token, never from this config. Without a resolved
 * profile (a probe with no mission behind it), nothing is injected.
 */
export function chromeDevtoolsMcpEntry(
  ref: { browser_profile_id?: string | null } | null | undefined,
): McpStdioEntry | null {
  if (ref?.browser_profile_id === undefined) return null;
  return { command: process.execPath, args: [fileURLToPath(new URL('../bin/browser-mcp.mjs', import.meta.url))],
    env: { TIMON_ORCH_URL: apiBaseUrl(), ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      ...(process.env.TIMON_BROWSER_CLICK_TIMING === '1' ? { TIMON_BROWSER_CLICK_TIMING: '1' } : {}) } };
}
