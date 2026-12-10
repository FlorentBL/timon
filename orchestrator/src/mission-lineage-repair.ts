/**
 * Repair of the missions stored as their own parent (`parent_mission_id = id`).
 *
 * The dispatcher's orchestrator fallback used to pick, for a task given to the
 * orchestrator agent itself, the mission it had just spawned for that task.
 * The self-loop made every ancestry walk meet the same mission twice, so each
 * descendant's delegation was refused as a cycle. The writer now refuses it
 * (`setMissionLineage`); this clears the rows written before.
 *
 * Dropping the parent makes the mission a root, which is what it was: no other
 * parent was ever recorded, so there is nothing to restore. `parent_agent`, the
 * task and the trace stay as they are. Idempotent and cheap, so it runs at
 * every boot: a database an older daemon wrote to again is cleaned as well.
 */
import type Database from 'better-sqlite3';

/** Clear the self-parent of every mission named as its own parent; returns the rows repaired. */
export function repairSelfParentedMissions(db: Database.Database): number {
  return db.prepare(`UPDATE missions SET parent_mission_id = NULL WHERE parent_mission_id = id`).run().changes;
}
