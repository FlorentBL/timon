// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/** A token near expiry is already unusable by the time the request leaves. */
export declare const EXPIRY_MARGIN_MS: number;
export declare function isExpired(expiresAt: number | null, now?: number): boolean;
/** Epoch milliseconds from RFC3339 or numeric expiry values. */
export declare function expiryMs(value: unknown): number | null;
/** Local HH:MM for an error a human can correlate with the CLI session. */
export declare function hhmm(at: number): string;
/**
 * Atomically replaces `path` with `data`. Returns false without writing while
 * the CLI lock is held; callers can still use the fresh in-memory token.
 */
export declare function writeStoreAtomically(path: string, data: unknown, lockPath?: string): boolean;
/**
 * Serializes refreshes for one provider so a second caller waits for the token
 * rotation already in flight.
 */
export declare function serializeRefresh<T>(slot: {
    current: Promise<T> | null;
}, run: () => Promise<T>): Promise<T>;
export type RefreshedToken = {
    accessToken: string;
    /** Only present when the provider rotated the token. */
    refreshToken?: string;
    /** Epoch milliseconds computed from `expires_in`. */
    expiresAt: number;
    /** Epoch milliseconds when the provider reports refresh-token expiry. */
    refreshTokenExpiresAt?: number;
};
/**
 * Standard OAuth 2 refresh-token exchange using a form-encoded body.
 *
 * Error bodies are truncated but retained because `invalid_grant` tells the
 * user that signing in through the CLI again is required.
 */
export declare function exchangeRefreshToken(opts: {
    tokenEndpoint: string;
    refreshToken: string;
    clientId: string;
    scope?: string;
    encoding?: 'form' | 'json';
    headers?: Record<string, string>;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    now?: () => number;
}): Promise<RefreshedToken>;
