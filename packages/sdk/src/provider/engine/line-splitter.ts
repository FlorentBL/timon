// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * Newline-delimited reader for a backend's stdout, with a ceiling on how much
 * of an unfinished line it keeps. A tool dumping a huge blob without a '\n'
 * would otherwise grow the buffer until the daemon runs out of heap, taking
 * every live mission with it. A line past the cap is dropped whole, up to its
 * terminating newline, and `onOverflow` fires once for it.
 */
/** Same ceiling as the ACP transport: far above any real stream-json line
 *  (a base64 screenshot is a few MiB), far below a heap-killing one. */
export const DEFAULT_MAX_LINE_CHARS = 16 * 1024 * 1024;
export type LineSplitterOptions = {
    maxLineChars?: number;
    onOverflow?: () => void;
};
export declare function createLineSplitter(onLine: (line: string) => void, opts?: LineSplitterOptions): (chunk: string) => void;
