// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * The `SessionDriver` of an ACP agent: transport + event mapping, assembled
 * behind the session driver contract the runner speaks (`SessionDriver`).
 *
 * What lives here and nowhere else:
 *  - the handshake, and which way a stored session is reopened, decided by what
 *    THIS agent announced (`session/resume` when it can, else `session/load`,
 *    else a fresh session — never a failure for want of history);
 *  - the history an agent replays while reopening (Hermes does it even on
 *    `resume`): dropped until the call returns, or the transcript would show
 *    the old conversation again;
 *  - `session/request_permission` → `SessionHost.requestPermission` (the
 *    classifier and the Allow/Deny card), and the way back to the agent's own
 *    option ids;
 *  - the turn's time limits, which `session/prompt` does not have on the wire,
 *    and a cancellation that cannot leave the agent hanging.
 *
 * The driver never touches the process: the runner owns it and kills it.
 */
import type { ImageAttachment, SessionHost, SessionInfo, SessionDriver, SessionStdio, TurnOutcome } from '../types.js';
import type { AcpTransport, AcpSessionMcpServer, AcpRecord } from './transport.js';
import type { AcpSignIn } from './auth.js';
import type { AcpExtensionHandler } from './extensions.js';
/** JSON-RPC code ACP uses for "authenticate first". */
export declare const RPC_AUTH_REQUIRED = -32000;
export type AcpDriverOptions = {
    io: SessionStdio;
    host: SessionHost;
    cwd: string;
    /** ACP has no system prompt: it rides in front of the first message of a
     *  session that starts from scratch. */
    systemPrompt: string;
    /** Model to select after the session opens, or null for the agent's default. */
    model: string | null;
    /** Thinking level to select once the model is, or null/absent for the
     *  model's own default. */
    reasoningEffort?: string | null;
    /**
     * The agent's own session mode to select once the session opens, as the
     * provider's table maps the mission's `permission_mode`
     * (`AcpAgentSpec.sessionModes`). Selected only when the session announces it;
     * null/absent = the session keeps the mode the agent opened it in. A list is
     * an order of preference: the first id the session announces is selected.
     */
    sessionMode?: string | readonly string[] | null;
    /**
     * The same mapping as `sessionMode`, read again before every turn: a
     * permission mode changed mid-mission selects its agent mode before the next
     * prompt, in the same session and the same process. Absent = the mode chosen
     * at start holds for the whole session.
     */
    sessionModeNow?: () => string | readonly string[] | null;
    /** Told what the session's own modes stand at: once it opens, then after
     *  each switch `sessionModeNow` asked for. */
    onSessionModes?: (state: AcpSessionModeState) => void;
    /** Session to reopen, or null for a fresh one. */
    resumeSession: string | null;
    /** MCP servers of the session, resolved lazily: building them reads the
     *  user's configuration and may refresh a token. Called after `initialize`,
     *  with what the agent announced it takes (`AcpAgentMcp`). */
    mcpServers: (agent: AcpAgentMcp) => Promise<AcpSessionMcpServer[]>;
    /** This agent never asks (cf. `SessionCapabilities.permissionsByAgent`). */
    permissionsByAgent: boolean;
    /** Only for the messages and the init event: which profile this is. */
    profileId: string;
    /** What to tell a user whose agent wants a sign-in (the provider's own data). */
    signIn?: AcpSignIn;
    /**
     * The auth method to try once when `session/new` answers `auth_required` AND the agent announced it in
     * `initialize`. Never called ahead of time: a method may start a browser flow, and an agent already
     * signed in does not need it.
     */
    authenticateWith?: string;
    /**
     * The agent runs inside the mission fence: `authenticateWith` is then never tried. A sign-in method may
     * open a browser and wait for its redirect, which a fenced process cannot reach (no display, no keychain
     * bus): the wait would end only at its timeout, with the user's message unanswered meanwhile.
     */
    fenced?: () => boolean;
    /** The agent's own blocking requests the provider answers (`AcpAgentSpec.extensionRequests`). */
    extensionRequests?: Readonly<Record<string, AcpExtensionHandler>>;
    clientVersion?: string;
    requestTimeoutMs?: number;
    turnIdleTimeoutMs?: number;
    cancelGraceMs?: number;
    permissionWaitMs?: number;
    /** Called once, when the driver lets go of the pipes. */
    onClose?: () => void;
};
/** The MCP transports an agent announced at `initialize`, beyond stdio. */
export type AcpAgentMcp = {
    /** `agentCapabilities.mcpCapabilities.http`: an `McpServerHttp` may be declared to it. */
    readonly http: boolean;
};
/**
 * Read as announced, never assumed: an HTTP entry handed to an agent that does not take it fails the
 * whole `session/new`, not that server alone. opencode announces it; Hermes and agy announce no
 * `mcpCapabilities` at all, and are declared HTTP servers only because their provider affirms they
 * take them (`AcpAgentSpec.mcpHttp: 'always'`).
 */
