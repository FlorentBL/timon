/**
 * Applications a person allowed "for this conversation" from a computer-use card: a grant
 * bound to ONE mission, read beside the agent's own list while that mission runs, and gone
 * once it ends. The agent's configuration is never written: another conversation of the same
 * agent does not get it, and nothing remains after this one.
 *
 * Own table, so a grant survives a daemon restart in the middle of a conversation; a row whose
 * mission is no longer running is never read, and is erased when the mission completes or the
 * next time it is looked up.
 */
import { bus, type BusEvent } from '../../bus.js';
import type { ComputerUseApp } from '../../agent-config.js';
import { isComputerUseMode } from '../../computer-use-mode.js';
import { db, dbApi } from '../../db.js';

export type ConversationGrant = {
  mission_id: string;
  agent: string;
  /** The application as the list holds it: its name as the system shows it. */
  app: string;
  /** Its other names (bundle identifier, executable), for the card and for overriding a listed alias. */
  aliases: string[];
  mode: ComputerUseApp['mode'];
  granted_at: number;
  granted_by: string | null;
};

let schemaReady = false;

function ensureSchema(): void {
  if (schemaReady) return;
  db.exec(`
CREATE TABLE IF NOT EXISTS computer_conversation_apps (
  mission_id TEXT NOT NULL,
  agent      TEXT NOT NULL,
  app        TEXT NOT NULL COLLATE NOCASE,
  aliases    TEXT NOT NULL,
  mode       TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  granted_by TEXT,
  PRIMARY KEY (mission_id, app)
);
`);
  schemaReady = true;
}

const norm = (value: string): string => value.trim().toLowerCase().replace(/\.exe$/, '');

/** Records (or changes the mode of) an application allowed for this mission only. */
export function grantForConversation(input: Omit<ConversationGrant, 'granted_at'> & { granted_at?: number }): void {
  ensureSchema();
  db.prepare(
    `INSERT INTO computer_conversation_apps (mission_id, agent, app, aliases, mode, granted_at, granted_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(mission_id, app) DO UPDATE SET mode = excluded.mode, aliases = excluded.aliases, granted_at = excluded.granted_at, granted_by = excluded.granted_by`,
  ).run(input.mission_id, input.agent, input.app.trim(), JSON.stringify(input.aliases), input.mode, input.granted_at ?? Date.now(), input.granted_by);
}

/** Erases every grant of a mission: its conversation is over. */
export function forgetConversationGrants(missionId: string): void {
  ensureSchema();
  db.prepare('DELETE FROM computer_conversation_apps WHERE mission_id = ?').run(missionId);
}

/**
 * The grants of a mission that still hold: the mission runs, and its agent is the one they were
 * given to. A grant of an ended mission is erased here, so a reopened conversation starts without it.
 */
export function conversationGrants(missionId: string, agent: string): ConversationGrant[] {
  ensureSchema();
  const mission = dbApi.getMission(missionId);
  if (!mission || mission.status !== 'running') {
    forgetConversationGrants(missionId);
    return [];
  }
  const rows = db.prepare('SELECT * FROM computer_conversation_apps WHERE mission_id = ? AND agent = ? ORDER BY granted_at')
    .all(missionId, agent) as Array<Omit<ConversationGrant, 'aliases'> & { aliases: string }>;
  return rows.map((row) => {
    let aliases: string[] = [];
    try { const parsed = JSON.parse(row.aliases) as unknown; if (Array.isArray(parsed)) aliases = parsed.filter((v): v is string => typeof v === 'string'); } catch { /* none */ }
    return { ...row, aliases, mode: isComputerUseMode(row.mode) ? row.mode : 'foreground' };
  });
}

/**
 * The agent's list with this conversation's grants on top. A grant replaces a listed entry
 * naming the same application under any of its names: the desktop reads a background entry
 * first, so a conversation that was allowed the foreground must not keep it beside one.
 */
export function withConversationGrants(apps: readonly ComputerUseApp[], grants: readonly ConversationGrant[]): ComputerUseApp[] {
  if (!grants.length) return [...apps];
  const covered = new Set(grants.flatMap((grant) => [grant.app, ...grant.aliases].map(norm)));
  return [...apps.filter((entry) => !covered.has(norm(entry.app))), ...grants.map((grant) => ({ app: grant.app, mode: grant.mode }))];
}

let listening = false;

/** A conversation that ends takes its grants with it. */
export function forgetGrantsWhenMissionsEnd(): void {
  if (listening) return;
  listening = true;
  bus.on('event', (ev: BusEvent) => {
    if (ev.kind !== 'mission_complete') return;
    try { forgetConversationGrants(ev.missionId); } catch { /* the next read erases them */ }
  });
}
