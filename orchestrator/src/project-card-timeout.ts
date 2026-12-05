/**
 * A project's own delay before an autonomous mission's Allow / Deny card is
 * auto-denied (issue #79). Stored in `projects.card_timeout_ms`: NULL follows
 * the global `TIMON_PERMISSION_AUTONOMOUS_TIMEOUT_MS`, 0 never auto-denies.
 * Whatever is stored still goes through the hard clamp of `permissions.ts`
 * (80 % of "Blocked turn before reap"), so a project cannot outlive the reaper.
 */
import { dbApi } from './db.js';
import { readMetaFile, writeMeta } from './projects.js';

/** One week: far above the clamp, so a typo cannot overflow a timer. */
export const MAX_CARD_TIMEOUT_MS = 7 * 24 * 3_600_000;

/** The project's stored delay, or null (global) for an unknown project or none set. */
export function projectCardTimeoutMs(slug: string | null | undefined): number | null {
  if (!slug) return null;
  try {
    const ms = dbApi.getProjectRow(slug)?.card_timeout_ms;
    return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : null;
  } catch {
    return null;
  }
}

/** The project a mission works for: the task it runs. Null for a chat or routine mission. */
export function missionProjectSlug(missionId: string): string | null {
  const taskId = dbApi.getMission(missionId)?.task_id;
  const project = taskId ? dbApi.getTask(taskId)?.project : null;
  return project && project.trim() ? project.trim() : null;
}

/** Writes the delay (null clears it). A project known only by its folder gets its row first. Throws when it does not exist. */
export function setProjectCardTimeoutMs(slug: string, ms: number | null): number | null {
  if (!dbApi.getProjectRow(slug)) writeMeta(slug, readMetaFile(slug) ?? {});
  if (!dbApi.setProjectCardTimeout(slug, ms)) throw new Error(`project not found: ${slug}`);
  return projectCardTimeoutMs(slug);
}
