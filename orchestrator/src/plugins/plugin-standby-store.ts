/**
 * What `plugin-standby.ts` writes down while a plugin is inactive, kept apart
 * from it so the remover (`timon plugin remove`, a process with no missions to
 * stop) can read it without loading the daemon's mission code.
 *
 *  - the routines and triggers paused for the plugin, each with the moment it
 *    was paused, in the settings table (`plugins.standby.<id>`): not a column,
 *    so an older daemon reading the database just ignores the key;
 *  - its tasks, BLOCKED with the code `plugin_inactive`: the ones it owns
 *    (`plugin:<id>`), and the ones it opened for an account through an
 *    account link (`source_meta.account_link`, owned by the account), with
 *    the chain the orchestrator adds after them.
 */
import { dbApi, type TaskRow } from '../db.js';
import { daemonMessage, decodeDaemonMessage, type DaemonMessage } from '../daemon-message.js';
import { isPluginOwner, PLUGIN_OWNER_PREFIX } from '../users/api-tokens.js';
import { pluginOwnerOf } from './automation-scope.js';

/** The code of a task blocked because its plugin is not active; `plugin_removed` once it is gone for good. */
export const PLUGIN_INACTIVE_CODE = 'plugin_inactive';

/** Routine or trigger id → when it was paused (its row's `updated_at` then). */
export type StandbyNote = { routines: Record<string, number>; triggers: Record<string, number> };

const standbyKey = (pluginId: string): string => `plugins.standby.${pluginId}`;

function stamps(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value).filter(([, at]) => typeof at === 'number' && Number.isFinite(at)));
}

export function readStandbyNote(pluginId: string): StandbyNote {
  const raw = dbApi.getAllSettings()[standbyKey(pluginId)];
  if (!raw) return { routines: {}, triggers: {} };
  try {
    const parsed = JSON.parse(raw) as Partial<StandbyNote>;
    return { routines: stamps(parsed.routines), triggers: stamps(parsed.triggers) };
  } catch {
    return { routines: {}, triggers: {} };
  }
}

export function writeStandbyNote(pluginId: string, note: StandbyNote): void {
  if (Object.keys(note.routines).length === 0 && Object.keys(note.triggers).length === 0) {
    dbApi.deleteSetting(standbyKey(pluginId));
  } else {
    dbApi.setSetting(standbyKey(pluginId), JSON.stringify(note));
  }
}

/** The routines and triggers paused for the plugin, forgotten: it is gone for good and will not resume them. */
export function takePausedAutomations(pluginId: string): { routines: string[]; triggers: string[] } {
  const note = readStandbyNote(pluginId);
  dbApi.deleteSetting(standbyKey(pluginId));
  return { routines: Object.keys(note.routines), triggers: Object.keys(note.triggers) };
}

/** The reason a task of an inactive plugin carries, in English and as a code. */
export function pluginInactiveRefusal(pluginId: string): { text: string; code: DaemonMessage } {
  return {
    text: `The plugin \`${pluginId}\` that queued this task is disabled or no longer covered by the licence: the task is on hold. It goes back to the queue on its own once the plugin is active again.`,
    // A literal, not the constant: `daemon-message-codes.test.ts` checks the English by it.
    code: daemonMessage('plugin_inactive', { pluginId }),
  };
}

/** Steps up a task's chain before giving up: a chain is a handful of tasks, a cycle is a corrupt row. */
const CHAIN_MAX_STEPS = 50;

function linkPluginOfSource(sourceMeta: string | null | undefined): string | null {
  if (!sourceMeta) return null;
  try {
    const meta = JSON.parse(sourceMeta) as { account_link?: unknown; plugin?: unknown };
    return typeof meta.account_link === 'string' && typeof meta.plugin === 'string' ? meta.plugin : null;
  } catch {
    return null;
  }
}

/**
 * The plugin whose account link opened this task, or its chain's first task
 * (the review and merge the orchestrator chains after it): work the plugin
 * started for an account, owned by that account. `null` otherwise.
 */
export function accountLinkPluginOf(task: Pick<TaskRow, 'source_meta' | 'parent_task_id'>): string | null {
  let current: Pick<TaskRow, 'source_meta' | 'parent_task_id'> | undefined = task;
  const seen = new Set<string>();
  for (let step = 0; current && step < CHAIN_MAX_STEPS; step++) {
    const plugin = linkPluginOfSource(current.source_meta);
    if (plugin) return plugin;
    const parent = current.parent_task_id;
    if (!parent || seen.has(parent)) return null;
    seen.add(parent);
    current = dbApi.getTask(parent);
  }
  return null;
}

/** The plugin a task's work belongs to: its owner `plugin:<id>`, or the plugin of the account link that opened it. */
export function pluginOfTask(task: Pick<TaskRow, 'owner_user_id' | 'source_meta' | 'parent_task_id'>): string | null {
  const owner = task.owner_user_id;
  if (isPluginOwner(owner)) return owner.slice(PLUGIN_OWNER_PREFIX.length);
  return accountLinkPluginOf(task);
}

/** Blocked by this mechanism, for this plugin. */
export function heldByInactivePlugin(
  task: Pick<TaskRow, 'status' | 'owner_user_id' | 'blocked_reason_code' | 'source_meta' | 'parent_task_id'>, pluginId: string,
): boolean {
  return task.status === 'BLOCKED'
    && (task.owner_user_id === pluginOwnerOf(pluginId) || accountLinkPluginOf(task) === pluginId)
    && decodeDaemonMessage(task.blocked_reason_code)?.code === PLUGIN_INACTIVE_CODE;
}

/**
 * The plugin was removed, or its id went to another package: its held tasks
 * stay BLOCKED, now for good. A later install under the same id, possibly
 * someone else's package, must not start them in its name.
 */
export function releaseHeldPluginTasks(pluginId: string): string[] {
  const released: string[] = [];
  for (const task of dbApi.listTasks('BLOCKED')) {
    if (!heldByInactivePlugin(task, pluginId)) continue;
    dbApi.updateTaskStatus(task.id, 'BLOCKED', {
      blockedReason: `The plugin \`${pluginId}\` that queued this task was removed: the task stays blocked. Give it to an agent by hand, or delete it.`,
      blockedReasonCode: daemonMessage('plugin_removed', { pluginId }),
    });
    released.push(task.id);
  }
  return released;
}
