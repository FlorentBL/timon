// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * Does a dialect's declaration agree with what it provides?
 *
 * `assertDialectShape` (the registry) checks the SHAPE: required members present
 * and callable. This is the other half: a declared capability without the member
 * that serves it is a dialect that registers, launches a mission and dies at the
 * first event, far from the plugin that caused it. Each rule below names the
 * declaration, the missing piece and what to do — they are read by a plugin
 * author, in a log line or in the conformance suite.
 *
 * Pure, with no registry behind it: the daemon applies it at registration and
 * the SDK hands the same function to the author's own tests. It reads a
 * declaration, not a stream: what a dialect emits and in which order is the
 * conformance bench's (`lineProviderChecks`).
 */
/**
 * What is incoherent in `dialect`, as readable sentences; empty = coherent.
 * Takes `unknown` on purpose: a plugin written in JavaScript owes the type
 * system nothing, and this is the place that says so politely.
 */
export declare function dialectProblems(dialect: unknown): string[];
