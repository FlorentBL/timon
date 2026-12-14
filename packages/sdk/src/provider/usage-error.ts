// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * Idle "no CLI session" from an account-usage probe.
 *
 * Distinct from a transport failure: the probe exists, the operator simply
 * has not signed in. Callers must detect this by type or `code`, never by
 * comparing the English message.
 */
export const USAGE_NOT_SIGNED_IN = 'not_signed_in' as const;
export type UsageNotSignedInCode = typeof USAGE_NOT_SIGNED_IN;
export declare class UsageNotSignedInError extends Error {
    readonly code: UsageNotSignedInCode;
    constructor(message: string);
}
/**
 * By `code`, never by class: a provider shipped as a plugin carries its own copy
 * of this module, so an `instanceof` against the daemon's class would answer
 * "no" for an error the daemon is meant to recognise.
 */
export declare function isUsageNotSignedInError(error: unknown): error is UsageNotSignedInError;
