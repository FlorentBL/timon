// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * The single entry the runner opens a mission's session through, whatever the
 * provider speaks: it looks at the definition's transport and codec, never at
 * a name. Three shapes today, one driver each:
 *   - lines over a process's pipes → `LineSessionDriver`;
 *   - a session protocol over a process's pipes → the provider's own driver;
 *   - a connection with no process → the provider's own driver.
 */
import type { RemoteSessionOpenArgs, SessionDriver, SessionOpenArgs } from '../types.js';
import type { ProviderDefinition } from './definition.js';
/** What the daemon hands the engine for a process it spawned. */
export type ProcessSessionArgs = Omit<SessionOpenArgs, 'profileId' | 'launch'> & {
    /** What the launch wrote ahead of any prompt (`SpawnResult.initialStdin`). Only
     *  a lines codec reads it; a protocol driver writes its own handshake. */
    readonly initialStdin?: string | null;
    /** Raw activity on stdout, parsed or not (lines codec). */
    onActivity?(): void;
    /** A stdout line past the ceiling was dropped (lines codec). */
    onOverflow?(): void;
    /** The lines codec threw on a line; it was dropped (lines codec). */
    onCodecError?(error: unknown, line: string): void;
};
export declare function openProcessSession(def: ProviderDefinition, args: ProcessSessionArgs): SessionDriver;
export declare function openRemoteSession(def: ProviderDefinition, args: Omit<RemoteSessionOpenArgs, 'profileId' | 'env' | 'launch'>): SessionDriver;
