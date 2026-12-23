/**
 * Which Kanban tasks a mission runs, read from the database at any point of its life, its launch
 * included. Kept out of `agent.ts` so the launch services (`backends/provider-mcp.ts`) can ask it
 * without importing the agent loop.
 */

import { dbApi } from './db.js';
import { taskIdOfSource } from './browser-project.js';

export function missionRunsTask(missionId: string): boolean {
  return missionTaskIds(missionId).length > 0;
}

/** Whether the mission, or one it was delegated or forked from, runs or ran a Kanban task: a task
 *  must not gain through a child of its own what it is refused itself. */
export function missionComesFromTask(missionId: string): boolean {
  const lineage = [missionId];
  const seen = new Set<string>();
  for (const id of lineage) {
    if (seen.has(id)) continue;
    seen.add(id);
    const mission = dbApi.getMission(id);
    // `task_id` outlives a retry, which moves the task row to the new mission.
    if (mission?.task_id || missionRunsTask(id)) return true;
    for (const from of [mission?.parent_mission_id, mission?.forked_from]) if (from) lineage.push(from);
  }
  return false;
}

/** The Kanban tasks this mission runs: the one its task row names, and the one its spawn source names. */
export function missionTaskIds(missionId: string): string[] {
  const ids = new Set<string>();
  const named = dbApi.getTaskByMission(missionId)?.id;
  if (named) ids.add(named);
  // At launch the task is only in the source meta: the task row names its mission later.
  const meta = dbApi.getMissionRunner(missionId)?.source_meta;
  if (meta) {
    try {
      const fromSource = taskIdOfSource({ channel: '', meta: JSON.parse(meta) as unknown });
      if (fromSource) ids.add(fromSource);
    } catch {
      // a source meta that is not JSON names no task
    }
  }
  return [...ids];
}
