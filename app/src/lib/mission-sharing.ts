/**
 * Sharing a conversation read-only: what the app reads of the daemon's routes
 * (`orchestrator/src/plugins-bundled/missions/share-routes.ts`) and the few
 * decisions the screens take from them.
 *
 * Only the owner shares, only from a screen, and a reader does nothing in the
 * conversation: the daemon refuses every other gesture. What is hidden here is
 * a courtesy to the reader, never the guard.
 */
import type { PublicLicense } from './license';
import { responseErrorMessage } from './api-error';

/** How the signed-in person reaches a mission: their own, or one shared with them. */
export type MissionAccess = 'control' | 'read';

/**
 * `read` only when the daemon says so. A daemon older than the field answers
 * nothing, and its conversations are all the caller's own.
 */
export function missionAccessOf(detail: { access?: unknown } | null | undefined): MissionAccess {
  return detail?.access === 'read' ? 'read' : 'control';
}

/**
 * Sharing is a multi-account feature, offered with the plans that carry
 * several accounts. Free keeps one account, so there is nobody to share with:
 * the gesture is not offered rather than offered and empty. Unknown (the
 * licence not read yet) reads as not offered.
 */
export function sharingAvailable(license: PublicLicense | null): boolean {
  if (!license || license.status !== 'valid' || license.localFree === true) return false;
  if (license.capabilities?.accounts === 'single-superadmin') return false;
  return license.users !== 1;
}

export type ShareAccount = { id: string; name: string };
export type ShareGrant = { user_id: string; name: string | null; granted_at: number };

/** A conversation shared with the caller, as `GET /api/missions/shared` lists it. */
export type SharedMission = {
  id: string;
  agent_name: string;
  title: string | null;
  status: string;
  started_at: number;
  ended_at: number | null;
  owner: { id: string | null; name: string | null };
  shared_at: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function parseShareAccounts(body: unknown, key: string): ShareAccount[] {
  const rows = isRecord(body) && Array.isArray(body[key]) ? body[key] as unknown[] : [];
  const out: ShareAccount[] = [];
  for (const row of rows) {
    if (isRecord(row) && typeof row.id === 'string' && typeof row.name === 'string') out.push({ id: row.id, name: row.name });
  }
  return out;
}

export function parseShareGrants(body: unknown): ShareGrant[] {
  const rows = isRecord(body) && Array.isArray(body.shares) ? body.shares as unknown[] : [];
  const out: ShareGrant[] = [];
  for (const row of rows) {
    if (!isRecord(row) || typeof row.user_id !== 'string') continue;
    out.push({
      user_id: row.user_id,
      name: typeof row.name === 'string' ? row.name : null,
      granted_at: typeof row.granted_at === 'number' ? row.granted_at : 0,
    });
  }
  return out;
}

export function parseSharedMissions(body: unknown): SharedMission[] {
  const rows = isRecord(body) && Array.isArray(body.missions) ? body.missions as unknown[] : [];
  const out: SharedMission[] = [];
  for (const row of rows) {
    if (!isRecord(row) || typeof row.id !== 'string' || typeof row.agent_name !== 'string') continue;
    const owner = isRecord(row.owner) ? row.owner : {};
    out.push({
      id: row.id,
      agent_name: row.agent_name,
      title: typeof row.title === 'string' && row.title.trim() ? row.title : null,
      status: typeof row.status === 'string' ? row.status : '',
      started_at: typeof row.started_at === 'number' ? row.started_at : 0,
      ended_at: typeof row.ended_at === 'number' ? row.ended_at : null,
      owner: { id: typeof owner.id === 'string' ? owner.id : null, name: typeof owner.name === 'string' ? owner.name : null },
      shared_at: typeof row.shared_at === 'number' ? row.shared_at : 0,
    });
  }
  return out;
}

/**
 * What a reader never sees in the thread: the cards that wait for an answer
 * only the owner may give (approvals, questions, secrets, proposals). The
 * daemon withholds the pending one; this drops what a stream or a cache still
 * carries.
 */
export function isOwnerOnlyCard(message: {
  role: string;
  perm?: unknown; cmd?: unknown; proposal?: unknown; secretRequest?: unknown; fenceGrant?: unknown; elicitation?: unknown;
}): boolean {
  return message.role === 'permission'
    || Boolean(message.perm || message.cmd || message.proposal || message.secretRequest || message.fenceGrant || message.elicitation);
}

const SHARES = (id: string) => `/api/ui/missions/${encodeURIComponent(id)}/shares`;

/** What an API call of this module answers: its result, or the words to show. */
export type ShareOutcome<T> = { ok: true; value: T } | { ok: false; message: string };

async function call<T>(init: { url: string; method?: string }, read: (body: unknown) => T, fallback: string): Promise<ShareOutcome<T>> {
  try {
    const res = await fetch(init.url, { method: init.method ?? 'GET', cache: 'no-store' });
    if (!res.ok) return { ok: false, message: await responseErrorMessage(res, fallback) };
    return { ok: true, value: read(await res.json().catch(() => null)) };
  } catch {
    return { ok: false, message: fallback };
  }
}

export function fetchShareCandidates(missionId: string, fallback: string): Promise<ShareOutcome<ShareAccount[]>> {
  return call({ url: `/api/ui/missions/${encodeURIComponent(missionId)}/share-candidates` }, (body) => parseShareAccounts(body, 'candidates'), fallback);
}

export function fetchShares(missionId: string, fallback: string): Promise<ShareOutcome<ShareGrant[]>> {
  return call({ url: SHARES(missionId) }, parseShareGrants, fallback);
}

export function shareMission(missionId: string, userId: string, fallback: string): Promise<ShareOutcome<ShareGrant[]>> {
  return call({ url: `${SHARES(missionId)}/${encodeURIComponent(userId)}`, method: 'PUT' }, parseShareGrants, fallback);
}

export function unshareMission(missionId: string, userId: string, fallback: string): Promise<ShareOutcome<ShareGrant[]>> {
  return call({ url: `${SHARES(missionId)}/${encodeURIComponent(userId)}`, method: 'DELETE' }, parseShareGrants, fallback);
}

export function fetchSharedMissions(fallback: string): Promise<ShareOutcome<SharedMission[]>> {
  return call({ url: '/api/ui/missions/shared' }, parseSharedMissions, fallback);
}

/** The reader leaves a conversation shared with them. */
export function leaveSharedMission(missionId: string, ownAccountId: string, fallback: string): Promise<ShareOutcome<null>> {
  return call({ url: `${SHARES(missionId)}/${encodeURIComponent(ownAccountId)}`, method: 'DELETE' }, () => null, fallback);
}
