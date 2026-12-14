/**
 * The daemon's copy of `PLUGIN_EVENT_KINDS`, the bus kinds a plugin may listen
 * to (`ctx.events.on`). The list is part of the plugin contract
 * (`packages/sdk/src/contract/events.ts`), which the daemon reads only through
 * declarations (`sdk-contract/`): it compiles with `rootDir: src` and never
 * loads a module of the SDK at run time. The guard below proves the type, and
 * `sdk-contract.test.ts` the value, equal to the contract's.
 */
import type { Assert, Equals } from '../type-equality.js';
import type { PLUGIN_EVENT_KINDS as CONTRACT_PLUGIN_EVENT_KINDS } from './sdk-contract/events.js';

/**
 * Bus kinds a plugin may listen to (§10.4). The list excludes `event` and
 * `event_delta`: these are mission transcripts, meaning everything agents
 * read and write. They reach a plugin only through its own permission,
 * `missions:transcript` (API 10, `mission-events.ts`), filtered by the
 * mission's owner. `mission_started` and `turn_complete` come the same way,
 * under `missions:read`.
 */
export const PLUGIN_EVENT_KINDS = Object.freeze([
  'mission_complete',
  'mission_started',
  'turn_complete',
  'mission_title_changed',
  'task_done',
  'task_blocked',
  'notifications_changed',
  'workflow_run',
  'workflow_proposal',
] as const);

type _EventKindsMatchContract = Assert<Equals<typeof PLUGIN_EVENT_KINDS, typeof CONTRACT_PLUGIN_EVENT_KINDS>>;
