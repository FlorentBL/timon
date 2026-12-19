/**
 * What a plugin left behind when it stops being active (disabled, or no longer
 * covered by the licence), and what comes back when it is active again
 * (TODO #1378). The loader says who changed at the end of each pass; the
 * daemon calls these two (`kernel-boot.ts`).
 *
 * Unmounting stops the plugin's own code, not the work it queued: a mission it
 * spawned keeps running, a task it opened waits for the dispatcher, a routine
 * keeps ticking. So, at the pass that finds the plugin inactive:
 *  - its tasks waiting or running are BLOCKED with the code `plugin_inactive`,
 *    the ones it opened for an account through an account link included;
 *  - its running missions are stopped and their tokens revoked, the ones it
 *    started through a link and the ones running a task held above included;
 *  - its enabled routines and triggers are PAUSED, not deleted, and each one is
 *    written down with the moment it was paused (`plugin-standby-store.ts`).
 *
 * At the pass that finds it active again, the tasks blocked with that code go
 * back to the queue, and the routines and triggers paused here switch back on,
 * unless a person changed one since it was paused (the row's `updated_at`
 * says so): what a person decided during the pause stays as they left it.
 */
import { dbApi, type MissionRow } from '../db.js';
import { nextRunFromCron } from '../routines.js';
import { getTriggerRow, listTriggerRows, parseTrigger, pauseTriggerRow, resumeTriggerRow } from '../triggers/store.js';
import { nextScheduleAt } from '../triggers/engine.js';
import { pluginOwnerOf } from './automation-scope.js';
import { heldByInactivePlugin, pluginInactiveRefusal, pluginOfTask, readStandbyNote, writeStandbyNote } from './plugin-standby-store.js';

/** Why the plugin stopped being active, for the stopped missions' trace. */
export type PluginInactiveCause = 'disabled' | 'unlicensed' | 'removed' | 'unavailable';

export type PluginStandbyReport = {
  tasks: string[];
  missions: string[];
  routines: string[];
  triggers: string[];
};

/** Kill seam: `killAgent` in the daemon, a spy in tests. */
export type PluginMissionKill = (missionId: string, origin: { source: string; detail?: string | null }) => 'killed' | 'closed' | 'not_found';

function blockPluginTasks(pluginId: string): string[] {
  const refusal = pluginInactiveRefusal(pluginId);
  const blocked: string[] = [];
  // Running ones first, before their mission is stopped: the end of the
  // mission then finds the task already BLOCKED and leaves it so, instead of
  // reading a failure and queuing a retry.
  for (const status of ['IN_PROGRESS', 'PENDING'] as const) {
    for (const task of dbApi.listTasks(status)) {
      // Its own tasks, and the ones it opened for an account through a link.
      if (pluginOfTask(task) !== pluginId) continue;
      dbApi.updateTaskStatus(task.id, 'BLOCKED', { blockedReason: refusal.text, blockedReasonCode: refusal.code });
      blocked.push(task.id);
    }
  }
  return blocked;
}

/**
 * Its job missions (owner `plugin:<id>`, by lineage too), the ones it spawned
 * for a request or through an account link (channel `plugin:<id>`), and the
 * ones running a task it just held: a task opened through a link belongs to
 * the account, and so does its mission.
 */
function isPluginMission(mission: MissionRow, owner: string, heldTasks: ReadonlySet<string>): boolean {
  if (mission.source_channel === owner) return true;
  if (mission.task_id && heldTasks.has(mission.task_id)) return true;
  return (mission.owner_user_id ?? dbApi.missionOwnerId(mission.id)) === owner;
}

const CAUSE_DETAIL: Record<PluginInactiveCause, string> = {
  disabled: 'the plugin was disabled',
  unlicensed: 'the licence no longer covers the plugin',
  removed: 'the plugin was removed',
  unavailable: 'the plugin is no longer mounted',
};

function stopPluginMissions(pluginId: string, cause: PluginInactiveCause, kill: PluginMissionKill, heldTasks: ReadonlySet<string>): string[] {
  const owner = pluginOwnerOf(pluginId);
  const stopped: string[] = [];
  for (const mission of dbApi.listRunningMissions()) {
    if (!isPluginMission(mission, owner, heldTasks)) continue;
    // Revoked first: the process may take a moment to exit, and must not act
    // through Timon's API meanwhile.
    dbApi.revokeApiTokensForMission(mission.id);
    const outcome = kill(mission.id, { source: 'plugin inactive', detail: `${pluginId}: ${CAUSE_DETAIL[cause]}` });
    if (outcome !== 'not_found') stopped.push(mission.id);
  }
  return stopped;
}

