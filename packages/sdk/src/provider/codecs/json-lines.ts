// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * Reading and writing one JSON value per line, the framing of every CLI codec
 * (stream-json, the JSONL of codex and copilot, JSON-RPC over stdio).
 *
 * The peer is a third-party program: a banner, a prompt, a half-written line or
 * a bare `null` are all ordinary stdout. None of them may throw into the stream
 * reader, which is why a provider's `parseLine` should start here.
 */
/** `JSON.parse` that never throws: `undefined` when the line is not JSON.
 *  (`null` is valid JSON, so it cannot stand for "not JSON".) */
export declare function parseJsonLine(line: string): unknown;
/** The line as a JSON object, or `null` for anything else: not JSON, a scalar,
 *  `null`, an array. What a codec dispatches on (`obj.type`) needs exactly this. */
export declare function parseJsonObjectLine(line: string): Record<string, unknown> | null;
/** One value, one line, newline-terminated: what goes to the CLI's stdin. */
export declare function encodeJsonLine(value: unknown): string;
