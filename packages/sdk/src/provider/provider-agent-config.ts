// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * What a provider may read of the agent a mission runs for: the stable subset
 * of `AgentConfig` that dialects have actually used to build a launch, without the rest of the
 * agent record (hierarchy, delegation rights, avatar…), which no provider has
 * any business with and which changes with the product.
 *
 * `AgentConfig` is assignable to it: the daemon passes its own record as is.
 */
export type ProviderAgentConfig = {
    cwd?: string;
    /** Model the mission was resolved to (task override, role, agent default). */
    model?: string;
    /** Thinking level, or null for the model's default. */
    reasoningEffort?: string | null;
    permission_mode?: string;
    allowed_tools?: string[];
    disallowed_tools?: string[];
    /** TIMON-managed MCP server ids attached to the agent. */
    mcp_servers?: string[];
    /** External MCP ids the operator disabled for this agent. */
    excluded_mcp_servers?: string[];
    /** Hides every claude.ai account connector, whether or not Timon has discovered it. */
    no_account_connectors?: boolean;
    /** Project slug; absent when the agent runs outside any project. */
    project?: string;
    /** undefined inherits; null disables browsing; an id is an explicit assignment. */
    browser_profile_id?: string | null;
};
