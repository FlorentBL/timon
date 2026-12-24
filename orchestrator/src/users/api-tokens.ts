/**
 * Mission API tokens (Phase M.5, `docs/MULTI-USER.md` §6).
 *
 * A spawned agent authenticates as the user who launched the mission,
 * never as the daemon. A mission of a plugin's job is owned by `plugin:<id>`
 * and its token carries that scope with no user: `getLiveApiToken` resolves, at
 * each request, the person who allowed the plugin (`plugins/spawn-approver.ts`)
 * and applies the mission rules below to them. Nobody named: no grant. The
 * plugin's own code never gets a token. The CLI keeps using the daemon-token —
 * that is operator access, not a mission.
 *
 * The plaintext is returned once, injected as `TIMON_API_TOKEN`, and only
 * its hash is stored. A token lives as long as its mission, not its launch:
 * a background job a turn left running keeps the token it inherited when a
 * later launch replaces the process, and every token of the mission dies with
 * it (`finishMission`).
 *
 * Ordinary mission tokens do not carry `isSuperadmin`. Their grants are
 * the mission cap ∩ the launcher's permissions (`users/permissions.ts`).
 * Verified developer-owner missions inherit full authority, checked live.
 */
import { randomBytes } from 'node:crypto';
import { db, dbApi } from '../db.js';
import { hashSessionToken } from './session.js';
import { EGRESS_PROXY_TOKEN_SCOPE, READ_ONLY_MESSAGE_TOKEN_SCOPE, REMOTE_MCP_USER_TOKEN_SCOPE } from './permissions.js';

export const SYSTEM_ACTOR_ID = 'system';
export const PLUGIN_OWNER_PREFIX = 'plugin:';
/** Stored in `api_tokens.scope` for a user-owned mission token. */
export const MISSION_TOKEN_SCOPE = 'mission';

export {
  EGRESS_PROXY_TOKEN_SCOPE,
  MISSION_TOKEN_PERMISSIONS,
  intersectMissionTokenPermissions,
} from './permissions.js';

export function hashApiToken(token: string): string {
  return hashSessionToken(token);
}

export function issueApiTokenSecret(): string {
  return randomBytes(32).toString('base64url');
}

export function isPluginOwner(owner: string | null | undefined): owner is string {
  return typeof owner === 'string' && owner.startsWith(PLUGIN_OWNER_PREFIX);
}

/**
 * Token to inject into a mission's environment, with or without an account
 * on the machine: a mission never holds the daemon-token. Before the first
 * account, the row has no user and `getLiveApiToken` gives it the install's
 * rights as an agent (`db.ts`).
 *
 * Issuing leaves the mission's earlier tokens alone: a job a previous launch
 * started in the background still holds one, and revoking it on the next
 * launch cut it off with a 401 while its mission was still running. They all
 * end with the mission, which is when a background job is ended too
 * (`endMissionLeftovers`).
 */
export function issueMissionApiToken(missionId: string): string {
  const raw = issueApiTokenSecret();
  dbApi.createApiToken({
    tokenHash: hashApiToken(raw),
    ...missionTokenIdentity(missionId),
    label: `mission:${missionId}`,
    missionId,
  });
  return raw;
}

/**
 * Called before a launch without `TIMON_API_TOKEN`: a third party's CLI, a remote
 * session or a read-only mission. Keeping earlier tokens alive is for background jobs
 * of a launch that had a token. A launch the mission is not trusted with must not
 * leave them usable: a job that outlived its turn holds one in its environment,
 * where a third party's process running as the same account can read it. Those
 * jobs get 401 from now on. The egress credentials stay: they carry no grant, and
 * a surviving job still sends its traffic through the proxy. A third party's
 * launch issues its own sealed token AFTER this call (`launch-seal.ts`).
 */
export function revokeEarlierMissionTokens(missionId: string): number {
  return dbApi.revokeApiTokensForMission(missionId, { keepScope: EGRESS_PROXY_TOKEN_SCOPE });
}

/**
 * The mission's egress proxy credential: what `HTTP(S)_PROXY` carries, so that
 * neither the daemon-token (an install with no account) nor the mission's API
 * token ever lands in a proxy URL — and a mission whose CLI is a third party's
 * (no `TIMON_API_TOKEN`) still has one. No user, no grant: the row exists for
 * `missionOfEgressToken` alone, and dies with the mission like every token
 * bound to it (`finishMission`). Re-issuing keeps the earlier ones, for the
 * same reason as `issueMissionApiToken`: a background job still uses its proxy.
 */
export function issueMissionEgressToken(missionId: string): string {
  const raw = issueApiTokenSecret();
  dbApi.createApiToken({
    tokenHash: hashApiToken(raw),
    userId: null,
    label: `egress:${missionId}`,
    scope: EGRESS_PROXY_TOKEN_SCOPE,
    missionId,
  });
  return raw;
}

/** The running mission an egress credential belongs to, or `null`. */
export function missionOfEgressToken(token: string, now: number = Date.now()): string | null {
  if (!token) return null;
  const row = dbApi.getApiTokenByHash(hashApiToken(token));
  if (!row || row.scope !== EGRESS_PROXY_TOKEN_SCOPE || !row.mission_id) return null;
  if (row.expires_at != null && row.expires_at <= now) return null;
  return dbApi.getMission(row.mission_id)?.status === 'running' ? row.mission_id : null;
}

