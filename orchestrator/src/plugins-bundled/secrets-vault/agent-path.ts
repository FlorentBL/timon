/**
 * What the vault does for a mission while it runs (secrets refonte, lot 4):
 *
 *  - the opening card — a secret a mission created (or asked for as
 *    `persistent`) has no recipient yet, and the conversation says so, with the
 *    gesture that opens it;
 *  - the message a running mission receives when a secret becomes received
 *    after its launch (its environment is fixed at the spawn);
 *  - `timon secret exec`: the values of the secrets the mission receives
 *    TODAY, resolved at the call, for the CLI process of that mission only.
 *
 * Every answer is computed by `computeEffective`, the code behind
 * `GET /api/secrets/effective` and the injection's own resolvers, so none of
 * these paths can say what the launch would not do. Nothing here carries a
 * value except `resolveExec`, whose result goes to one route and is never
 * logged.
 */
import { randomUUID } from 'node:crypto';
import { bus } from '../../bus.js';
import { db, dbApi, type MissionRow } from '../../db.js';
import { deliverLate } from '../../late-delivery.js';
import { computeEffective, type EffectiveSecrets } from '../../secrets/effective.js';
import { secretsChanged } from '../../secrets/expiry-notices.js';
import { expiredFor, isValidSecretName } from '../../secrets/resolve.js';
import { readSecretValue } from '../../secrets/store.js';
import type { BrokerCaller } from '../../secrets/broker.js';
import { callerFromMissionRow } from './caller.js';

export const SECRET_OPENING_EVENT = 'secret_opening';
export const SECRET_OPENING_RESOLVED_EVENT = 'secret_opening_resolved';
/** Written once per secret and mission: what makes "one message" true across restarts. */
export const SECRET_OPENED_NOTICE_EVENT = 'secret_opened_notice';

/** How many names one `secret exec` may ask for: a command line, not a dump of the vault. */
export const MAX_EXEC_NAMES = 32;

/** The effective answer for one mission, the very one the route gives it. */
export function effectiveForCaller(caller: BrokerCaller, now?: number): EffectiveSecrets {
  return computeEffective({
    secrets: dbApi.listSecrets(),
    target: { agent: caller.agent ?? null, project: caller.project ?? null, backend: null, now },
    lastUsed: dbApi.secretLastUsed(),
  });
}

// ─── the opening card ───────────────────────────────────────────────────────

/** The card as the conversation shows it. Never a value. */
export type SecretOpeningView = {
  id: string;
  secretId: string;
  missionId: string;
  agent: string;
  name: string;
  /** The mission's project, null when it has none (no "to the project" button). */
  project: string | null;
  status: 'pending' | 'opened' | 'deleted';
  createdAt: number;
  resolvedAt: number | null;
};

function publish(missionId: string, type: string, payload: object): void {
  const row = dbApi.insertEvent(missionId, type, payload);
  bus.publish({ kind: 'event', missionId, type, timestamp: row.timestamp, payload });
}

/**
 * Puts the card in the conversation of `mission`: `secret` exists and nobody
 * receives it. Skipped when it already has a recipient (nothing to open), and
 * never throws — a card that cannot be drawn must not undo the deposit.
 */
export function raiseOpeningCard(secret: { id: string; name: string }, mission: MissionRow, now = Date.now()): void {
  try {
    const row = dbApi.getSecret(secret.id);
    if (!row || row.grants.length > 0) return;
    const view: SecretOpeningView = {
      id: randomUUID(),
      secretId: secret.id,
      missionId: mission.id,
      agent: mission.agent_name,
      name: secret.name,
      project: callerFromMissionRow(mission).project ?? null,
      status: 'pending',
      createdAt: now,
      resolvedAt: null,
    };
    publish(mission.id, SECRET_OPENING_EVENT, view);
  } catch (e) {
    console.warn(`[secrets] opening card not raised: ${(e as Error).message}`);
  }
}

const pendingCardsStmt = db.prepare(
  `SELECT mission_id, json_extract(payload, '$.id') AS card_id FROM events
    WHERE type = ? AND json_extract(payload, '$.secretId') = ?
      AND NOT EXISTS (
        SELECT 1 FROM events r WHERE r.mission_id = events.mission_id AND r.type = ?
          AND json_extract(r.payload, '$.id') = json_extract(events.payload, '$.id'))`,
);

/** Closes every card still waiting for `secretId`: it has a recipient now, or it is gone. */
export function closeOpeningCards(secretId: string, status: 'opened' | 'deleted', now = Date.now()): void {
  const cards = pendingCardsStmt.all(SECRET_OPENING_EVENT, secretId, SECRET_OPENING_RESOLVED_EVENT) as { mission_id: string; card_id: string }[];
  for (const card of cards) publish(card.mission_id, SECRET_OPENING_RESOLVED_EVENT, { id: card.card_id, status, resolvedAt: now });
}

// ─── a secret that reaches a running mission ────────────────────────────────

/** The running missions that receive `secretId` in their environment right now. */
export function receiversOf(secretId: string, now = Date.now()): Set<string> {
  const receivers = new Set<string>();
  const secrets = dbApi.listSecrets();
  if (!secrets.some((row) => row.id === secretId)) return receivers;
  for (const mission of dbApi.listRunningMissions()) {
    const caller = callerFromMissionRow(mission);
    if (!caller.agent) continue;
    const { effective } = computeEffective({ secrets, target: { agent: caller.agent, project: caller.project ?? null, backend: null, now }, lastUsed: new Map() });
    if (effective.some((entry) => entry.secret_id === secretId && entry.usage === 'inject')) receivers.add(mission.id);
  }
  return receivers;
}

