/**
 * Who allowed a plugin to start missions, kept by the daemon so a plugin job's
 * mission runs on THAT person's subscription (`backends/account-launch.ts`).
 *
 * `pluginPolicy.spawn.approved` stays a list of ids in timon.config.json: a
 * hand-edited file keeps parsing, and the file is not where a person's id
 * belongs. The approver lives here instead, written by every gesture that
 * approves: the install sheet's "Start missions" box, the plugin's sheet, the
 * bell, and `timon plugin add --approve-spawn`, which stands for a superadmin
 * of the instance (`operatorSpawnApprover`). An approval given from the app
 * before this table existed gets its approver back from the audit log
 * (`backfillPluginSpawnApprovers`). One with no approver at all (written by
 * hand) falls back to the instance's single superadmin.
 *
 * A record only counts while the id is approved in the live policy, and only
 * lives while the id is approved in the FILE: an approval withdrawn by any path
 * (sheet, uninstall, hand edit) takes the approver with it, and
 * `sweepPluginSpawnApprovers` runs at each loader pass so a later approval by
 * someone else never inherits it. Compared with the file rather than the live
 * copy because a CLI approval only reaches the live policy at the next restart:
 * its approver must be there when it does.
 *
 * A plugin allowed by its signature alone (`autoApproveSigned`) never enters
 * that list, yet on an instance with several superadmins nobody could be named
 * for it. Its approver is recorded with the `signature` basis instead
 * (`POST /api/plugins/-/rights/:id/spawn-approver`, `timon plugin add
 * --approver`) and counts only while the signature stands for the consent.
 *
 * The same person is who the plugin's missions ACT as on Timon's API
 * (`pluginMissionAccount`): an agent keeps its rights however it is started. The
 * mission stays the plugin's, and the plugin's own code gains nothing.
 */
import { CONFIG_FILE, config, loadConfig } from '../config/load.js';
import { db, dbApi, setPluginMissionAccount, type UserRow } from '../db.js';
import { mountedPluginStanding, pluginSpawnGrant } from './policy.js';

db.exec(`
CREATE TABLE IF NOT EXISTS plugin_spawn_approvers (
  plugin_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  approved_at INTEGER NOT NULL
);
`);
// What the record stands on: an `approval` (the id in `spawn.approved`) or the
// `signature` of a plugin that `autoApproveSigned` lets start missions, which
// never enters the list. Additive, so an older build still reads the table.
if (!(db.prepare('PRAGMA table_info(plugin_spawn_approvers)').all() as { name: string }[]).some((c) => c.name === 'basis')) {
  db.exec(`ALTER TABLE plugin_spawn_approvers ADD COLUMN basis TEXT NOT NULL DEFAULT 'approval'`);
}

export type SpawnApproverBasis = 'approval' | 'signature';

export function recordPluginSpawnApprover(pluginId: string, userId: string, basis: SpawnApproverBasis = 'approval'): void {
  db.prepare(`INSERT INTO plugin_spawn_approvers (plugin_id, user_id, approved_at, basis) VALUES (?, ?, ?, ?)
    ON CONFLICT(plugin_id) DO UPDATE SET user_id = excluded.user_id, approved_at = excluded.approved_at, basis = excluded.basis`)
    .run(pluginId, userId, Date.now(), basis);
}

export function forgetPluginSpawnApprover(pluginId: string): void {
  db.prepare('DELETE FROM plugin_spawn_approvers WHERE plugin_id = ?').run(pluginId);
}

/**
 * Drops every record whose basis is gone: an `approval` whose id is no longer
 * approved, and a `signature` once `autoApproveSigned` is off in the file or
 * the package mounted now no longer carries a signature (or never declared the
 * permission). A package not mounted yet keeps its record: the sweep runs
 * before the plugins load, and a CLI choice made at install waits for them.
 */
export function forgetPluginSpawnApproversNotIn(approved: readonly string[], autoApproveSigned = true): void {
  const rows = db.prepare('SELECT plugin_id, basis FROM plugin_spawn_approvers').all() as { plugin_id: string; basis: string }[];
  for (const { plugin_id: id, basis } of rows) {
    if (basis === 'signature') {
      const standing = mountedPluginStanding(id);
      const vouched = standing !== undefined && standing.trust !== 'unsigned' && standing.declaresSpawn;
      if (!autoApproveSigned || (standing !== undefined && !vouched)) forgetPluginSpawnApprover(id);
    } else if (!approved.includes(id)) {
      forgetPluginSpawnApprover(id);
    }
  }
}

/**
 * Audit rows that approved or withdrew a plugin's missions from the app. They
 * were written before this table existed, so they still name the person behind
 * an approval given back then.
 */
const SPAWN_AUDIT_SQL = `SELECT user_id, action, at FROM audit_log
  WHERE ((action = 'plugins.policy.grant' OR action = 'plugins.policy.withdraw') AND target = ?)
     OR (action = 'plugins.spawn.approve' AND target = ?)
  ORDER BY at DESC, rowid DESC LIMIT 1`;

/**
 * Names the approver of an approval that has none, from the audit log: an
 * approval given from the app before approvers were recorded would otherwise
 * stay nameless, and on an instance with several superadmins its missions are
 * refused while the app shows the right as granted, with nothing left to
 * approve. Only the latest gesture counts, and only if it approved and its
 * author is still an active account: a withdrawal or a departed person names
 * nobody, and the launch falls back as for a hand-written approval.
 */
