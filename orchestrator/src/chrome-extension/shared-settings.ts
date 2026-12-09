/**
 * The autonomous-agent settings a person shares across their Chrome profiles.
 *
 * The choice stays in the extension: this table only REMEMBERS what the person decided in one profile so that a new
 * profile starts from it and a change made in one reaches the others. Nothing here changes a choice by itself (a person who never chose gets the defaults: on),
 * and no route outside the extension's own token reads or writes it, so an agent cannot enable its own access.
 * What is shared: the mode (on/off), "ask before each new site", "javascript_exec", the blocked sites. Not shared:
 * Timon's pause, the sites the person approved, the profile's name and account: they are about this window.
 * A profile that wants its own values says so in its settings and neither pushes nor reads.
 */
import { db } from '../db.js';
import { ensureExtensionSchema } from './store.js';

export const SHARED_BLOCKED_MAX = 500;
export type SharedBlocked = Record<string, { agent?: string; at?: string }>;
export type SharedSettings = { enabled: boolean; ask: boolean; javascript: boolean; blocked: SharedBlocked };
export type SharedState = { rev: number; settings: SharedSettings; updated_at: number };

let schemaReady = false;
function ensureSchema(): void {
  if (schemaReady) return;
  ensureExtensionSchema();
  db.exec(`
CREATE TABLE IF NOT EXISTS chrome_shared_agent_settings (
  user_id TEXT PRIMARY KEY,
  settings TEXT NOT NULL,
  rev INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS chrome_autonomy_consent (
  user_id TEXT PRIMARY KEY,
  consented_at INTEGER NOT NULL,
  version INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
`);
  schemaReady = true;
}

// Autonomous agents are ON until the person switches them off: a settings row only says otherwise once someone chose.
const DEFAULTS: SharedSettings = { enabled: true, ask: false, javascript: false, blocked: {} };

/** `null`: nobody ever shared anything, so a new profile keeps its own defaults. */
export function getSharedSettings(userId: string): SharedState | null {
  ensureSchema();
  const row = db.prepare(`SELECT settings, rev, updated_at FROM chrome_shared_agent_settings WHERE user_id = ?`).get(userId) as { settings: string; rev: number; updated_at: number } | undefined;
  if (!row) return null;
  let parsed: Partial<SharedSettings> = {};
  try { parsed = JSON.parse(row.settings) as Partial<SharedSettings>; } catch { /* a damaged row reads as the defaults */ }
  return { rev: row.rev, updated_at: row.updated_at, settings: { ...DEFAULTS, ...parsed } };
}

/** Merges the fields the extension sent (the others stay) and bumps the revision. Last write wins: the person is one at a time. */
export function putSharedSettings(userId: string, patch: Partial<SharedSettings>, now: number = Date.now()): SharedState {
  ensureSchema();
  return db.transaction(() => {
    const before = getSharedSettings(userId);
    const merged: SharedSettings = { ...(before?.settings ?? DEFAULTS), ...patch };
    const rev = (before?.rev ?? 0) + 1;
    db.prepare(`INSERT INTO chrome_shared_agent_settings (user_id, settings, rev, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET settings = excluded.settings, rev = excluded.rev, updated_at = excluded.updated_at`)
      .run(userId, JSON.stringify(merged), rev, now);
    return { rev, settings: merged, updated_at: now };
  })();
}

/** The wording the person agreed to changes the version: a person who agreed to an older text is asked again. */
export const AUTONOMY_CONSENT_VERSION = 1;

/** When the person explicitly accepted what autonomous agents may do, or null: they have not. */
export function autonomyConsent(userId: string): number | null {
  ensureSchema();
  const row = db.prepare(`SELECT consented_at, version FROM chrome_autonomy_consent WHERE user_id = ?`).get(userId) as { consented_at: number; version: number } | undefined;
  return row && row.version >= AUTONOMY_CONSENT_VERSION ? row.consented_at : null;
}

export class ConsentRequiredError extends Error {}

/**
 * The person's single switch for every profile that shares its settings. Switching ON needs the explicit consent, given once;
 * switching OFF never does. Only a signed-in person reaches this (the route refuses a mission, the daemon token and the
 * extension itself): an agent can never enable its own access.
 */
export function setAutonomyByPerson(userId: string, enabled: boolean, consent: boolean, now: number = Date.now()): SharedState {
  ensureSchema();
  if (enabled && autonomyConsent(userId) === null) {
    if (!consent) throw new ConsentRequiredError('consent_required');
    db.prepare(`INSERT INTO chrome_autonomy_consent (user_id, consented_at, version) VALUES (?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET consented_at = excluded.consented_at, version = excluded.version`).run(userId, now, AUTONOMY_CONSENT_VERSION);
  }
  return putSharedSettings(userId, { enabled }, now);
}
