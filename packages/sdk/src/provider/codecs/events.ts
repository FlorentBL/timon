// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * The vocabulary every provider writes its stream in, and the factories that
 * build it. The downstream of Timon (the events table, the bus, the chat, the
 * usage-limit detector) is structured on the stream-json vocabulary of Claude
 * Code; a CLI that speaks anything else rewrites its events into it, and these
 * functions are the one place that says what each event looks like.
 *
 *   system:init   — opens a turn and names the provider's session id;
 *   assistant     — text, thinking or a tool use;
 *   user          — a tool result;
 *   result        — closes the turn (`is_error`, `subtype`, usage, cost);
 *   provider_retry — the provider retries a request itself, the turn goes on;
 *   assistant_delta — ephemeral partial text, never persisted.
 */
import type { AssistantDeltaPayload, NormalizedEvent, ProviderRetryKind } from '../types.js';
export type TokenUsage = {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadInputTokens?: number;
};
/** Opens a turn. Exactly one per turn, and the only event
 *  `extractInitSessionId` reads. `backend` is the PROFILE's name, never the
 *  dialect's: a dialect shared by several profiles that wrote its own name would
 *  make the agent believe it is another model. */
export declare function systemInitEvent(init: {
    sessionId: string;
    backend?: string;
    model?: string;
    mcpServers?: unknown[];
    tools?: string[];
}): NormalizedEvent;
/** The assistant's answer (a whole block, not a partial: see `assistantDeltaEvent`). */
export declare function assistantTextEvent(text: string, id?: string): NormalizedEvent;
/** The model's reasoning, shown folded in the chat. */
export declare function assistantThinkingEvent(thinking: string, id?: string): NormalizedEvent;
/** A tool call. `id` pairs it with its `toolResultEvent` and keys its trace span. */
export declare function toolUseEvent(call: {
    id: string;
    name: string;
    input: unknown;
}): NormalizedEvent;
/** The outcome of a tool call, sent back to the model as a user message. */
export declare function toolResultEvent(result: {
    toolUseId: string;
    content: string;
    isError?: boolean;
}): NormalizedEvent;
/** Closes a turn that went well. The runner reads `usage` to tell a turn that
 *  worked from one that produced nothing. */
export declare function resultSuccessEvent(done?: {
    usage?: TokenUsage;
    totalCostUsd?: number;
}): NormalizedEvent;
/** Closes a turn that failed. `apiErrorStatus` is the HTTP status when the
 *  provider answered with one: the usage-limit detector reads 429 and 402 off it
 *  (see `rateLimitFromEvent`), so set it whenever you have it rather than
 *  leaving the text to be pattern-matched. */
export declare function resultErrorEvent(failure: {
    error: string;
    apiErrorStatus?: number;
    totalCostUsd?: number;
}): NormalizedEvent;
/** A fragment of the answer being written. `append` for increments (the
 *  default), `replace` when the CLI re-emits the whole text so far. */
export declare function assistantDeltaEvent(text: string, mode?: AssistantDeltaPayload['mode']): NormalizedEvent;
/** The kind of a provider retry, read off its HTTP status first, its words
 *  second. A status is a fact; the words are a fallback for CLIs that drop it. */
export declare function providerRetryKind(cause: string, status?: number | null): ProviderRetryKind;
/**
 * The provider is retrying a request on its own: the turn goes on. Emit it for
 * every attempt the CLI reports, and NEVER a `result` for one — a `result`
 * closes the turn, and the agent that asked would be told it failed while the
 * provider was still trying. `kind` defaults to what `providerRetryKind` reads
 * from the status and the cause.
 */
export declare function providerRetryEvent(retry: {
    attempt?: number | null;
    max?: number | null;
    cause: string;
    delayMs?: number | null;
    status?: number | null;
    kind?: ProviderRetryKind;
}): NormalizedEvent;
/**
 * `Dialect.extractSessionId` for the vocabulary above: the session id carried by
 * a `system:init`, and nothing else. An empty id is no id, and no other event may
 * invent one.
 */
export declare function extractInitSessionId(ev: NormalizedEvent): string | null;
