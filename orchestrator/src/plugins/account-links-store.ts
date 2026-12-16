/**
 * The rows behind `ctx.accountLinks` (API 33), and every change of state they
 * go through. The plugin facade (`account-links-facade.ts`), the core's routes
 * (`account-links-routes.ts`) and the removal of a plugin (`install.ts`) all
 * write through here, so a link moves the same way whoever moves it.
 *
 * States, as stored: `pending` (the plugin asked), `active` (the holder
 * accepted), `revoked` (declined, revoked or replaced; `end_reason` says
 * which). Two more are read, never stored, because their cause lives
 * elsewhere and goes away by itself: `expired` (past `expires_at`) and
 * `suspended` (an accepted link whose plugin or account cannot act now).
 *
 * Only the holder accepts: `acceptAccountLink` takes the account that clicks
 * and refuses any other, an administrator included. Nothing here reads the
 * request: the routes decide who is clicking, this module what that person
 * may change.
 */
import { randomUUID } from 'node:crypto';
import { bus } from '../bus.js';
import { db, dbApi, type UserRow } from '../db.js';
import { freeAccountAllowed } from '../users/free-access.js';
import { userAllows } from '../users/permissions.js';
import { pluginActivity } from './plugin-activity.js';

import type {
  PluginAccountLink, PluginAccountLinkAction, PluginAccountLinkEndReason, PluginAccountLinkErrorCode,
  PluginAccountLinkStatus,
} from './sdk-contract/account-links.js';

export class PluginAccountLinkError extends Error {
  constructor(readonly code: PluginAccountLinkErrorCode, message: string) {
    super(message);
    this.name = 'PluginAccountLinkError';
  }
}

export const ACCOUNT_LINK_ACTIONS = [
  'questions.resolve', 'missions.send', 'missions.kill', 'missions.spawn', 'kanban.add',
] as const satisfies readonly PluginAccountLinkAction[];

export const ACCOUNT_LINK_MAX_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A request nobody answered lapses: an old card must not be accepted by surprise weeks later. */
export const ACCOUNT_LINK_PENDING_TTL_MS = DAY_MS;
/** Requests one plugin may have waiting at once, and requests waiting for one account. */
export const ACCOUNT_LINK_MAX_PENDING_PER_PLUGIN = 20;
export const ACCOUNT_LINK_MAX_PENDING_PER_ACCOUNT = 3;
/** Active links one plugin may hold at once. */
export const ACCOUNT_LINK_MAX_ACTIVE = 1_000;
const LIST_LIMIT = 500;
/** Ended links stay readable (and audited) this long, then go. */
const ENDED_RETENTION_MS = ACCOUNT_LINK_MAX_DAYS * DAY_MS;

export type AccountLinkRow = {
  id: string; plugin_id: string; user_id: string; subject: string; actions: string;
  state: 'pending' | 'active' | 'revoked'; days: number; reason: string | null;
  requested_by: string; requested_at: number; accepted_by: string | null; accepted_at: number | null;
  expires_at: number; revoked_at: number | null; end_reason: PluginAccountLinkEndReason | null;
};

const TABLE = `
CREATE TABLE IF NOT EXISTS plugin_account_links (
  id TEXT PRIMARY KEY,
  plugin_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  actions TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'active', 'revoked')),
  days INTEGER NOT NULL,
  reason TEXT,
  requested_by TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  accepted_by TEXT,
  accepted_at INTEGER,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  end_reason TEXT
)`;

/**
 * The first shape (`confirmed_by`, `confirmed_at`, no state) knew only links a
 * superadmin confirmed, for any account. A link its own holder confirmed stays
 * active. One confirmed for somebody else never had that person's consent: it
 * comes back as a request they see and answer, the 24 hours counted from now.
 */
function migrateFirstShape(now: number): void {
  const columns = (db.prepare('PRAGMA table_info(plugin_account_links)').all() as { name: string }[]).map((c) => c.name);
  if (columns.length === 0 || columns.includes('state')) return;
  db.transaction(() => {
    db.exec('ALTER TABLE plugin_account_links RENAME TO plugin_account_links_first');
    db.exec(TABLE);
    db.prepare(`INSERT INTO plugin_account_links
      (id, plugin_id, user_id, subject, actions, state, days, reason, requested_by, requested_at,
       accepted_by, accepted_at, expires_at, revoked_at, end_reason)
      SELECT id, plugin_id, user_id, subject, actions,
        CASE WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN confirmed_by = user_id THEN 'active' ELSE 'pending' END,
        MAX(1, MIN(${ACCOUNT_LINK_MAX_DAYS}, (expires_at - confirmed_at) / ${DAY_MS})),
        NULL, confirmed_by, confirmed_at,
        CASE WHEN revoked_at IS NULL AND confirmed_by = user_id THEN confirmed_by END,
        CASE WHEN revoked_at IS NULL AND confirmed_by = user_id THEN confirmed_at END,
        CASE WHEN revoked_at IS NOT NULL OR confirmed_by = user_id THEN expires_at ELSE @pendingUntil END,
        revoked_at,
        CASE WHEN revoked_at IS NOT NULL THEN 'plugin' END
      FROM plugin_account_links_first`).run({ pendingUntil: now + ACCOUNT_LINK_PENDING_TTL_MS });
    db.exec('DROP TABLE plugin_account_links_first');
  }).immediate();
}

