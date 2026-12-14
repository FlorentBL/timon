// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * Does a provider definition agree with itself?
 *
 * The type system checks the SHAPE of a `ProviderDefinition`; this checks what a
 * type cannot say, and what a plugin written in JavaScript owes nobody: a
 * capability declared without the member that serves it. The failure it prevents
 * is a provider that registers, takes a mission, and dies at the first event,
 * far from the author. Each sentence names the declaration, the missing piece
 * and what to do — a plugin author reads them in a log line or in the
 * conformance suite.
 *
 * Takes `unknown` on purpose, and is pure: the daemon applies it at registration
 * (`ctx.provider.registerProvider`) and `runtime.check.definitionProblems` hands
 * the same function to the author's own tests.
 *
 * The rules mirror `dialectProblems`, which checks the older `Dialect` contract,
 * in the vocabulary of a definition (`session.resumable`, not `sessionResumable`).
 */
export declare function definitionProblems(definition: unknown): string[];
