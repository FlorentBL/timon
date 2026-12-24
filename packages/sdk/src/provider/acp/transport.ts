// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * Agent Client Protocol transport: JSON-RPC 2.0 over an agent's stdio, TIMON
 * being the CLIENT.
 *
 * This layer knows the wire and nothing else. It owns request/response
 * correlation, the requests the AGENT sends us (permission asks, and the
 * `fs/*` / `terminal/*` it may not use), timeouts and the process's death. It
 * knows nothing about opencode or Hermes and never maps a vendor's quirks:
 * that is the dialect's job, one level up (cf. `SessionDriver`).
 *
 * Two ways in, one class:
 *   - `AcpTransport.spawn(...)` starts the agent itself (probes, tools);
 *   - `new AcpTransport({ io })` speaks over pipes somebody else owns — the
 *     runner's process, or a `PassThrough` pair in a test. `stop()` then only
 *     lets go: killing that process is not this class's business.
 *
 * Wire facts, all observed on opencode 1.18.33 and hermes-agent 0.21.0:
 * newline-delimited JSON, one message per line; a turn ends with the reply to
 * OUR `session/prompt` (`stopReason` + `usage`), never with a notification;
 * `session/cancel` is a notification whose effect is a `cancelled` reply to
 * the pending prompt.
 *
 * Hardening, because the peer is a third-party program: a line that is not
 * JSON is dropped and counted, never thrown; one message cannot grow the
 * buffer without bound; a callback that throws cannot kill the read loop;
 * pending requests can never outlive the process.
 */
/// <reference types="node" preserve="true" />
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import type { RPC_INVALID_PARAMS, RPC_METHOD_NOT_FOUND, AcpMcpServer, AcpMcpServerHttp, AcpRecord, AcpSessionMcpServer, AcpUsage } from './wire.js';
export type { RPC_INVALID_PARAMS, RPC_METHOD_NOT_FOUND };
export type { AcpMcpServer, AcpMcpServerHttp, AcpRecord, AcpSessionMcpServer, AcpUsage };
export type AcpTransportErrorKind = 
/** The process could not start. */
'spawn'
/** The process exited or its stdout ended. */
 | 'exited'
/** We stopped the transport ourselves. */
 | 'closed'
/** No reply within the request's time budget. */
 | 'timeout'
/** The agent answered something the protocol does not allow. */
 | 'protocol';
export declare class AcpTransportError extends Error {
    readonly kind: AcpTransportErrorKind;
    constructor(kind: AcpTransportErrorKind, message: string);
}
/** The agent answered a request with a JSON-RPC error object. */
export declare class AcpRpcError extends Error {
    readonly code: number;
    readonly data?: unknown | undefined;
    constructor(code: number, message: string, data?: unknown | undefined);
}
export type AcpContentBlock = {
    type: 'text';
    text: string;
} | {
    type: 'image';
    data: string;
    mimeType: string;
} | ({
    type: string;
} & AcpRecord);
export type AcpPromptResult = {
    /** The agent's own word (`end_turn`, `cancelled`, `max_tokens`, …). */
    stopReason: string;
    usage: AcpUsage | null;
};
export type AcpPermissionOption = {
    optionId: string;
    name: string;
    /** `allow_once`, `allow_always`, `reject_once`, `reject_always` — left open. */
    kind: string;
};
export type AcpPermissionRequest = {
    sessionId: string;
    /** The `toolCall` object as sent: `toolCallId`, `title`, `kind`, `rawInput`… */
    toolCall: AcpRecord;
    options: AcpPermissionOption[];
};
export type AcpPermissionResponse = {
    outcome: 'selected';
    optionId: string;
} | {
    outcome: 'cancelled';
};
/** `signal` aborts when the turn is cancelled or the transport dies: a handler
 *  waiting on a human should stop waiting. Whatever it returns after that is
 *  discarded, the agent has been answered already. */