migrateFirstShape(Date.now());
db.exec(`${TABLE};
CREATE INDEX IF NOT EXISTS plugin_account_links_owner ON plugin_account_links (plugin_id, user_id, subject);
CREATE INDEX IF NOT EXISTS plugin_account_links_user ON plugin_account_links (user_id);
`);

export function actionsOf(row: AccountLinkRow): PluginAccountLinkAction[] {
  try {
    const list = JSON.parse(row.actions) as unknown;
    return Array.isArray(list) ? list.filter((a): a is PluginAccountLinkAction => (ACCOUNT_LINK_ACTIONS as readonly unknown[]).includes(a)) : [];
  } catch { return []; }
}

/** Why `user` cannot act for `pluginId` now, or `null`. */
export function accountLinkAccountProblem(
  user: UserRow | undefined, pluginId: string,
): { code: 'account_inactive' | 'plugin_access_withdrawn'; text: string } | null {
  if (!user) return { code: 'account_inactive', text: 'the account no longer exists' };
  if (user.status !== 'active') return { code: 'account_inactive', text: 'the account is not active' };
  if (!freeAccountAllowed(user.id)) return { code: 'account_inactive', text: 'the account is suspended on this machine' };
  if (!userAllows(user, dbApi.listPermissionsForUser(user.id), `plugin:${pluginId}`)) {
    return { code: 'plugin_access_withdrawn', text: 'the account may not use this plugin' };
  }
  return null;
}

/** The state a link is in now, with the cause of a suspension or a revocation. */
export function accountLinkStatus(row: AccountLinkRow, now = Date.now()): { status: PluginAccountLinkStatus; reasonCode: PluginAccountLinkEndReason | null } {
  if (row.state === 'revoked') return { status: 'revoked', reasonCode: row.end_reason ?? 'plugin' };
  if (row.expires_at <= now) return { status: 'expired', reasonCode: null };
  if (row.state === 'pending') return { status: 'pending', reasonCode: null };
  if (pluginActivity(row.plugin_id) === 'inactive') return { status: 'suspended', reasonCode: 'plugin_inactive' };
  const problem = accountLinkAccountProblem(dbApi.getUserById(row.user_id), row.plugin_id);
  if (problem) return { status: 'suspended', reasonCode: problem.code };
  return { status: 'active', reasonCode: null };
}

export function projectAccountLink(row: AccountLinkRow, now = Date.now()): PluginAccountLink {
  const { status, reasonCode } = accountLinkStatus(row, now);
  return Object.freeze({
    id: row.id, userId: row.user_id, subject: row.subject, actions: actionsOf(row), status,
    days: row.days, reason: row.reason, requestedBy: row.requested_by, requestedAt: row.requested_at,
    acceptedBy: row.accepted_by, acceptedAt: row.accepted_at, expiresAt: row.expires_at, revokedAt: row.revoked_at,
    reasonCode,
  });
}

export function getAccountLinkRow(linkId: string): AccountLinkRow | undefined {
  return db.prepare('SELECT * FROM plugin_account_links WHERE id = ?').get(linkId) as AccountLinkRow | undefined;
}

