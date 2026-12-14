// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * The session of a backend with no process (`RemoteDialect`), as the runner
 * receives it.
 *
 * A process dialect resolves its credentials in `buildSpawn`, before anything
 * runs. A remote one has no spawn: its credentials are resolved when the
 * session starts, and the dialect's driver is only built once they are known.
 * Until then this stand-in answers for it, so the runner holds a driver from the
 * first instant, exactly as it does over a process's pipes — and a key that
 * cannot be produced fails `start()`, where the runner shows it in the thread.
 */
import type { RemoteResumeState, SessionDriver } from './types.js';
export declare function deferredDriver(open: () => Promise<SessionDriver>): SessionDriver;
/** The values of `env` a resume state must never carry: those whose name says
 *  credential, and every vault secret injected under `injected` names. */
export declare function credentialValues(env: Readonly<Record<string, string>>, injected?: readonly string[]): string[];
/**
 * The JSON the daemon persists for `RemoteSessionHost.saveResume`, once the
 * state is known to be a plain object, small enough, and free of the given
 * credentials. Throws a `TypeError` that names the rule, never the content: the
 * state may be exactly what must not reach a log.
 */
export declare function serializeResumeState(state: RemoteResumeState, credentials?: readonly string[]): string;
/** The persisted JSON, read back. Null when it is not an object any more (a
 *  hand-edited row): the mission is then treated as having left no state. */
export declare function parseResumeState(json: string): RemoteResumeState | null;
