// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * The stream-json wire format (Anthropic's), shared by every CLI that speaks it:
 * the line that carries a user turn to stdin, and the partial text of a streamed
 * answer.
 */
import type { ImageAttachment, NormalizedEvent } from '../types.js';
/**
 * Wrap a user turn for claude's stream-json stdin. With no images the
 * content is a plain string (matches the old behaviour exactly); with
 * images it switches to the content-blocks array form that the
 * Anthropic Messages API expects — claude code accepts the same shape
 * over stream-json so multimodal turns work as user→agent.
 */
export declare function streamJsonUser(text: string, images?: ImageAttachment[]): string;
/**
 * Extracts the text of a `stream_event` line, or nothing.
 *
 * Shape checked against CLI 2.1.228:
 *   {"type":"stream_event","event":{"type":"content_block_delta","index":0,
 *    "delta":{"type":"text_delta","text":"…"}}}
 * The fragments are INCREMENTAL ("B" then "onjour ! …") → append mode.
 *
 * Reused by the grok dialect, whose CLI emits the SAME Anthropic wire format
 * on `--output-format streaming-messages-json`.
 *
 * v1 deliberately limited to the text of the answer: `thinking_delta` (we do not
 * stream the reasoning) and `input_json_delta` (arguments of a tool_use
 * being built, unreadable half-written) are ignored.
 */
export declare function partialTextDelta(obj: Record<string, unknown>): NormalizedEvent[];