export function listAccountLinkRows(filter: { pluginId?: string; userId?: string } = {}): AccountLinkRow[] {
  const where: string[] = [];
  const args: string[] = [];
  if (filter.pluginId !== undefined) { where.push('plugin_id = ?'); args.push(filter.pluginId); }
  if (filter.userId !== undefined) { where.push('user_id = ?'); args.push(filter.userId); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return db.prepare(`SELECT * FROM plugin_account_links ${clause} ORDER BY requested_at DESC, rowid DESC LIMIT ?`)
    .all(...args, LIST_LIMIT) as AccountLinkRow[];
}

/** The daemon's bus, read by the screens (`sse.ts`) and by the plugin holding the link (`account-link-events.ts`). */
export type AccountLinkBusEventName = 'requested' | 'accepted' | 'declined' | 'revoked' | 'suspended' | 'resumed';

function announce(event: AccountLinkBusEventName, row: AccountLinkRow, reasonCode: PluginAccountLinkEndReason | null): void {
  bus.publish({
    kind: 'account_link', event, linkId: row.id, pluginId: row.plugin_id, userId: row.user_id, subject: row.subject, reasonCode,
  });
}

export type AccountLinkRequestInput = {
  pluginId: string; userId: string; subject: string; actions: readonly PluginAccountLinkAction[];
  days: number; reason: string | null; requestedBy: string;
};

/**
 * Writes a `pending` request. A request still waiting for the same account and
 * subject is replaced (revoked as `plugin`): the holder answers the latest one
 * only. The caps count what is still waiting after that replacement.
 */
export function insertAccountLinkRequest(input: AccountLinkRequestInput, now = Date.now()): AccountLinkRow {
  const id = randomUUID();
  const replaced: AccountLinkRow[] = [];
  db.transaction(() => {
    db.prepare(`DELETE FROM plugin_account_links WHERE plugin_id = ? AND
      (CASE WHEN state = 'revoked' THEN revoked_at ELSE expires_at END) < ?`)
      .run(input.pluginId, now - ENDED_RETENTION_MS);
    replaced.push(...db.prepare(`SELECT * FROM plugin_account_links
      WHERE plugin_id = ? AND user_id = ? AND subject = ? AND state = 'pending' AND expires_at > ?`)
      .all(input.pluginId, input.userId, input.subject, now) as AccountLinkRow[]);
    for (const row of replaced) {
      db.prepare(`UPDATE plugin_account_links SET state = 'revoked', revoked_at = ?, end_reason = 'plugin' WHERE id = ?`).run(now, row.id);
    }
    const waiting = (where: string, value: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM plugin_account_links
      WHERE ${where} = ? AND state = 'pending' AND expires_at > ?`).get(value, now) as { n: number }).n;
    if (waiting('plugin_id', input.pluginId) >= ACCOUNT_LINK_MAX_PENDING_PER_PLUGIN) {
      throw new PluginAccountLinkError('quota_exceeded', `a plugin has at most ${ACCOUNT_LINK_MAX_PENDING_PER_PLUGIN} requests waiting`);
    }
    if (waiting('user_id', input.userId) >= ACCOUNT_LINK_MAX_PENDING_PER_ACCOUNT) {
      throw new PluginAccountLinkError('quota_exceeded', `an account has at most ${ACCOUNT_LINK_MAX_PENDING_PER_ACCOUNT} requests waiting`);
    }
    db.prepare(`INSERT INTO plugin_account_links
      (id, plugin_id, user_id, subject, actions, state, days, reason, requested_by, requested_at,
       accepted_by, accepted_at, expires_at, revoked_at, end_reason)
      VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL)`)
      .run(id, input.pluginId, input.userId, input.subject, JSON.stringify(input.actions), input.days, input.reason,
        input.requestedBy, now, now + ACCOUNT_LINK_PENDING_TTL_MS);
  }).immediate();
  for (const row of replaced) announce('revoked', { ...row, state: 'revoked', revoked_at: now, end_reason: 'plugin' }, 'plugin');
  const row = getAccountLinkRow(id)!;
  announce('requested', row, null);
  return row;
}

/** The pending request `linkId`, answerable by `holderId` only. Anything else reads as not found or forbidden. */
function answerable(linkId: string, holderId: string, now: number): AccountLinkRow {
  const row = getAccountLinkRow(linkId);
  if (!row) throw new PluginAccountLinkError('link_not_found', 'no link has this id');
  // Somebody else's request is not theirs to see: answered as if it did not exist.
  if (row.user_id !== holderId) throw new PluginAccountLinkError('link_not_found', 'no link has this id');
  if (row.state === 'revoked') throw new PluginAccountLinkError('link_revoked', 'the request was withdrawn or already answered');
  if (row.state === 'active') throw new PluginAccountLinkError('forbidden', 'the request was already accepted');
  if (row.expires_at <= now) throw new PluginAccountLinkError('link_expired', 'the request lapsed: the plugin must ask again');
  return row;
}

/**
 * The holder accepts: the link becomes active for the days it asked, from
 * now. An active link of the same plugin, account and subject ends here as
 * `replaced`: one generation at a time.
 */
export function acceptAccountLink(linkId: string, holderId: string, now = Date.now()): AccountLinkRow {
  const replaced: AccountLinkRow[] = [];
  let accepted!: AccountLinkRow;
  db.transaction(() => {
    const row = answerable(linkId, holderId, now);
    const problem = accountLinkAccountProblem(dbApi.getUserById(holderId), row.plugin_id);
    if (problem) throw new PluginAccountLinkError('account_inactive', problem.text);
    replaced.push(...db.prepare(`SELECT * FROM plugin_account_links
      WHERE plugin_id = ? AND user_id = ? AND subject = ? AND state = 'active' AND expires_at > ? AND id != ?`)
      .all(row.plugin_id, row.user_id, row.subject, now, row.id) as AccountLinkRow[]);
    for (const old of replaced) {
      db.prepare(`UPDATE plugin_account_links SET state = 'revoked', revoked_at = ?, end_reason = 'replaced' WHERE id = ?`).run(now, old.id);
    }
    const active = (db.prepare(`SELECT COUNT(*) AS n FROM plugin_account_links
      WHERE plugin_id = ? AND state = 'active' AND expires_at > ?`).get(row.plugin_id, now) as { n: number }).n;
    if (active >= ACCOUNT_LINK_MAX_ACTIVE) {
      throw new PluginAccountLinkError('quota_exceeded', `a plugin holds at most ${ACCOUNT_LINK_MAX_ACTIVE} active links`);
    }
    db.prepare(`UPDATE plugin_account_links SET state = 'active', accepted_by = ?, accepted_at = ?, expires_at = ? WHERE id = ?`)
      .run(holderId, now, now + row.days * DAY_MS, row.id);
    accepted = getAccountLinkRow(row.id)!;
  }).immediate();
  for (const old of replaced) announce('revoked', { ...old, state: 'revoked', revoked_at: now, end_reason: 'replaced' }, 'replaced');
  announce('accepted', accepted, null);
  return accepted;
}

/** The holder refuses: the request is revoked as `declined`. */
export function declineAccountLink(linkId: string, holderId: string, now = Date.now()): AccountLinkRow {
  let declined!: AccountLinkRow;
  db.transaction(() => {
    const row = answerable(linkId, holderId, now);
    db.prepare(`UPDATE plugin_account_links SET state = 'revoked', revoked_at = ?, end_reason = 'declined' WHERE id = ?`).run(now, row.id);
    declined = getAccountLinkRow(row.id)!;
  }).immediate();
  announce('declined', declined, 'declined');
  return declined;
}

/**
 * Ends a link that was waiting or accepted. `false` when it had already ended
 * (revoked or expired): a second revocation changes nothing and says so.
 */
export function revokeAccountLink(row: AccountLinkRow, reason: PluginAccountLinkEndReason, now = Date.now()): boolean {
  const changed = db.prepare(`UPDATE plugin_account_links SET state = 'revoked', revoked_at = ?, end_reason = ?
    WHERE id = ? AND state != 'revoked' AND expires_at > ?`).run(now, reason, row.id, now).changes > 0;
  if (changed) announce('revoked', { ...row, state: 'revoked', revoked_at: now, end_reason: reason }, reason);
  return changed;
}

/**
 * The plugin left: every link it held ends as `plugin_removed`. A
 * reinstallation starts with none, so no old acceptance acts for a package
 * the holder never saw.
 */
export function revokePluginAccountLinks(pluginId: string, now = Date.now()): string[] {
  const rows = db.prepare(`SELECT * FROM plugin_account_links WHERE plugin_id = ? AND state != 'revoked' AND expires_at > ?`)
    .all(pluginId, now) as AccountLinkRow[];
  const revoked = rows.filter((row) => revokeAccountLink(row, 'plugin_removed', now));
  forgetAnnouncedSuspension(pluginId);
  return revoked.map((row) => row.id);
}

/**
 * Plugins whose accepted links were announced suspended in this process. A
 * resumption is announced for them only: the first pass after a restart
 * activates every plugin, and none of their links had been suspended.
 */
const announcedSuspended = new Set<string>();

function forgetAnnouncedSuspension(pluginId: string): void {
  announcedSuspended.delete(pluginId);
}

/** The plugin stopped (`active: false`) or started again being active: its accepted links say so. */
export function announceAccountLinkActivity(pluginId: string, active: boolean, now = Date.now()): string[] {
  if (active && !announcedSuspended.has(pluginId)) return [];
  if (active) announcedSuspended.delete(pluginId);
  else announcedSuspended.add(pluginId);
  const rows = db.prepare(`SELECT * FROM plugin_account_links WHERE plugin_id = ? AND state = 'active' AND expires_at > ?`)
    .all(pluginId, now) as AccountLinkRow[];
  for (const row of rows) announce(active ? 'resumed' : 'suspended', row, active ? null : 'plugin_inactive');
  return rows.map((row) => row.id);
}

/** Test seam: forget what this process announced. */
export function resetAccountLinkAnnouncements(): void {
  announcedSuspended.clear();
}
