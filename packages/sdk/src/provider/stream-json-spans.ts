// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * Span normaliser for the stream-json vocabulary.
 *
 * Shared by the `claude` and `grok` dialects: grok's
 * `--output-format streaming-messages-json` emits claude's exact event shapes
 * (`assistant` with `content[]`, `user` carrying `tool_result`, a final
 * `result`), and the raw `stream_event` lines are already reduced to text
 * deltas by each dialect's `parseLine` — deltas never reach this function.
 * So one normaliser, no per-dialect fork to keep in sync.
 *
 * What opens / closes what:
 *
 *   turn      opened by the first `assistant` of a turn, closed by `result`
 *             (usage, cost, stop reason). The turn is the parent of every
 *             other span of the same turn.
 *   tool      opened by a `tool_use` block (`id` = the backend's tool_use_id,
 *             so a line replayed on `--resume` hits `INSERT OR IGNORE` and
 *             changes nothing), closed by the `tool_result` carrying the same
 *             id — `error` when the block says `is_error`.
 *   thinking  instantaneous, from a `thinking` block or a
 *             `system/thinking_tokens` line; `output` carries the token count
 *             (reported, or estimated at four characters per token).
 *
 * `input` / `output` go through the vault redaction BEFORE truncation, on the
 * deserialised value (a secret spanning a JSON escape would slip past a
 * textual pass), then are cut to `state.maxBytes` — `events` keeps the full
 * payload, the span is an index, not a copy.
 *
 * The function never throws on an unexpected payload: a line it does not
 * understand yields `[]`. A trace that misses a span is a gap; a trace that
 * kills the stream handler is an incident.
 */
import type { NormalizedEvent, SpanOp, SpanState } from './types.js';
/** Appended when a payload was cut, so a reader knows the value is partial. */
export declare const TRUNCATION_MARK = "\u2026[truncated]";
/**
 * JSON of `value`, masked, bounded to `maxBytes` of UTF-8. The bound is on
 * the JSON text, not the structure: cutting a string mid-escape is fine for
 * an index nobody re-parses, and it keeps the cost linear in the payload.
 */
export declare function spanPayload(value: unknown, maxBytes: number): string | null;
/** Cf. `Dialect.spans`. Exported for the two dialects and the tests. */
export declare function streamJsonSpans(ev: NormalizedEvent, state: SpanState, eventId: number): SpanOp[];
