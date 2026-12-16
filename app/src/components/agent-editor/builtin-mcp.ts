/**
 * The MCP servers the agent editor lists as registered by Timon itself.
 *
 * They mirror `INJECTED_MCP_SERVERS` (orchestrator/src/injected-mcp.ts).
 * `/api/ui/mcp` hides them, so without this row the MCP tab read as if
 * `timon` could not be granted (TIM-0102).
 *
 * A server that belongs to a module outside the product's own face names it
 * in `module`, and only shows while the capabilities say that module runs:
 * the code index is a tool of its own, not part of Timon, and must not be
 * named on an install where it is off.
 */

import { isModuleExplicitlyOn, type Capabilities } from '@/lib/capabilities';

export type BuiltinMcpServer = { key: string; hintKey: string; module?: string };

const BUILTIN_MCP_SERVERS: readonly BuiltinMcpServer[] = [
  { key: 'timon', hintKey: 'editPage.mcpBuiltinTimon' },
  { key: 'timon_ask', hintKey: 'editPage.mcpBuiltinAsk' },
  { key: 'timon-browser', hintKey: 'editPage.mcpBuiltinBrowser' },
  { key: 'grepai', hintKey: 'editPage.mcpBuiltinGrepai', module: '@timon/grepai' },
];

/** The built-in servers to list, given the modules that run. */
export function builtinMcpServers(caps: Capabilities | null): BuiltinMcpServer[] {
  return BUILTIN_MCP_SERVERS.filter((s) => !s.module || isModuleExplicitlyOn(caps, s.module));
}
