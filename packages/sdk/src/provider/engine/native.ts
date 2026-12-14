// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * The adapter from a NATIVE `ProviderDefinition` — what a plugin registers with
 * `ctx.provider.registerProvider` — to the `Dialect` the registry and the runner
 * already speak. It is `fromLegacy` read the other way round, and for the same
 * reason: the runner is not touched, so
 * everything downstream — profiles, the catalogue, the dispatcher, the reaper —
 * sees a dialect and stays as it was.
 *
 * Mapping, the inverse of `fromLegacy`:
 *   - `remote` transport                  → `RemoteDialect`;
 *   - `stdio-persistent` + `driver` codec → `persistentProcess`, `openSession`;
 *   - `stdio-persistent` + `lines` codec  → `persistentProcess`, `parseLine`…;
 *   - `process-per-turn` + `lines`        → one process per turn;
 *   - `launch`                            → `buildSpawn`;
 *   - the process's pipes are `SessionStdio`, so `writeUserInput(proc)` of the
 *     dialect hands the codec `{ stdin, stdout }` and never the `ChildProcess`.
 *
 * A definition is checked (`definitionProblems`) BEFORE it is adapted; the
 * adapter assumes a coherent one.
 */
import type { AnyDialect } from '../types.js';
import type { NativeProviderDefinition } from './definition.js';
export declare function dialectFromDefinition(def: NativeProviderDefinition): AnyDialect;
