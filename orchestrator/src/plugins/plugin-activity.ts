/**
 * Whether a plugin is active right now: mounted by the loader, which mounts
 * only what is enabled and covered by the licence, and unmounts a plugin at
 * the first pass that finds it disabled, unlicensed or gone (every licence
 * change asks for a pass).
 *
 * What a plugin queued keeps running without it: a routine ticks, a trigger
 * fires, a task waits in the queue, a mission's token answers. Each of those
 * asks here first (TODO #1378), so a plugin switched off stops acting at once,
 * whatever the operator once approved.
 *
 * Three readings:
 *  - `active`: mounted now, or at the end of the last pass. The second half
 *    covers the instant a new version replaces the running one, which is
 *    unmounted then mounted within the same pass;
 *  - `inactive`: the last pass did not keep it, and it is not mounted;
 *  - `loading`: the daemon expects a plugin tree and no pass has ended yet.
 *    Nothing is decided: work waits rather than being refused or blocked.
 *
 * A process that never expects a tree (the CLI, a test without a loader) reads
 * every plugin as `active`: no loader there, nothing to say about it.
 *
 * No import on purpose: `db.ts` reads it to resolve a mission's token.
 */

export type PluginActivity = 'active' | 'inactive' | 'loading';

export type PluginTreeChange = {
  /** Active now, inactive (or unknown) before. */
  activated: string[];
  /** Active before, inactive now; at the first pass, every installed plugin that is not active. */
  deactivated: string[];
};

let tracking: 'off' | 'loading' | 'settled' = 'off';
/** Mounted right now, as the loader goes (fed at mount, emptied at unmount). */
const mountedNow = new Set<string>();
/** Mounted at the end of the last pass. */
let settled = new Set<string>();

/** The daemon has a plugin tree: until its first pass ends, plugins read as `loading`. */
export function expectPluginTree(): void {
  if (tracking === 'off') tracking = 'loading';
}

/** Whether a pass has ended since the daemon started. */
export function pluginTreeSettled(): boolean {
  return tracking === 'settled';
}

/** Called with each mount and unmount, before the plugin's own code runs. */
export function notePluginMounted(pluginId: string, mounted: boolean): void {
  if (mounted) mountedNow.add(pluginId);
  else mountedNow.delete(pluginId);
}

/**
 * The end of a loader pass: `active` is what it keeps mounted, `installed`
 * every plugin it saw on disk. Returns who changed; at the first pass, every
 * active plugin counts as activated and every other installed one as
 * deactivated, since nothing says what they were before the restart.
 */
export function settlePluginTree(active: Iterable<string>, installed: Iterable<string>): PluginTreeChange {
  const next = new Set(active);
  const first = tracking !== 'settled';
  const previous = settled;
  settled = next;
  tracking = 'settled';
  if (first) {
    return { activated: [...next], deactivated: [...new Set(installed)].filter((id) => !next.has(id)) };
  }
  return {
    activated: [...next].filter((id) => !previous.has(id)),
    deactivated: [...previous].filter((id) => !next.has(id)),
  };
}

export function pluginActivity(pluginId: string): PluginActivity {
  if (tracking === 'off' || mountedNow.has(pluginId)) return 'active';
  if (tracking === 'loading') return 'loading';
  return settled.has(pluginId) ? 'active' : 'inactive';
}

/** Mounted and covered by the licence, as far as this process can tell. */
export function pluginActive(pluginId: string): boolean {
  return pluginActivity(pluginId) === 'active';
}

/** Test seam: back to a process with no tree. */
export function resetPluginActivity(): void {
  tracking = 'off';
  mountedNow.clear();
  settled = new Set();
}