export function backfillPluginSpawnApprovers(approved: readonly string[]): void {
  const known = new Set((db.prepare('SELECT plugin_id FROM plugin_spawn_approvers').all() as { plugin_id: string }[])
    .map((row) => row.plugin_id));
  const latest = db.prepare(SPAWN_AUDIT_SQL);
  const insert = db.prepare('INSERT OR IGNORE INTO plugin_spawn_approvers (plugin_id, user_id, approved_at) VALUES (?, ?, ?)');
  for (const id of approved) {
    if (known.has(id)) continue;
    const row = latest.get(`${id}:missions:spawn`, id) as { user_id: string | null; action: string; at: number } | undefined;
    if (!row?.user_id || row.action === 'plugins.policy.withdraw') continue;
    if (dbApi.getUserById(row.user_id)?.status !== 'active') continue;
    insert.run(id, row.user_id, row.at);
  }
}

/**
 * Drops every record whose id the file no longer approves, and names from the
 * audit log the approver of an approval that has none. An unreadable file says
 * nothing about what the operator meant: nothing moves.
 */
export function sweepPluginSpawnApprovers(file: string = CONFIG_FILE): void {
  let approved: readonly string[];
  let autoApproveSigned: boolean;
  try {
    const { spawn } = loadConfig(file, { readonly: true }).pluginPolicy;
    approved = spawn.approved;
    autoApproveSigned = spawn.autoApproveSigned;
  } catch { return; }
  forgetPluginSpawnApproversNotIn(approved, autoApproveSigned);
  backfillPluginSpawnApprovers(approved);
}

/**
 * The user who allowed this plugin to start missions, while that approval
 * stands: an `approval` record while the id is approved, a `signature` record
 * while the signature stands for the consent (`pluginSpawnGrant`). A record
 * whose basis is gone names nobody, even before the sweep removes it.
 */
export function pluginSpawnApprover(pluginId: string): string | null {
  const row = db.prepare('SELECT user_id, basis FROM plugin_spawn_approvers WHERE plugin_id = ?')
    .get(pluginId) as { user_id: string; basis: string } | undefined;
  if (!row) return null;
  const standing = row.basis === 'signature'
    ? pluginSpawnGrant(pluginId) === 'signed'
    : config().pluginPolicy.spawn.approved.includes(pluginId);
  return standing ? row.user_id : null;
}

/**
 * What a new record for this plugin stands on, or `null` when it may not start
 * missions at all (refused, or not allowed yet): the file's approval first, the
 * signature otherwise, so a later withdrawal of the approval leaves a signed
 * plugin with nobody named rather than with a stale record.
 */
export function spawnApproverBasis(pluginId: string): SpawnApproverBasis | null {
  const grant = pluginSpawnGrant(pluginId);
  if (grant === 'denied' || grant === 'none') return null;
  return config().pluginPolicy.spawn.approved.includes(pluginId) ? 'approval' : 'signature';
}

/**
 * The person whose subscription a plugin job's missions run on, as
 * `backends/account-launch.ts` names them: the recorded approver while their
 * account is active, else the instance's single superadmin. `null` when nobody
 * can be named (an approver gone, or several superadmins and no record): the
 * missions are then refused unless an instance account serves them.
 */
export function pluginSpawnPayer(pluginId: string): { email: string; userId: string } | null {
  const approverId = pluginSpawnApprover(pluginId);
  if (approverId) {
    const approver = dbApi.getUserById(approverId);
    return approver?.status === 'active' ? { email: approver.email, userId: approver.id } : null;
  }
  const sole = dbApi.countActiveSuperadmins() === 1 ? dbApi.getActiveSuperadmin() : undefined;
  return sole ? { email: sole.email, userId: sole.id } : null;
}

/**
 * The account a plugin's missions act as, read at each request of theirs. The
 * grant is asked first: `pluginSpawnPayer` falls back to the single superadmin
 * when no approver is recorded, and an approval withdrawn records none, so
 * without it the withdrawal would hand the missions left running to that
 * superadmin instead of ending their rights.
 */
export function pluginMissionAccount(pluginId: string): UserRow | null {
  const grant = pluginSpawnGrant(pluginId);
  if (grant === 'denied' || grant === 'none') return null;
  const payer = pluginSpawnPayer(pluginId);
  return payer ? dbApi.getUserById(payer.userId) ?? null : null;
}
setPluginMissionAccount(pluginMissionAccount);

/**
 * Whom `timon plugin add --approve-spawn` approves for. The CLI holds the
 * operator's shell, which no session names: it stands for a superadmin, the
 * one given (`--approver`, id or email), else the only one. Several and none
 * given cannot be decided here, and a plain user is never named this way, since
 * the CLI would spend a subscription its owner never agreed to.
 */
export type OperatorSpawnApprover =
  | { kind: 'named'; userId: string; email: string }
  /** No superadmin yet: the first account becomes the single one the launch falls back to. */
  | { kind: 'nobody' }
  | { kind: 'several'; emails: string[] }
  | { kind: 'unknown'; spec: string };

export function operatorSpawnApprover(spec?: string): OperatorSpawnApprover {
  const superadmins = dbApi.listUsers().filter((u) => u.is_superadmin && u.status === 'active');
  const named = (u: UserRow): OperatorSpawnApprover => ({ kind: 'named', userId: u.id, email: u.email });
  const wanted = spec?.trim();
  if (wanted) {
    const found = superadmins.find((u) => u.id === wanted || u.email.toLowerCase() === wanted.toLowerCase());
    return found ? named(found) : { kind: 'unknown', spec: wanted };
  }
  const [only, ...others] = superadmins;
  if (!only) return { kind: 'nobody' };
  if (!others.length) return named(only);
  return { kind: 'several', emails: superadmins.map((u) => u.email) };
}