export declare function announcedMcp(init: AcpRecord): AcpAgentMcp;
/** The model the session says it runs, in either shape an agent uses. */
export declare function currentModel(result: AcpRecord): string | null;
/** Id of the session's model config option, null when the agent has none
 *  (Hermes: `session/set_model` is its only way). */
export declare function modelConfigId(result: AcpRecord): string | null;
/** The session modes an agent announced, in either shape: `modes` (applied
 *  through `session/set_mode`) or a `mode` config option. `null` = none. */
export type AnnouncedModes = {
    readonly current: string | null;
    readonly ids: readonly string[];
    /** `modes` listed them: `session/set_mode` is the way. */
    readonly setMode: boolean;
    /** Id of the `mode` config option, when the agent has one. */
    readonly configId: string | null;
};
export declare function announcedModes(result: AcpRecord): AnnouncedModes | null;
/** Where the session's own modes stand, as `AcpDriverOptions.onSessionModes` reports it. */
export type AcpSessionModeState = {
    /** The ids the agent announced; empty = it announced none, and no level reaches it. */
    readonly announced: readonly string[];
    /** The mode the session runs, as far as it is known. */
    readonly current: string | null;
    /** The ids the mission's permission mode asked for, in order of preference; empty = none. */
    readonly requested: readonly string[];
    /** The session runs the mode `requested` selects (true when nothing was asked). */
    readonly applied: boolean;
};
/** Normalized event a driver emits when the session does not run the model or
 *  thinking level the mission asked for. Persisted: the chat says it. */
export declare const MODEL_NOT_APPLIED = "model_not_applied";
/**
 * The thinking levels the session offers for the model it runs now: its
 * `thought_level` config option (the category the protocol reserves for it),
 * without the agent's own "default". `null` = this model has none — opencode
 * leaves the option out for a model with no variants.
 */
export declare function thoughtLevels(result: AcpRecord): {
    id: string;
    levels: string[];
} | null;
export declare class AcpSessionDriver implements SessionDriver {
    /** The session's config options as they last stood (session/new, then each
     *  `session/set_config_option` reply): the way to select a model, and the
     *  thinking levels of the one running. */
    constructor(opts: AcpDriverOptions);
    get info(): SessionInfo | null;
    start(): Promise<SessionInfo>;
    /** Reopens a stored session. `null` = the agent cannot or will not, and the
     *  caller starts a fresh one: losing history must not lose the mission. */
    /** A reply without the options (an agent that answers `{}`) must not erase
     *  the way to select a model next time. */
    /**
     * Selects `model`: `session/set_model` first (Hermes), then the session's
     * `model` config option (opencode answers -32601 to `set_model`). Returns the
     * agent's reason when neither way took it. Never during a turn.
     */
    /**
     * Selects the session mode the provider mapped the mission's permission mode
     * to, when the session announced it. Fail-closed: a mode the agent did not
     * announce is never replaced by another one, and a refusal leaves the agent's
     * own mode (it still asks through the card). Returns the mode the session
     * runs, as far as it is known; null when the agent announced none.
     */
    /** After the model: a level belongs to the model that declares it, and the
     *  agent refuses one the model does not know. */
    prompt(text: string, images?: ImageAttachment[]): Promise<TurnOutcome>;
    cancel(): Promise<void>;
    /** Asks the agent to stop, and gives up waiting if it does not. */
    /** Restarts the silence timer. Paused while a card waits on a human: that is
     *  the user's time, not the agent's. */
    setModel(model: string): Promise<boolean>;
    /**
     * One of the agent's own blocking requests, answered by the provider's handler with the cards the
     * host lends. Like a permission card, the wait is the person's time (the silence timer pauses) and
     * has the same ceiling, after which the handler is told the agent stopped waiting.
     */
    /** What the request names wins; what it leaves out comes from the call the turn already announced. */
    /** The host's answer, or a denial: a host that rejects (headless, no card
     *  channel), a wait that outlasts the ceiling, a cancelled turn. In every
     *  case the agent is answered now rather than left blocked. */
    close(): void;
}
