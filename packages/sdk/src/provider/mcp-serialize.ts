// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * Declaring MCP servers to a CLI. Each CLI has its own file format for the same
 * list — claude (and copilot) a JSON blob passed on the command line, codex and
 * grok a TOML table written into the mission's config, an ACP agent the
 * `mcpServers` of `session/new` — and getting one wrong costs the agent its
 * tools without a visible error.
 *
 * These are PURE: they take the list already resolved (an OAuth server turned
 * into the daemon's relay, the key decided) and write text. Looking servers up and refreshing
 * their tokens is the daemon's, because only it holds them; a provider asks the
 * daemon for the list and serializes it here, so what a plugin writes for its
 * CLI and what the product writes for its own are one code path.
 */
import type { AcpMcpServer, AcpSessionMcpServer } from './acp/wire.js';
export type McpLaunchStdio = {
    readonly type: 'stdio';
    /** The key the CLI knows the server by (`mcp__<key>__<tool>`). */
    readonly name: string;
    readonly command: string;
    readonly args: readonly string[];
    readonly env: Readonly<Record<string, string>>;
};
export type McpLaunchHttp = {
    readonly type: 'http';
    readonly name: string;
    readonly url: string;
    /** Final headers. An OAuth server is the daemon's relay here: its relay token, never the bearer. */
    readonly headers: Readonly<Record<string, string>>;
};
export type McpLaunchServer = McpLaunchStdio | McpLaunchHttp;
/** `{ mcpServers: { <name>: … } }` as claude's `--mcp-config` and copilot's
 *  `--additional-mcp-config` read it. `null` when there is nothing to declare. */
export declare function serializeMcpJson(servers: readonly McpLaunchServer[]): string | null;
/**
 * `[mcp_servers.*]` blocks for a codex `config.toml`. Every block carries
 * `default_tools_approval_mode`: without it codex ≥ 0.147 cancels MCP tool calls
 * in `exec` mode for lack of an approval channel (`CODEX_MCP_APPROVAL_TOML`).
 * It is written BEFORE any sub-table, since in TOML a key after a `[header]`
 * belongs to that table.
 */
export type CodexMcpTomlOptions = {
    /**
     * The variables of codex's own environment to hand on to a stdio server (`env_vars`), by name: codex does
     * not let its MCP servers inherit its environment, so a server that needs the mission's token has to be
     * told which variable to ask for. The NAME is written, never a value. Every stdio server also asks for
     * the package cache variables (`PACKAGE_CACHE_ENV_NAMES`), which a fenced mission's CLI carries: an
     * `npx -y` server cannot write the user's cache under the fence. codex skips a name its environment
     * lacks (checked on codex 0.167), so an unfenced mission is unchanged.
     */
    readonly forward?: (server: McpLaunchServer) => readonly string[];
};
export declare function serializeCodexMcpToml(servers: readonly McpLaunchServer[], options?: CodexMcpTomlOptions): string | null;
/**
 * The same for a grok `config.toml`, whose vocabulary differs from codex's on
 * three points checked against the CLI: each server carries `enabled = true`,
 * HTTP headers live in a `[mcp_servers.<x>.headers]` sub-table, and there is no
 * approval key (grok does not cancel MCP calls for lack of a channel).
 */
export declare function serializeGrokMcpToml(servers: readonly McpLaunchServer[]): string | null;
/** `env` as the `[{ name, value }]` pairs ACP wants. */
export declare function mcpEnvPairs(env: Readonly<Record<string, string>> | undefined): Array<{
    name: string;
    value: string;
}>;
export type AcpMcpOptions = {
    /**
     * The agent announced `agentCapabilities.mcpCapabilities.http` at `initialize`: the HTTP servers are
     * declared too (`McpServerHttp`, checked on opencode 1.19). Absent or false = stdio only, since an
     * HTTP entry handed to an agent that does not take it fails the whole `session/new`.
     */
    readonly http?: boolean;
};
/**
 * The servers of `session/new.mcpServers`: the stdio ones, and the HTTP ones when `options.http` says
 * the agent takes them. A server left out is returned in `skipped`, by name.
 */
export declare function serializeAcpMcpServers(servers: readonly McpLaunchServer[]): {
    servers: AcpMcpServer[];
    skipped: string[];
};
export declare function serializeAcpMcpServers(servers: readonly McpLaunchServer[], options: AcpMcpOptions): {
    servers: AcpSessionMcpServer[];
    skipped: string[];
};