const noticeSentStmt = db.prepare(
  `SELECT 1 FROM events WHERE mission_id = ? AND type = ? AND json_extract(payload, '$.secretId') = ? LIMIT 1`,
);

export function openedNotice(name: string): string {
  return `[secret opened] \`${name}\` is now open to you. It will be in your environment at your next launch. `
    + `To use it now: \`timon secret exec ${name} -- <command>\`. The value is never in this message.`;
}

/**
 * A mutation of `secretId` is done: close its cards, and tell each running
 * mission that did not receive it before and does now. `before` is what
 * `receiversOf` answered ahead of the change — a mission that already had it at
 * its launch hears nothing, and neither does one told earlier.
 */
export function afterSecretChange(
  secretId: string,
  before: ReadonlySet<string>,
  deliver: (missionId: string, text: string) => void = deliverLate,
  now = Date.now(),
): void {
  // An end date extended, lifted or deleted closes its card now, not at the next hourly pass.
  secretsChanged();
  try {
    const row = dbApi.getSecret(secretId);
    if (!row) { closeOpeningCards(secretId, 'deleted', now); return; }
    if (row.grants.length > 0) closeOpeningCards(secretId, 'opened', now);
    for (const missionId of receiversOf(secretId, now)) {
      if (before.has(missionId)) continue;
      if (noticeSentStmt.get(missionId, SECRET_OPENED_NOTICE_EVENT, secretId)) continue;
      dbApi.insertEvent(missionId, SECRET_OPENED_NOTICE_EVENT, { secretId, name: row.name });
      deliver(missionId, openedNotice(row.name));
    }
  } catch (e) {
    // The change itself is made: a notice that fails must not turn it into an error.
    console.warn(`[secrets] opening follow-up failed: ${(e as Error).message}`);
  }
}

/** Runs `change` and its follow-up. `secretId` is null for a creation (nobody had it before). */
export function watchSecretChange<T extends { id: string }>(
  secretId: string | null,
  change: () => T,
  deliver?: (missionId: string, text: string) => void,
): T {
  let before = new Set<string>();
  if (secretId) {
    try { before = receiversOf(secretId); } catch { /* the follow-up then tells at worst once more */ }
  }
  const result = change();
  afterSecretChange(result.id, before, deliver);
  return result;
}

// ─── timon secret exec ──────────────────────────────────────────────────────

export type ExecDenial = {
  name: string;
  code: 'secret_not_granted' | 'secret_expired' | 'secret_broker_only';
  message: string;
};

export type ExecResolution =
  | { ok: true; env: Record<string, string>; secrets: { id: string; name: string }[] }
  | { ok: false; denied: ExecDenial[]; ids: Map<string, string> };

/**
 * The values `caller` may have NOW. All or nothing: a command that runs without
 * one of the variables it asked for fails somewhere less readable than here.
 * Rights are resolved at the call — not at the launch — with the injection's
 * resolvers, so an expired key is refused and a freshly opened one is served.
 *
 * A name the mission cannot see answers the same sentence whether it exists or
 * not: only a secret of its own project is named as existing (`not_received`).
 */
export function resolveExec(caller: BrokerCaller, names: readonly string[], now = Date.now()): ExecResolution {
  const rows = dbApi.listSecrets();
  const target = { agent: caller.agent ?? null, project: caller.project ?? null, backend: null, now };
  const view = computeEffective({ secrets: rows, target, lastUsed: new Map() });
  const denied: ExecDenial[] = [];
  const ids = new Map<string, string>();
  const granted: { id: string; name: string }[] = [];
  for (const name of new Set(names)) {
    const hit = view.effective.find((entry) => entry.name === name && entry.usage === 'inject');
    if (hit && isValidSecretName(name)) { granted.push({ id: hit.secret_id, name }); continue; }
    const broker = view.effective.find((entry) => entry.name === name && entry.usage === 'broker');
    if (broker) {
      ids.set(name, broker.secret_id);
      denied.push({ name, code: 'secret_broker_only', message: `${name} is a brokered secret: its value never enters a process. Call the service with timon_http_call, identity ${name}.` });
      continue;
    }
    const lapsed = expiredFor({ ...target, mode: 'inject', name, secrets: rows })[0];
    if (lapsed) {
      ids.set(name, lapsed.id);
      denied.push({ name, code: 'secret_expired', message: `${name} has expired and is no longer open to you. Ask the human to extend or replace it.` });
      continue;
    }
    const known = view.not_received.find((entry) => entry.name === name);
    if (known) ids.set(name, known.secret_id);
    denied.push({
      name,
      code: 'secret_not_granted',
      message: known
        ? `${name} exists in your project but is not open to you (${known.reason}). Ask the human to open it to this agent or the project.`
        : `${name} is not open to you. Ask the human to open it to this agent or the project, or deposit your own with secret_request.`,
    });
  }
  if (denied.length > 0) return { ok: false, denied, ids };
  const env: Record<string, string> = {};
  for (const secret of granted) env[secret.name] = readSecretValue(secret.id);
  return { ok: true, env, secrets: granted };
}
