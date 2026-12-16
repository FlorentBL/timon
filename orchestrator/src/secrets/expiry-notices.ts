/**
 * Tells the operator a secret is about to end, before a mission fails for it.
 *
 * Three moments per end date: a week before, the day before, and once it has
 * ended. Each one raises a single card in the notification centre; the next
 * moment replaces it, and extending or lifting the end date, or deleting the
 * secret, closes it. What was already said is kept in the settings table per
 * secret and per end date, so a restart does not repeat it and a new end date
 * starts over.
 */
import { dbApi, type SecretWithGrants } from '../db.js';
import { daemonMessage, type DaemonMessage } from '../daemon-message.js';
import { expiryOf } from './resolve.js';

const DAY_MS = 24 * 60 * 60 * 1000;
export const EXPIRY_NOTICE_PREFIX = 'secrets.expiry_notice.';
export const EXPIRY_ANCHOR_PREFIX = 'secret-expiry:';

export type ExpiryStage = 'week' | 'day' | 'ended';

/** The moment `at` falls in for an end date, or null when it is still far off. */
export function expiryStage(expiresAt: number, now: number): ExpiryStage | null {
  if (expiresAt <= now) return 'ended';
  if (expiresAt - now <= DAY_MS) return 'day';
  if (expiresAt - now <= 7 * DAY_MS) return 'week';
  return null;
}

/** How a card reaches the centre; injectable for the tests. */
export type ExpiryNotices = {
  raise(anchor: string, title: string, body: string, message: DaemonMessage): void;
  resolve(anchor: string): void;
};

export function expiryNotice(name: string, stage: ExpiryStage, expiresAt: number, now: number): { title: string; body: string; message: DaemonMessage } {
  const days = Math.max(1, Math.ceil((expiresAt - now) / DAY_MS));
  const date = new Date(expiresAt).toISOString().slice(0, 10);
  if (stage === 'ended') {
    return {
      title: `Secret ${name} has ended`,
      body: `Since ${date}, no mission, plugin or call made by Timon receives ${name}. Open **Secrets** to extend it, or delete it if it is no longer needed.`,
      // The end date travels as a timestamp: the webview writes it in the reader's language.
      message: daemonMessage('secret_expiry_ended', { name, at: expiresAt }),
    };
  }
  return {
    title: `Secret ${name} ends in ${days} ${days === 1 ? 'day' : 'days'}`,
    body: `After ${date}, nobody receives ${name}. Open **Secrets** to extend it, or replace it if its provider gave you a new one.`,
    message: daemonMessage('secret_expiry_soon', { name, days, at: expiresAt }),
  };
}

const RANK: Record<ExpiryStage, number> = { week: 0, day: 1, ended: 2 };

/**
 * One pass over the vault. Returns the cards raised, for the logs and the tests.
 * Synchronous, so two passes never race on the settings keys.
 */
export function checkSecretExpiries(notices: ExpiryNotices, now: number = Date.now(), secrets: readonly SecretWithGrants[] = dbApi.listSecrets()): string[] {
  const settings = dbApi.getAllSettings();
  const raised: string[] = [];
  const live = new Set<string>();
  for (const secret of secrets) {
    live.add(secret.id);
    const key = EXPIRY_NOTICE_PREFIX + secret.id;
    const anchor = EXPIRY_ANCHOR_PREFIX + secret.id;
    const said = settings[key] ?? null;
    const end = expiryOf(secret);
    const stage = end === null ? null : expiryStage(end, now);
    if (end === null || stage === null) {
      // Lifted, or moved far enough: what was said no longer holds.
      if (said) {
        dbApi.deleteSetting(key);
        notices.resolve(anchor);
      }
      continue;
    }
    const [saidStage, saidEnd] = (said ?? '').split('@');
    const sameEnd = saidEnd === String(end);
    if (sameEnd && saidStage && RANK[saidStage as ExpiryStage] >= RANK[stage]) continue;
    if (said) notices.resolve(anchor);
    const { title, body, message } = expiryNotice(secret.name, stage, end, now);
    notices.raise(anchor, title, body, message);
    dbApi.setSetting(key, `${stage}@${end}`);
    raised.push(`${secret.name}:${stage}`);
  }
  // A secret deleted while its card was open: close the card, forget the key.
  for (const key of Object.keys(settings)) {
    if (!key.startsWith(EXPIRY_NOTICE_PREFIX)) continue;
    const id = key.slice(EXPIRY_NOTICE_PREFIX.length);
    if (live.has(id)) continue;
    dbApi.deleteSetting(key);
    notices.resolve(EXPIRY_ANCHOR_PREFIX + id);
  }
  return raised;
}

/** Set by the vault module while it runs: a change to a secret re-reads the end dates at once. */
let onChange: (() => void) | null = null;

export function setExpiryCheck(check: (() => void) | null): void {
  onChange = check;
}

/** A secret was written or deleted. Never throws: the change itself is made. */
export function secretsChanged(): void {
  try { onChange?.(); } catch { /* the hourly pass catches up */ }
}