export type AcpPermissionHandler = (req: AcpPermissionRequest, signal: AbortSignal) => Promise<AcpPermissionResponse>;
/** Cf. `AcpTransportOptions.onExtensionRequest`. */
export type AcpExtensionRequestHandler = (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>;
export type AcpSpawnFn = (name: string, args: string[], opts: SpawnOptions) => ChildProcess;
export type AcpCloseInfo = {
    /** Why the transport stopped being usable. */
    reason: 'exited' | 'closed' | 'error';
    exitCode: number | null;
    signal: NodeJS.Signals | null;
};
export type AcpTransportOptions = {
    io: {
        stdin: Writable;
        stdout: Readable;
    };
    /** Every `session/update` notification, params as sent. */
    onSessionUpdate?: (params: AcpRecord) => void;
    /** Answers `session/request_permission`. Absent, throwing or rejecting =
     *  `cancelled`: an agent is never left hanging on us. */
    onPermissionRequest?: AcpPermissionHandler;
    /** Requests of the agent's own the provider handles (`AcpAgentSpec.extensionRequests`): any other
     *  method still gets "method not found". */
    extensionMethods?: ReadonlySet<string>;
    /** Answers one of `extensionMethods`: the value is the `result`, a throw a generic error. `signal`
     *  aborts when the turn is cancelled or the transport dies. */
    onExtensionRequest?: AcpExtensionRequestHandler;
    /** Default budget of a request, ms. Default 30 000. */
    requestTimeoutMs?: number;
    /** Budget of `session/prompt`, ms. Default none: a turn legitimately runs for
     *  minutes, and the runner has its own hung-turn watchdog. */
    promptTimeoutMs?: number;
    /** One message larger than this is dropped. Default 16 MiB. */
    maxLineBytes?: number;
    /** Version reported in `clientInfo` by `initialize`. */
    clientVersion?: string;
};
export type AcpSpawnOptions = Omit<AcpTransportOptions, 'io'> & {
    command: string;
    args?: string[];
    cwd: string;
    /** The COMPLETE environment, passed verbatim (the host adapter's contract). */
    env?: NodeJS.ProcessEnv;
    /** How the process starts: the daemon's host adapter in production,
     *  anything in a test. Required, so this module reaches
     *  nothing of the daemon and can be handed to a provider plugin as it is. */
    spawn: AcpSpawnFn;
    /** SIGTERM → SIGKILL delay of `stop()`, ms. Default 3 000. */
    killGraceMs?: number;
    /** How much stderr is kept, bytes (the tail). Default 8 KiB. */
    stderrMaxBytes?: number;
};
export declare class AcpTransport {
    /** Non-JSON or oversized lines dropped so far. A quiet agent has 0; a rising
     *  count is the first symptom of a wrong binary or a chatty banner. */
    ignoredLines: number;
    /** Replies nobody was waiting for (late after a timeout, or unknown id). */
    unmatchedResponses: number;
    /** Notifications other than `session/update`, requests we could not honour. */
    unhandledMessages: number;
    /** Callbacks that threw. Swallowed on purpose, counted so a test can see. */
    callbackErrors: number;
    /** Resolves once, when the transport can no longer carry a request. */
    readonly closed: Promise<AcpCloseInfo>;
    constructor(opts: AcpTransportOptions);
    /** Starts the agent through the host adapter and speaks to it. */
    static spawn(opts: AcpSpawnOptions): AcpTransport;
    /** The last `stderrMaxBytes` of the agent's stderr, secrets masked. The
     *  transport itself never logs it: whoever prints it takes that decision. */
    stderrTail(): string;
    get alive(): boolean;
    /** An option id the agent did not offer is not an answer to its question. */
    /**
     * One request, one reply. Rejects with `AcpRpcError` when the agent answers
     * an error, `AcpTransportError` when it cannot answer (died, timed out,
     * transport stopped). `timeoutMs: 0` means no budget.
     */
    request(method: string, params: unknown, timeoutMs?: number): Promise<unknown>;
    /** A JSON-RPC notification: no id, no answer. */
    notify(method: string, params: unknown): void;
    /** Handshake. Advertises NO client capability (no fs, no terminal): the
     *  agent works with its own tools and never asks us for either. */
    initialize(): Promise<AcpRecord>;
    /** Answers an `auth_required` with one of the methods the agent announced. The agent decides what it does
     *  (Cursor's `cursor_login` reuses the CLI's own sign-in); the call carries the method id and nothing else. */
    authenticate(methodId: string, timeoutMs?: number): Promise<void>;
    /** Full `session/new` result (`configOptions`, `models`, `modes`… stay the
     *  dialect's to read) with the session id checked. */
    newSession(params: {
        cwd: string;
        mcpServers: AcpSessionMcpServer[];
    }): Promise<{
        sessionId: string;
        result: AcpRecord;
    }>;
    /** Reopens a session; the agent may replay its history as `session/update`s
     *  before replying (Hermes does, even for `resume`) — the caller decides what
     *  to do with them. `null` results (allowed by the spec) become `{}`. */
    loadSession(params: {
        sessionId: string;
        cwd: string;
        mcpServers: AcpSessionMcpServer[];
    }): Promise<AcpRecord>;
    resumeSession(params: {
        sessionId: string;
        cwd: string;
        mcpServers: AcpSessionMcpServer[];
    }): Promise<AcpRecord>;
    /** One turn: resolves with the reply to `session/prompt`, which IS the end of
     *  the turn. Rejects if the agent dies first. */
    prompt(sessionId: string, prompt: AcpContentBlock[], timeoutMs?: number): Promise<AcpPromptResult>;
    /**
     * Asks the agent to stop the running turn (a notification: the effect is the
     * prompt's own reply, `stopReason: 'cancelled'`). Permission asks still
     * waiting on us are answered `cancelled` right now, as the protocol requires,
     * and their handlers are told to stop waiting.
     */
    cancel(sessionId: string): void;
    /** Live model switch (`session/set_model`); opencode and Hermes both take it.
     *  Never during a turn — the caller's rule. */
    setModel(sessionId: string, modelId: string): Promise<void>;
    /** Switches the session to one of the modes it announced (`session/set_mode`).
     *  Never during a turn. */
    setMode(sessionId: string, modeId: string): Promise<void>;
    /** Sets one of the session's config options (`session/set_config_option`) and
     *  returns the options as they stand afterwards — which, for opencode, differ
     *  per model: the thinking levels follow the model. Never during a turn. */
    setConfigOption(sessionId: string, configId: string, value: string): Promise<AcpRecord>;
    /** Ends a session and lets the agent drop it (`session/close`), for an agent that
     *  announced `sessionCapabilities.close`. Never during a turn. */
    closeSession(sessionId: string, timeoutMs?: number): Promise<void>;
    /** Fails once both halves (stream ended, process exited) are known, or
     *  shortly after the first when the other never comes. */
    /** Lets go: rejects what is pending, stops listening. Never touches the
     *  process. For a transport over pipes somebody else owns. */
    dispose(): void;
    /**
     * `dispose()`, then — when this transport started the process — SIGTERM, and
     * SIGKILL after `killGraceMs`. Control comes back after at most twice that
     * delay even if the process refuses to die.
     */
    stop(): Promise<void>;
}