/**
 * The credential of a scoped read-only mission's message server: no user, no
 * grant, only the send route reads it (`missionOfReadOnlyMessageToken`). Every
 * read-only launch revokes the previous one (`revokeEarlierMissionTokens`) and
 * the mission's end takes the last.
 */
export function issueReadOnlyMessageToken(missionId: string): string {
  const raw = issueApiTokenSecret();
  dbApi.createApiToken({
    tokenHash: hashApiToken(raw),
    userId: null,
    label: `read-only-message:${missionId}`,
    scope: READ_ONLY_MESSAGE_TOKEN_SCOPE,
    missionId,
  });
  return raw;
}

/** The running mission a read-only message credential belongs to, or `null`. */
export function missionOfReadOnlyMessageToken(token: string): string | null {
  if (!token) return null;
  const row = dbApi.getApiTokenByHash(hashApiToken(token));
  if (!row || row.scope !== READ_ONLY_MESSAGE_TOKEN_SCOPE || !row.mission_id) return null;
  return dbApi.getMission(row.mission_id)?.status === 'running' ? row.mission_id : null;
}

/** Who a mission's token acts as: its active owner, a plugin, or the system. */
function missionTokenIdentity(missionId: string): { userId: string | null; scope: string } {
  const owner = dbApi.getMission(missionId)?.owner_user_id ?? null;
  if (owner) {
    const user = dbApi.getUserById(owner);
    if (user && user.status === 'active') return { userId: user.id, scope: MISSION_TOKEN_SCOPE };
    if (isPluginOwner(owner)) return { userId: null, scope: owner };
  }
  return { userId: null, scope: SYSTEM_ACTOR_ID };
}

/** The mission a delegate was asked for is gone or no longer running. */
export class MissionNotRunningError extends Error {
  constructor() {
    super('mission is not running');
    this.name = 'MissionNotRunningError';
  }
}

/**
 * A second credential for the same mission, with the same grants, that does
 * NOT revoke the one its process holds: the remote MCP endpoint acts as the
 * mission for one tool call, then deletes it (`revokeApiToken`). Short-lived
 * by construction, and dies with the mission like any mission token.
 *
 * The row is inserted only while the mission is `running`, in the same
 * statement: a mission that ended a moment earlier (its tokens already swept
 * by `finishMission`) must not get a fresh one back. With `agentName`, the
 * mission must also run under that agent: a grant issued for one agent never
 * acts for a mission the id now points at under another.
 */
export function issueMissionDelegateToken(missionId: string, label: string, ttlMs: number, agentName?: string): { raw: string; hash: string } {
  const raw = issueApiTokenSecret();
  const hash = hashApiToken(raw);
  const now = Date.now();
  const agent = agentName ?? null;
  const inserted = db.transaction(() => {
    const identity = missionTokenIdentity(missionId);
    return db.prepare(
      `INSERT INTO api_tokens (token_hash, user_id, label, scope, created_at, last_used_at, expires_at, mission_id)
       SELECT ?, ?, ?, ?, ?, NULL, ?, id FROM missions
       WHERE id = ? AND status = 'running' AND (? IS NULL OR agent_name = ?)`,
    ).run(hash, identity.userId, label, identity.scope, now, now + ttlMs, missionId, agent, agent).changes;
  })();
  if (inserted !== 1) throw new MissionNotRunningError();
  return { raw, hash };
}

/** The account a delegate was asked for is gone or no longer active. */
export class AccountNotActiveError extends Error {
  constructor() {
    super('account is not active');
    this.name = 'AccountNotActiveError';
  }
}

/**
 * The one-call credential of an outside MCP client a person approved
 * (`remote-mcp/server.ts`): no mission, the person's own rights under the
 * mission cap (`REMOTE_MCP_USER_TOKEN_SCOPE`, resolved by `getLiveApiToken`).
 * Inserted only while the account is active, in the same statement, so a
 * suspended account never gets a fresh one. The caller deletes it when its
 * tool returns.
 */
export function issueUserDelegateToken(userId: string, label: string, ttlMs: number): { raw: string; hash: string } {
  const raw = issueApiTokenSecret();
  const hash = hashApiToken(raw);
  const now = Date.now();
  const inserted = db.prepare(
    `INSERT INTO api_tokens (token_hash, user_id, label, scope, created_at, last_used_at, expires_at, mission_id)
     SELECT ?, id, ?, ?, ?, NULL, ?, NULL FROM users WHERE id = ? AND status = 'active'`,
  ).run(hash, label, REMOTE_MCP_USER_TOKEN_SCOPE, now, now + ttlMs, userId).changes;
  if (inserted !== 1) throw new AccountNotActiveError();
  return { raw, hash };
}

/** Owner to stamp on a newly created mission row, before the child starts. */
export function ownerForSpawn(opts: {
  ownerUserId?: string | null;
  sourceChannel?: string | null;
}): string | null {
  if (opts.ownerUserId !== undefined) return opts.ownerUserId;
  if (isPluginOwner(opts.sourceChannel)) return opts.sourceChannel;
  return null;
}
