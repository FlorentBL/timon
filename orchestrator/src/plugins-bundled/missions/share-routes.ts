/**
 * Sharing a conversation read-only, and withdrawing it (`users/mission-shares.ts`).
 *
 *   GET    /api/missions/shared                  the conversations shared with the caller
 *   GET    /api/missions/:id/shares              who the mission is shared with
 *   GET    /api/missions/:id/share-candidates    who its owner may share it with
 *   PUT    /api/missions/:id/shares/:userId      share it with that account
 *   DELETE /api/missions/:id/shares/:userId      withdraw it (the owner), or leave it (the reader)
 *
 * Authentication: every route needs an identity (401 without). Sharing is the
 * owner's own gesture, from a screen: a browser session or a paired device of
 * the account that owns the mission. A mission token never shares, so an agent
 * cannot hand its owner's conversation to someone else, whatever it was told;
 * neither does the daemon token nor an administrator who reads every mission.
 * A caller who cannot even read the mission gets the 404 of a missing one.
 */
import type { IRouter, Request, Response } from 'express';
import { z } from 'zod';
import { apiError, type ApiErrorBody } from '../../api-error.js';
import { dbApi, type MissionRow } from '../../db.js';
import { auditRequest } from '../../users/audit-actor.js';
import { resolveDirectory } from '../../users/directory.js';
import { isPersonAuth, requireAuth, viewerFromRequest } from '../../users/identity.js';
import {
  missionAccess, shareRefusal, sharedMissionsFor, withdrawMissionShare, type ShareRefusal,
} from '../../users/mission-shares.js';

const UserIdParam = z.string().min(1).max(200);

/**
 * The reply to a refused share. Each code is written out so the webview's
 * check of route error codes (`api-error-codes.test.ts`) sees it. An unknown
 * account and one outside the project answer alike: sharing must not tell
 * the owner who exists beyond the projects they see.
 */
function refusalReply(refusal: ShareRefusal): { status: number; body: ApiErrorBody } {
  switch (refusal) {
    case 'share_self':
      return { status: 409, body: apiError('mission_share_self', 'the owner already reads this mission') };
    case 'share_account_inactive':
      return { status: 409, body: apiError('mission_share_account_inactive', 'this account is not active') };
    case 'share_reader_sees_all':
      return { status: 409, body: apiError('mission_share_reader_sees_all', 'this account already reads every mission') };
    case 'share_account_unknown':
    case 'share_outside_project':
      return { status: 404, body: apiError('mission_share_account_unknown', 'no such account') };
  }
}

function notFound(res: Response): void {
  res.status(404).json(apiError('mission_not_found', 'mission not found'));
}

/**
 * The mission the caller may see, with how. Answers the 401 / 404 itself
 * and returns `null` then.
 */
function reachable(req: Request, res: Response): { mission: MissionRow; access: 'control' | 'read' } | null {
  if (!requireAuth(req, res)) return null;
  const found = missionAccess(String(req.params.id ?? ''), viewerFromRequest(req));
  if (!found) {
    notFound(res);
    return null;
  }
  return found;
}

/** The owner at a screen, or an answer saying why not (and `null`). */
function ownerAtScreen(req: Request, res: Response, mission: MissionRow): string | null {
  const auth = req.auth;
  if (!isPersonAuth(auth) || !auth.user) {
    res.status(403).json(apiError('mission_share_person_only', 'a conversation is shared by its owner, from the app'));
    return null;
  }
  if (!mission.owner_user_id || auth.user.id !== mission.owner_user_id) {
    res.status(403).json(apiError('mission_share_owner_only', 'only the owner of a conversation shares it'));
    return null;
  }
  return auth.user.id;
}

function shareRows(missionId: string) {
  const names = new Map(dbApi.listUsers().map((user) => [user.id, user.name]));
  return dbApi.listMissionShares(missionId).map((share) => ({
    user_id: share.user_id,
    name: names.get(share.user_id) ?? null,
    granted_at: share.granted_at,
  }));
}

