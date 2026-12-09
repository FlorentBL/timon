// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * An ACP agent as DATA: a row a plugin writes (the official ACP provider plugin
 * carries opencode, Hermes and Pi this way): the command that puts the binary in ACP mode, whether the agent arbitrates its
 * own tool uses, and the few things only it knows. The protocol — transport,
 * session driver, event mapper, permissions through the card and the classifier —
 * is the daemon's, supplied through `ctx.provider.runtime.acp`.
 *
 *   const runtime = ctx.provider.runtime;
 *   ctx.provider.registerProvider(runtime.acp.defineProvider(ctx.provider, {
 *     id: 'cursor', args: ['acp'], binary: { names: ['cursor-agent', 'agent'] },
 *   }));
 *
 * What an agent's own quirks need beyond a row is a hook in ITS plugin, never a
 * branch here: the lifecycle and the identity of the lines stay shared. The Timon
 * MCP servers of the session come from `services.mcp`, so the identity travels as a reference the daemon swaps on the pipe.
 *
 * The driver is given pipes, never a process.
 */
import type { NativeProviderDefinition } from '../engine/definition.js';
import type { ProviderDeclarations, ProviderBinaryDeclaration } from '../provider-declarations.js';
import type { ProviderMcpOptions, ProviderMcpPlan } from '../provider-services.js';
import type { BuildSpawnOpts } from '../types.js';
import type { ModelsStrategy } from '../engine/definition.js';
import type { AcpConversation } from './conversation-transport.js';
import type { AcpSignIn } from './auth.js';
import type { AcpExtensionHandler } from './extensions.js';
import type { PermissionMode } from '../permission-models.js';
/** What a plugin writes for an ACP agent. */
export type AcpAgentSpec = {
    /** The id of the provider (and of the dialect): `cursor`, `opencode`. */
    readonly id: string;
    /** Arguments that put the binary in ACP mode: `['acp']` for a CLI whose subcommand speaks the protocol, `[]` for a binary that speaks it as launched. */
    readonly args: readonly string[];
    /** The binary, as for any provider (`ProviderDeclarations.binary`). */
    readonly binary: ProviderBinaryDeclaration;
    /**
     * The agent arbitrates its own tool uses and never sends `session/request_permission`
     * (opencode refuses a write outside its working directory without asking). Declared,
     * not guarded: Timon adds no check of its own. Default false — the safe side, since a
     * request that never comes costs nothing and a guard assumed away would.
     */
    readonly permissionsByAgent?: boolean;
    /** What to tell a user whose agent answers `auth_required`: the command its own CLI offers to sign in (a browser flow or a terminal wizard Timon cannot run for them). Nothing the agent wrote is echoed. */
    readonly signIn?: AcpSignIn;
    /**
     * The id of the auth method to try, once, when `session/new` answers `auth_required` and the agent announced
     * that id (`authMethods` of `initialize`): Cursor's `cursor_login` reuses the sign-in `cursor-agent login` stored.
     * Absent = never call `authenticate`. A refusal falls back to `signIn`'s sentence.
     */
    readonly authenticateWith?: string;
    /** Everything else the provider declares (credential folders, passthrough variables, accounts, one-shot…). Spans are always the stream-json ones. */
    readonly declares?: Omit<ProviderDeclarations, 'binary' | 'spans'>;
    /** The models the agent lists without a session of its own (its own strategy). Exclusive with `modelProbe`. */
    readonly models?: ModelsStrategy;
    /**
     * Ask the agent itself for its models (`session/new`; needs `services.binary`): which models
     * opencode or Hermes offer depends on the account and on what the user configured, so a list
     * written in the product is right for nobody. The probe leaves an EMPTY session in the agent's
     * own history — hence a 12 h cache and a start in Timon's home, not in a project.
     */
    readonly modelProbe?: 'session-new';
    /**
     * Environment for the agent's process, on top of the profile's. `spawn` is this launch: whether it
     * is a one-shot, whether its fence refuses Unix sockets (`unixSocketsDenied`), and so on.
     */
    env?(spawn: BuildSpawnOpts): Record<string, string>;
    /**
     * Arguments added after `args` for this launch, from what `spawn` says of it (its permission mode in
     * `spawn.cfg.permission_mode`, whether it is a one-shot…): a flag the agent only takes at start, such as
     * one that lifts its own sandbox under `bypassPermissions`. Never given to the model probe. A session's
     * permission mode is fixed at launch, so the flag holds for the whole process.
     */
    launchArgs?(spawn: BuildSpawnOpts): readonly string[];
    /**
     * Environment that confines the agent in a daemon one-shot (`BuildSpawnOpts.oneShot`: summary,
     * title, memory pass), on top of `env`. It is the only lever on an agent that decides its tool
     * uses alone (`permissionsByAgent`): the one-shot refuses every permission request, and such an
     * agent sends none, so a prompt injection in the summarised transcript would otherwise run its
     * tools. Never applied to a mission.
     */
    readonly oneShotEnv?: Readonly<Record<string, string>>;
    /**
     * Which of the agent's own session modes each Timon permission mode selects, by the ids the agent
     * announces in `session/new` (`modes.availableModes`, or a `mode` config option): `{ plan: 'plan',
     * default: 'default', acceptEdits: 'accept-edits' }`. The session switches to the mapped mode when
     * the agent announced it, through `session/set_mode` (or the config option). A permission mode left
     * out, a mode the agent did not announce, or no table at all: the session keeps the mode the agent
     * opened it in, and every request it does send still reaches the card and the classifier.
     *
     * A list of ids is an order of preference: the first one the session announces is selected
     * (`{ plan: ['plan', 'ask'] }`), for an agent whose versions name the same mode differently, or a
     * table that must hold any agent in whichever restrictive mode it has.
     */
    readonly sessionModes?: Readonly<Partial<Record<PermissionMode, string | readonly string[]>>>;
    /**
     * The agent's own blocking requests this provider answers, by method (`cursor/ask_question`): each handler
     * translates the request into a card the daemon lends (`cards.ask`, `cards.approvePlan`) and the answer into
     * the reply the agent expects. A method not listed keeps "method not found". The protocol's own methods
     * (`session/*`, `fs/*`, `terminal/*`, `initialize`, `authenticate`) are refused here.
     */
    readonly extensionRequests?: Readonly<Record<string, AcpExtensionHandler>>;
    /**
     * API 20 — when the agent is declared the session's HTTP MCP servers (ACP's `McpServerHttp`). `'announced'`, the
     * default: only once it announced `agentCapabilities.mcpCapabilities.http` at `initialize`, since an entry an agent
     * refuses fails the whole `session/new`; the daemon then never runs a stdio server behind its relay for this
     * provider, as it cannot know beforehand what the agent will announce. `'always'`: the provider affirms its agent
     * takes them whatever it announces (Hermes and agy announce nothing, yet connect), so they are always declared and
     * the daemon may hand it a stdio server with variables through its relay, the variables kept in the daemon.
     */
    readonly mcpHttp?: 'announced' | 'always';
    /**
     * Which catalogue Timon's own MCP servers list to the agent. `'full'`, the default: every tool with its whole
     * manual. `'compact'`: the same tools under the same names, with short descriptions and pared-down schemas, for
     * an agent that declares only a byte budget of tool schemas to its model and leaves the rest unreachable (agy
     * 1.5.25: about 57 KB for all servers together). Passed to `services.mcp` as `compactCatalog`.
     */
    readonly mcpCatalog?: 'full' | 'compact';
};
/** What the session needs: the MCP servers of the mission, and for a `'session-new'` model probe the declared program's pipes. */
export type AcpProviderServices = {
    mcp(spawn: BuildSpawnOpts, options?: ProviderMcpOptions): Promise<ProviderMcpPlan>;
    readonly binary?: {
        converse(name: string, args: readonly string[], options?: {
            readonly env?: Readonly<Record<string, string>>;
            readonly timeoutMs?: number;
        }): Promise<AcpConversation>;
    };
};
export declare function setAcpFenceSource(source: (missionId: string) => boolean): void;
export declare function defineProvider(services: AcpProviderServices, spec: AcpAgentSpec): NativeProviderDefinition;
