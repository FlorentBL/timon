// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * The adapter from what the runner already holds — a `Backend`, which is a
 * `Dialect` bound to its profile — to a `ProviderDefinition`. Every dialect
 * written before the engine (the product's own, a plugin's of API ≤ 10, a
 * local profile's) goes through it unchanged: none of them is asked for a new
 * member, and an absent one keeps the value it had.
 *
 * Mapping:
 *   - `openRemoteSession`              → `remote` transport, `driver` codec;
 *   - `openSession`                    → `stdio-persistent`, `driver` codec;
 *   - `parseLine` + `writeUserInput`   → `lines` codec, on `stdio-persistent`
 *     or `process-per-turn` according to `persistentProcess`.
 *
 * A line-oriented `writeUserInput` is written against the `ChildProcess`, which
 * a provider never holds. The adapter is therefore built per LAUNCH and keeps
 * the process the daemon just spawned; the codec it exposes only takes pipes.
 */
/// <reference types="node" preserve="true" />
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Backend } from '../types.js';
import type { ProviderDefinition } from './definition.js';
export type LegacyLaunch = {
    /** The process the daemon spawned for this launch. Required by a
     *  line-oriented backend, absent for a remote one. */
    readonly proc?: ChildProcessWithoutNullStreams;
    /** Whether Timon's MCP servers can be handed to the backend
     *  (`backendCapabilities(name).timonMcp`). Default: yes, as before. */
    readonly timonMcp?: boolean;
};
export declare function fromLegacy(backend: Backend, launch?: LegacyLaunch): ProviderDefinition;