export function registerMissionShareRoutes(app: IRouter): void {
  // Before `/api/missions/:id`, which would read `shared` as an id.
  app.get('/api/missions/shared', (req, res) => {
    if (!requireAuth(req, res)) return;
    const viewer = viewerFromRequest(req);
    const userId = req.auth?.user?.id ?? null;
    // The daemon token, a plugin job: no account, nothing was shared with them.
    if (!viewer || !userId || viewer.isSuperadmin) {
      res.json({ missions: [] });
      return;
    }
    const owners = new Map(dbApi.listUsers().map((user) => [user.id, user.name]));
    res.json({
      missions: sharedMissionsFor(userId).map(({ mission, share }) => ({
        id: mission.id,
        agent_name: mission.agent_name,
        title: mission.title ?? null,
        status: mission.status,
        started_at: mission.started_at,
        ended_at: mission.ended_at,
        owner: { id: mission.owner_user_id, name: mission.owner_user_id ? owners.get(mission.owner_user_id) ?? null : null },
        shared_at: share.granted_at,
        access: 'read' as const,
      })),
    });
  });

  app.get('/api/missions/:id/shares', (req, res) => {
    const found = reachable(req, res);
    if (!found) return;
    if (found.access !== 'control') {
      res.status(403).json(apiError('mission_share_owner_only', 'only the owner of a conversation sees who it is shared with'));
      return;
    }
    res.json({ mission_id: found.mission.id, shares: shareRows(found.mission.id) });
  });

  app.get('/api/missions/:id/share-candidates', (req, res) => {
    const found = reachable(req, res);
    if (!found) return;
    const owner = ownerAtScreen(req, res, found.mission);
    if (!owner) return;
    const already = new Set(dbApi.listMissionShares(found.mission.id).map((share) => share.user_id));
    // The account provider may narrow and label the directory; the share rule decides last.
    const candidates = resolveDirectory(owner)
      .filter((entry) => !already.has(entry.id) && shareRefusal(found.mission, entry.id) === null);
    res.json({ mission_id: found.mission.id, candidates });
  });

  app.put('/api/missions/:id/shares/:userId', (req, res) => {
    const found = reachable(req, res);
    if (!found) return;
    const owner = ownerAtScreen(req, res, found.mission);
    if (!owner) return;
    const target = UserIdParam.safeParse(req.params.userId);
    if (!target.success) {
      res.status(400).json(apiError('mission_share_user_invalid', 'expected an account id'));
      return;
    }
    const refusal = shareRefusal(found.mission, target.data);
    if (refusal) {
      const reply = refusalReply(refusal);
      res.status(reply.status).json(reply.body);
      return;
    }
    const added = dbApi.addMissionShare(found.mission.id, target.data, owner);
    if (added) auditRequest(req, 'mission.share', `mission:${found.mission.id} user:${target.data}`);
    res.status(added ? 201 : 200).json({ ok: true, mission_id: found.mission.id, shares: shareRows(found.mission.id) });
  });

  app.delete('/api/missions/:id/shares/:userId', (req, res) => {
    const found = reachable(req, res);
    if (!found) return;
    const target = UserIdParam.safeParse(req.params.userId);
    if (!target.success) {
      res.status(400).json(apiError('mission_share_user_invalid', 'expected an account id'));
      return;
    }
    // The reader may leave what was shared with them, from any of their screens.
    const leaving = found.access === 'read' && isPersonAuth(req.auth) && req.auth.user?.id === target.data;
    if (!leaving && !ownerAtScreen(req, res, found.mission)) return;
    const removed = withdrawMissionShare(found.mission.id, target.data);
    if (!removed) {
      res.status(404).json(apiError('mission_share_not_found', 'this conversation is not shared with that account'));
      return;
    }
    auditRequest(req, leaving ? 'mission.share.leave' : 'mission.unshare', `mission:${found.mission.id} user:${target.data}`);
    res.json({ ok: true, mission_id: found.mission.id, ...(leaving ? {} : { shares: shareRows(found.mission.id) }) });
  });
}
