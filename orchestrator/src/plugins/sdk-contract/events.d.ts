// Generated from packages/sdk/src/contract/events.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
/**
 * Bus kinds a plugin may listen to (`ctx.events.on`).
 */
/**
 * Bus kinds a plugin may listen to. The list excludes `event` and
 * `event_delta`: these are mission transcripts, meaning everything agents
 * read and write. They reach a plugin only through its own permission,
 * `missions:transcript` (API 10), filtered by the
 * mission's owner. `mission_started` and `turn_complete` come the same way,
 * under `missions:read`.
 */
export declare const PLUGIN_EVENT_KINDS: readonly ["mission_complete", "mission_started", "turn_complete", "mission_title_changed", "task_done", "task_blocked", "notifications_changed", "workflow_run", "workflow_proposal"];
export type PluginEventKind = (typeof PLUGIN_EVENT_KINDS)[number];
