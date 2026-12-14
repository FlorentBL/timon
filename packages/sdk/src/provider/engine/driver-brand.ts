// Provider contract of `@timon-ai/sdk/provider` (MIT): the daemon's module of the same path, as
// types and the contract's constants. Functions and classes are declared, not implemented: their
// behaviour reaches a plugin through `ctx.provider.runtime`. A daemon test holds this copy equal to
// its original (`sdk-provider-mirror.test.ts`): change both together.
/**
 * What tells a line-oriented session from a protocol one, in a module of its own:
 * a provider reads it from the SDK package without loading the driver itself,
 * which it now gets from `ctx.provider.runtime`.
 */
import type { SessionDriver } from '../types.js';
import type { LineSessionDriver } from './lines-driver.js';
/** Brand read by `isLineSessionDriver`. A symbol from the global registry, so a
 *  driver built from another copy of this module (a provider plugin carries its
 *  own) is still recognised: the answer must not depend on which `class` made it. */
export const LINE_SESSION_DRIVER: unique symbol = Symbol.for('timon.lineSessionDriver');
/** The test for "this session is a process's lines, not a protocol" — never a name. */
export declare function isLineSessionDriver(driver: SessionDriver): driver is LineSessionDriver;
