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