function pauseAutomations(pluginId: string): { routines: string[]; triggers: string[] } {
  const owner = pluginOwnerOf(pluginId);
  const note = readStandbyNote(pluginId);
  const routines: string[] = [];
  const triggers: string[] = [];
  // A routine is a row of the triggers table too, told apart by `created_by`.
  for (const row of listTriggerRows({ ownerId: owner })) {
    if (row.enabled !== 1 || !pauseTriggerRow(row.id)) continue;
    const pausedAt = getTriggerRow(row.id)?.updated_at ?? Date.now();
    if (row.created_by === 'routine') {
      note.routines[row.id] = pausedAt;
      routines.push(row.id);
    } else {
      note.triggers[row.id] = pausedAt;
      triggers.push(row.id);
    }
  }
  writeStandbyNote(pluginId, note);
  return { routines, triggers };
}

/**
 * The plugin is no longer active: holds its tasks, stops its missions, pauses
 * its routines and triggers. Idempotent: run again, it finds nothing left to do.
 */
export function suspendPluginWork(pluginId: string, cause: PluginInactiveCause, kill: PluginMissionKill): PluginStandbyReport {
  const tasks = blockPluginTasks(pluginId);
  const missions = stopPluginMissions(pluginId, cause, kill, new Set(tasks));
  const { routines, triggers } = pauseAutomations(pluginId);
  if (tasks.length + missions.length + routines.length + triggers.length > 0) {
    console.warn(`[plugins] ${pluginId} inactive (${cause}): ${missions.length} mission(s) stopped, ${tasks.length} task(s) on hold, `
      + `${routines.length} routine(s) and ${triggers.length} trigger(s) paused`);
  }
  return { tasks, missions, routines, triggers };
}

function resumeRoutine(id: string): boolean {
  const routine = dbApi.getRoutine(id);
  if (!routine) return false;
  let next: number;
  try { next = nextRunFromCron(routine.cron_expr); } catch { return false; }
  return resumeTriggerRow(id, next);
}

function resumeTrigger(id: string): boolean {
  const row = getTriggerRow(id);
  const trigger = row ? parseTrigger(row) : null;
  if (!trigger) return false;
  let next: number | null = null;
  if (trigger.source === 'schedule') {
    try { next = nextScheduleAt(trigger.config, Date.now()); } catch { return false; }
  }
  return resumeTriggerRow(id, next);
}

/**
 * The plugin is active again: what `suspendPluginWork` held or paused comes
 * back. A routine or trigger a person changed since its pause is left as it
 * is, and so is a task a person moved (it no longer carries the code).
 */
export function resumePluginWork(pluginId: string): Omit<PluginStandbyReport, 'missions'> {
  const tasks: string[] = [];
  for (const task of dbApi.listTasks('BLOCKED')) {
    if (!heldByInactivePlugin(task, pluginId)) continue;
    dbApi.updateTaskStatus(task.id, 'PENDING');
    tasks.push(task.id);
  }
  const note = readStandbyNote(pluginId);
  const untouched = (id: string, pausedAt: number): boolean => {
    const row = getTriggerRow(id);
    return row !== undefined && row.enabled === 0 && row.updated_at <= pausedAt;
  };
  const routines = Object.entries(note.routines)
    .filter(([id, pausedAt]) => untouched(id, pausedAt) && resumeRoutine(id)).map(([id]) => id);
  const triggers = Object.entries(note.triggers)
    .filter(([id, pausedAt]) => untouched(id, pausedAt) && resumeTrigger(id)).map(([id]) => id);
  writeStandbyNote(pluginId, { routines: {}, triggers: {} });
  if (tasks.length + routines.length + triggers.length > 0) {
    console.log(`[plugins] ${pluginId} active again: ${tasks.length} task(s) back in the queue, `
      + `${routines.length} routine(s) and ${triggers.length} trigger(s) resumed`);
  }
  return { tasks, routines, triggers };
}
