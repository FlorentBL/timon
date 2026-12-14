// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * Building and checking the account-consumption gauge (`Dialect.accountUsage`).
 *
 * Every probe re-derived the same four rules: `utilization` is a PERCENTAGE in
 * [0, 100] and not a 0..1 ratio, `resets_at` is an ISO-8601 instant, a window
 * the provider does not report is `null`, and "unknown" is `null` for the whole
 * answer — never a zero, which the UI would draw as an empty gauge. These
 * helpers make the right shape the easy one.
 */
import type { AccountUsage, UsageWindow } from './types.js';
type Instant = Date | string | number;
/**
 * One window of the quota. `usedPercent` is already a percentage; `resetsAt` is
 * a `Date`, an ISO string, or epoch MILLISECONDS (multiply epoch seconds first).
 * `null` when either does not hold — a window the provider could not state, to
 * be left out rather than invented.
 */
export declare function usageWindow(usedPercent: number, resetsAt: Instant): UsageWindow | null;
/** `used / limit` as a percentage clamped to [0, 100]; `null` without a usable limit. */
export declare function percentOf(used: number, limit: number): number | null;
/** The answer of `accountUsage`. `windows` keys are the provider's own words
 *  (`five_hour`, `weekly`…); a window that is `null` is shown as unavailable. */
export declare function accountUsage(windows: Record<string, UsageWindow | null>, extra?: AccountUsage['extra']): AccountUsage;
/**
 * What is wrong with a gauge, as readable sentences; empty = well-formed.
 * Used by the conformance suite, and cheap enough for a provider to assert on in
 * its own tests.
 */
export declare function accountUsageProblems(usage: unknown): string[];
export {};
