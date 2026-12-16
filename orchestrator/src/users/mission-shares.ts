/**
 * Conversations shared read-only (`docs/MULTI-USER.md`, private missions
 * section; Pro audit of 13/12, § 4).
 *
 * A mission is its owner's: the owner reads and controls it, and an account
 * holding `missions:read:all` (or a superadmin) reads every mission, as
 * before. Each object keeps its own visibility: reading a task card, its
 * attachments, a trace or a delegation never opens the conversation of the
 * mission behind it.
 *
 * The owner may open ONE conversation to another account, explicitly. That
 * share gives the reading of that mission alone: its messages, its media, its
 * spans and its live stream. Never its control: sending, steering, stopping,
 * changing its model, answering its approval cards or its questions stay with
 * the owner (`scopedDb(...).getMission`, unchanged, remains the control gate).
 * Nor its children, its forks, its task, nor the provider session: resuming
 * that session is checked against the owner (`resumeSessionIfSameBackend`).
 *
 * A share holds while all of these do, re-read at every request:
 *  - the row exists (the owner did not withdraw it);
 *  - the grantor still owns the mission;
 *  - the reader's account is active;
 *  - on a members-only install, the reader still sees the mission's project:
 *    removing someone from project X ends their reading of X's conversations,
 *    and leaves the rest of what was shared with them in place.
 */
import { dbApi, type DbViewer, type MissionRow, type MissionShareRow } from '../db.js';
import { loadConfig } from '../agent-config.js';
import { projectFromRegisteredCwd } from '../task-project.js';
import { viewerSeesAll } from './owned.js';
import { projectAllows, projectSharingEnforced } from './project-access.js';

/** `control`: the owner's rows (or `:read:all`). `read`: a share, read-only. */
export type MissionAccess = 'control' | 'read';

/**
 * The project a mission works for: its task's, else the registered project
 * holding its own working directory, else its agent's. Same order as the
 * completion frame of the event stream (`sse.ts`).
 */
export function missionProjectOf(mission: MissionRow): string | null {
  const own = mission.task_id ? dbApi.getTask(mission.task_id)?.project?.trim() : null;
  if (own) return own;
  try {
    const projects = () => dbApi.listProjectRows();
    const fromCwd = mission.cwd_override ? projectFromRegisteredCwd(mission.cwd_override, projects()) : null;
    if (fromCwd) return fromCwd;
    const cfg = loadConfig(mission.agent_name);
    return cfg.project?.trim() || (cfg.cwd ? projectFromRegisteredCwd(cfg.cwd, projects()) : null);
  } catch {
    // An agent deleted since: no project to bound the share with.
    return null;
  }
}

function readerViewer(userId: string): DbViewer {
  return { id: userId, isSuperadmin: false };
}

/** Whether `userId` still sees the project of `mission` (always, on an install that is not members-only). */
function readerSeesProject(mission: MissionRow, userId: string): boolean {
  if (!projectSharingEnforced()) return true;
  const project = missionProjectOf(mission);
  return !project || projectAllows(readerViewer(userId), project, 'view');
}

function shareHolds(mission: MissionRow, share: MissionShareRow): boolean {
  if (!mission.owner_user_id || share.granted_by !== mission.owner_user_id) return false;
  const reader = dbApi.getUserById(share.user_id);
  if (!reader || reader.status !== 'active') return false;
  return readerSeesProject(mission, share.user_id);
}

/**
 * How `viewer` reaches mission `id`: `control` through the owner rule of
 * `getMission`, `read` through a share that still holds, `undefined` when it
 * may not even learn that the mission exists. A `null` viewer is an internal
 * read and gets control, like `rowVisible`.
 */
export function missionAccess(
  id: string,
  viewer: DbViewer | null | undefined,
): { mission: MissionRow; access: MissionAccess } | undefined {
  const own = dbApi.getMission(id, viewer);
  if (own) return { mission: own, access: 'control' };
  if (!viewer) return undefined;
  const row = dbApi.getMission(id);
  if (!row) return undefined;
  const share = dbApi.getMissionShare(row.id, viewer.id);
  return share && shareHolds(row, share) ? { mission: row, access: 'read' } : undefined;
}

/** The mission `viewer` may READ (owner, `:read:all`, or a share that holds). Never a control gate. */
export function readMission(id: string, viewer: DbViewer | null | undefined): MissionRow | undefined {
  return missionAccess(id, viewer)?.mission;
}

export type ShareRefusal =
  | 'share_self'
  | 'share_account_unknown'
  | 'share_account_inactive'
  | 'share_reader_sees_all'
  | 'share_outside_project';

/**
 * Why `mission` may not be shared with `userId`, `null` when it may. An
 * account that already reads every mission needs no share; on a members-only
 * install, the reader must see the mission's project: a share never makes a
 * project visible to someone outside it.
 */
export function shareRefusal(mission: MissionRow, userId: string): ShareRefusal | null {
  if (userId === mission.owner_user_id) return 'share_self';
  const reader = dbApi.getUserById(userId);
  if (!reader) return 'share_account_unknown';
  if (reader.status !== 'active') return 'share_account_inactive';
  if (reader.is_superadmin || viewerSeesAll({ id: userId, isSuperadmin: false, permissions: dbApi.listPermissionsForUser(userId) }, 'missions')) {
    return 'share_reader_sees_all';
  }
  if (!readerSeesProject(mission, userId)) return 'share_outside_project';
  return null;
}

type WithdrawnListener = (missionId: string, userId: string) => void;
const withdrawnListeners = new Set<WithdrawnListener>();

/**
 * Called when a share is withdrawn, so a live reading (an open event stream)
 * ends at once instead of at its next re-check. Returns the unsubscribe.
 */
export function onMissionShareWithdrawn(listener: WithdrawnListener): () => void {
  withdrawnListeners.add(listener);
  return () => { withdrawnListeners.delete(listener); };
}

/** Removes a share and ends the reader's live streams of that mission. Returns whether one existed. */
export function withdrawMissionShare(missionId: string, userId: string): boolean {
  const removed = dbApi.removeMissionShare(missionId, userId);
  if (removed) {
    for (const listener of [...withdrawnListeners]) {
      try {
        listener(missionId, userId);
      } catch (err) {
        console.warn(`[mission-shares] a withdrawal listener failed: ${(err as Error).message}`);
      }
    }
  }
  return removed;
}

/**
 * The missions shared with `userId` that still hold, newest grant first:
 * what a "shared with me" list shows.
 */
export function sharedMissionsFor(userId: string, limit = 200): Array<{ mission: MissionRow; share: MissionShareRow }> {
  const out: Array<{ mission: MissionRow; share: MissionShareRow }> = [];
  for (const share of dbApi.listMissionSharesForUser(userId, limit)) {
    const mission = dbApi.getMission(share.mission_id);
    if (mission && shareHolds(mission, share)) out.push({ mission, share });
  }
  return out;
}
