// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * ACP `session/update` → Timon's normalized vocabulary (the stream-json one:
 * `system:init`, `assistant`, `assistant_delta`, `user`, `result`).
 *
 * Pure mapping, no I/O: the driver feeds it `AcpTransport.onSessionUpdate`
 * params and the turn's `session/prompt` reply, and emits what comes out. It
 * speaks the vocabulary `streamJsonSpans` already understands, so tool spans
 * and the turn span come for free (`acpSpans` is that same function).
 *
 * What is stateful, and why the mapper is a per-session object:
 *  - `agent_thought_chunk`: an agent sends ~165 per turn (Hermes). They fold
 *    into ONE `{type:'thinking'}` block, emitted when something else happens.
 *    Persisting each fragment would blow up the events table; the UI already
 *    joins thinking blocks.
 *  - `agent_message_chunk`: streamed as ephemeral deltas, and the assembled text
 *    is persisted once as an `assistant` message (deltas are never stored).
 *  - `tool_call` / `tool_call_update`: an agent opens a call with an empty
 *    `rawInput` (opencode) and fills it in on the next update. The `tool_use`
 *    is held until it carries its input, so the span does not record `{}`.
 *    Kimi Code streams the arguments first, already `in_progress`, as the
 *    text of the call's `content`, and sends `rawInput` only once they are
 *    whole: the hold lasts as long as the call runs without input.
 *  - `usage_update.cost` is cumulative for the session; a turn's cost is the
 *    difference to its start.
 *
 * Never throws: an unexpected payload yields `[]`. A missing line is a gap in
 * the transcript, an exception here kills the stream handler.
 */
import type { NormalizedEvent } from '../types.js';
import type { AcpRecord, AcpUsage } from './wire.js';
/** Kind of an update (`agent_message_chunk`, …), null when the params are not
 *  a `session/update` payload. The driver uses it to recognise the history an
 *  agent replays on `session/load` (`user_message_chunk` and message chunks
 *  before the first prompt) without knowing the vocabulary. */
export declare function acpUpdateKind(params: unknown): string | null;
/** The session a `session/update` belongs to. */
export declare function acpUpdateSessionId(params: unknown): string | null;
/** The `system:init` line every dialect opens a session with; `sessionId` is
 *  what gets persisted and passed back on resume. */
export declare function acpInitEvent(sessionId: string, backend?: string): NormalizedEvent;
/** Same contract as the other dialects' `extractSessionId`. */
export declare function extractAcpSessionId(ev: NormalizedEvent): string | null;
/** Display name of a call. `execute` with a `command` is a shell call: the
 *  chat and `humanize-tool` know it as `Bash`. Anything else keeps the agent's
 *  own words. */
export declare function toolName(t: {
    kind: string | null;
    title: string | null;
    rawInput: unknown;
}): string;
export type AcpTurnOutcome = {
    /** Reply of `session/prompt`. Absent = the agent gave none: a success is
     *  synthesized, the turn must end in one `result` either way. */
    stopReason?: string | null;
    usage?: AcpUsage | null;
    /** The turn failed (process died, request rejected). Wins over `stopReason`. */
    error?: string | null;
};
export type AcpEventMapperOptions = {
    /** When set, updates of any other session are ignored. */
    sessionId?: string;
    /** Recorded in `system:init` and nothing else. */
    backend?: string;
};
export declare class AcpEventMapper {
    constructor(opts?: AcpEventMapperOptions);
    /** Start of a turn: clears what belongs to one turn and pins the cost base.
     *  Calling it is optional for a first turn, required between turns. */
    beginTurn(): void;
    /** Same signature as `AcpTransport.onSessionUpdate`'s params. */
    update(params: AcpRecord): NormalizedEvent[];
    /**
     * What the turn already announced of the call `id` (`tool_call` and its updates): an agent may ask permission
     * for it naming nothing but its id (Mistral Vibe does), and the card must still say which tool and with what.
     * Kimi Code asks before it sends the call's `rawInput`: the arguments it streamed stand in for it.
     */
    knownCall(id: string | null): {
        title: string | null;
        kind: string | null;
        rawInput: unknown;
    } | null;
    /** End of turn: flushes what is buffered and emits the ONE `result`. A second
     *  call for the same turn returns `[]`. */
    finishTurn(outcome?: AcpTurnOutcome): NormalizedEvent[];
    /** Everything buffered, in the order it was said. */
    /** Fold an update's fields into the call. Absent fields change nothing: an
     *  update carries only what moved. */
    /** `tool_use` once the call is worth showing: it has its input, or it is over
     *  (completed, failed), or the turn is. A call that runs with no input yet is
     *  held: its arguments may still be streaming in (Kimi Code). */
    /** The plan is a todo list: the chat renders Claude's `TodoWrite` as one, so
     *  the plan takes that shape (call and immediate result, one instantaneous
     *  span). A plan re-sent unchanged is not re-emitted. */
}
