// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * The few shapes of the Agent Client Protocol that cross a module boundary,
 * free of any I/O so a provider author can import them.
 */
export type AcpRecord = Record<string, unknown>;
/** Stdio MCP server as `session/new.mcpServers` wants it. `env` is a list of
 *  `{name,value}` pairs, not a map. */
export type AcpMcpServer = {
    name: string;
    command: string;
    args: string[];
    env: Array<{
        name: string;
        value: string;
    }>;
};
/** HTTP MCP server as `session/new.mcpServers` wants it (ACP `McpServerHttp`). Declared only to an
 *  agent that announced `agentCapabilities.mcpCapabilities.http` at `initialize`. `headers`, like
 *  `env`, is a list of `{name,value}` pairs. */
export type AcpMcpServerHttp = {
    type: 'http';
    name: string;
    url: string;
    headers: Array<{
        name: string;
        value: string;
    }>;
};
/** Any MCP server a session can be handed. */
export type AcpSessionMcpServer = AcpMcpServer | AcpMcpServerHttp;
export type AcpUsage = {
    inputTokens: number;
    outputTokens: number;
    thoughtTokens: number;
    cachedReadTokens: number;
};
/** JSON-RPC 2.0 reserved codes Timon emits. */
export const RPC_METHOD_NOT_FOUND = -32601;
export const RPC_INVALID_PARAMS = -32602;
export const RPC_INTERNAL_ERROR = -32603;
