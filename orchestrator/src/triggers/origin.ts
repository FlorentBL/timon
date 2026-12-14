/**
 * Which native trigger a piece of work comes from: the loop guard of the event
 * sources. A bus event finds it on the row it names (a task's `trigger_id`, a
 * workflow run's trigger record). A plugin business event names no row, so the
 * publication itself is traced back, from what its call context tells:
 *
 *  - work running inside a trigger's actions, or inside a workflow run a
 *    trigger started (its plugin executors), carries the trigger id here;
 *  - a plugin route called with a mission's token belongs to that mission, and
 *    a mission knows its trigger through its task or its workflow run.
 *
 * Work a trigger causes outside the daemon (a script, an outgoing webhook
 * answered later) leaves no trace to follow; the rate limit still bounds it.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { dbApi } from '../db.js';
import { currentPluginCallerMission } from '../plugins/als.js';
import { triggerOriginOfMission } from './actions.js';

const origin = new AsyncLocalStorage<string>();

/** Runs `fn` as work of that trigger; `null` keeps the current origin. */
export function runWithTriggerOrigin<T>(triggerId: string | null, fn: () => T): T {
  return triggerId ? origin.run(triggerId, fn) : fn();
}

/** The trigger of a mission: through its task, else through the workflow run it belongs to. */
export function triggerOriginOfMissionId(missionId: string | null | undefined): string | null {
  if (!missionId) return null;
  const taskId = dbApi.getMission(missionId)?.task_id;
  return (taskId ? dbApi.getTask(taskId)?.trigger_id ?? null : null) ?? triggerOriginOfMission(missionId);
}

/** The trigger whose output the current call is, when anything in its context says so. */
export function currentTriggerOrigin(): string | null {
  return origin.getStore() ?? triggerOriginOfMissionId(currentPluginCallerMission());
}

/** The native trigger that started a workflow run, from its trigger record. */
export function triggerOriginOfRunRecord(stored: string | null | undefined): string | null {
  if (!stored) return null;
  try {
    const value = JSON.parse(stored) as { trigger_id?: unknown };
    return typeof value.trigger_id === 'string' ? value.trigger_id : null;
  } catch {
    return null;
  }
}
