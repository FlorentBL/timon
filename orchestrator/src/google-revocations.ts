/**
 * Google revocations owed after a disconnect (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md
 * §6). The tokens to revoke are sealed alone in the connector's store, in the
 * same transaction that deletes the account and before Google is called; the
 * entry goes only once Google revoked every token. What a failure or a
 * stopped daemon leaves is sent by the core sweep (`google-retention.ts`),
 * the connector module on or off.
 */
import { z } from 'zod';
import { dbApi } from './db.js';
import { isSealed } from './secrets/box.js';
import { vaultEnabled } from './secrets/availability.js';
import { openWithVault, pluginKvIdentity, sealWithVault } from './secrets/store.js';
import { createNotification } from './notifications.js';

/**
 * The connector's store (`plugin_kv`): its accounts, and the revocations owed
 * after a disconnect, which the core retries even with the connector off.
 */
export const GOOGLE_ACCOUNTS_STORE = '@timon/google-accounts';

export const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const REVOKE_TIMEOUT_MS = 10_000;
const REVOCATIONS = '@settings/revocations/';
/** Past this, a token Google could never be reached for is left to the person (their Google account page). */
const REVOCATION_GIVE_UP_MS = 30 * 86_400_000;
const RETRY_BASE_MS = 5 * 60_000;
const RETRY_MAX_MS = 6 * 3_600_000;

export type RevocationError = 'network' | `http_${number}`;
export type RevokeOutcome = { ok: true } | { ok: false; error: RevocationError };

/**
 * Asks Google to revoke a token. `invalid_token` means it is already dead
 * (revoked by the person, expired): nothing is left to revoke. Never logs
 * nor returns the token or Google's body.
 */
export async function revokeGoogleToken(token: string): Promise<RevokeOutcome> {
  let res: Response;
  try {
    res = await fetch(GOOGLE_REVOKE_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
      signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, error: 'network' };
  }
  if (res.ok) {
    await res.body?.cancel().catch(() => undefined);
    return { ok: true };
  }
  let code = '';
  try { code = String(((await res.json()) as { error?: unknown }).error ?? ''); } catch { /* not JSON */ }
  if (res.status === 400 && code === 'invalid_token') return { ok: true };
  return { ok: false, error: `http_${res.status}` };
}

/* ── Revocations owed ──────────────────────────────────────────────────── */

const pendingSchema = z.object({
  account: z.string(),
  email: z.string(),
  connected_by: z.string().nullable(),
  tokens: z.array(z.string()),
  attempts: z.number(),
  created_at: z.number(),
  next_at: z.number(),
});
export type PendingRevocation = z.infer<typeof pendingSchema>;

const keyOf = (account: string): string => `${REVOCATIONS}${account}`;

/** Tests and the sweep: writes an entry as is. */
export function saveRevocation(p: PendingRevocation): void {
  const key = keyOf(p.account);
  dbApi.pluginKvSet(GOOGLE_ACCOUNTS_STORE, key, sealWithVault(JSON.stringify(p), pluginKvIdentity(GOOGLE_ACCOUNTS_STORE, key)));
}

function openRevocation(key: string, value: string): PendingRevocation | null {
  if (!isSealed(value)) return null;
  try {
    const parsed = pendingSchema.safeParse(JSON.parse(openWithVault(value, pluginKvIdentity(GOOGLE_ACCOUNTS_STORE, key))));
    return parsed.success ? parsed.data : null;
  } catch {
    return null; // an unopenable row waits for its key
  }
}

function readRevocation(account: string): PendingRevocation | null {
  if (!vaultEnabled()) return null;
  const value = dbApi.pluginKvGet(GOOGLE_ACCOUNTS_STORE, keyOf(account));
  return value === undefined ? null : openRevocation(keyOf(account), value);
}

function pendingRevocations(): PendingRevocation[] {
  if (!vaultEnabled()) return [];
  const out: PendingRevocation[] = [];
  for (const row of dbApi.pluginKvList(GOOGLE_ACCOUNTS_STORE, REVOCATIONS)) {
    const p = openRevocation(row.key, row.value);
    if (p) out.push(p);
  }
  return out;
}

function dropRevocation(account: string): void {
  dbApi.pluginKvDelete(GOOGLE_ACCOUNTS_STORE, keyOf(account));
}

export function revocationAnchor(account: string): string {
  return `google-revocation:${account}`;
}

/**
 * Records that `tokens` must be revoked, due at once. A disconnect calls it
 * in the same transaction that deletes the account, BEFORE asking Google: a
 * daemon stopping in between leaves the entry, and the sweep's first tick
 * after the restart sends it. Tokens still owed from an earlier disconnect of
 * the same account are kept with the new ones.
 */
export function sealGoogleRevocation(
  owed: { account: string; email: string; connected_by: string | null; tokens: readonly string[] },
  now: number = Date.now(),
): void {
  const earlier = readRevocation(owed.account);
  const tokens = [...new Set([...(earlier?.tokens ?? []), ...owed.tokens])];
  saveRevocation({
    account: owed.account, email: owed.email, connected_by: owed.connected_by, tokens,
    attempts: 0, created_at: now, next_at: now,
  });
}

/** Accounts whose revocation is being sent: the sweep leaves them to the caller. */
const inFlight = new Set<string>();

/** Revokes each token; returns those Google could not be reached for, and the last error. */
async function revokeAll(tokens: readonly string[]): Promise<{ left: string[]; error: RevocationError | null }> {
  const left: string[] = [];
  let error: RevocationError | null = null;
  for (const token of tokens) {
    const outcome = await revokeGoogleToken(token);
    if (!outcome.ok) { left.push(token); error = outcome.error; }
  }
  return { left, error };
}

/**
 * Sends the revocation owed for `account`. The entry goes only once every
 * token is revoked; otherwise it keeps the tokens left, due later (5 min ×
 * 2^n, 6 h at most). Re-read after the network: what was sealed meanwhile stays.
 */
async function sendRevocation(p: PendingRevocation, now: number): Promise<{ left: string[]; error: RevocationError | null; entry: PendingRevocation | null }> {
  inFlight.add(p.account);
  try {
    const result = await revokeAll(p.tokens);
    const done = new Set(p.tokens.filter((t) => !result.left.includes(t)));
    const current = readRevocation(p.account);
    const tokens = current ? current.tokens.filter((t) => !done.has(t)) : [];
    if (!tokens.length) {
      dropRevocation(p.account);
      return { ...result, entry: null };
    }
    const base = current ?? p;
    const attempts = base.attempts + 1;
    const entry = { ...base, tokens, attempts, next_at: now + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (attempts - 1)) };
    saveRevocation(entry);
    return { ...result, entry };
  } finally {
    inFlight.delete(p.account);
  }
}

/** Sends the revocation `sealGoogleRevocation` recorded for `account`, now. */
export async function revokeSealedGoogleTokens(account: string, now: number = Date.now()): Promise<{ left: string[]; error: RevocationError | null }> {
  const p = readRevocation(account);
  if (!p) return { left: [], error: null };
  const { left, error } = await sendRevocation(p, now);
  return { left, error };
}

/** Retries the revocations still owed, a stopped daemon's included. Run by the sweep; never throws. */
export async function retryGoogleRevocations(now: number = Date.now()): Promise<{ revoked: number; left: number }> {
  let revoked = 0;
  let left = 0;
  for (const p of pendingRevocations()) {
    if (p.next_at > now || inFlight.has(p.account)) { left++; continue; }
    let entry: PendingRevocation | null;
    try {
      ({ entry } = await sendRevocation(p, now));
    } catch (err) {
      console.warn(`[google-revocations] revocation of account ${p.account} not retried: ${(err as Error).message}`);
      left++;
      continue;
    }
    if (!entry) { revoked++; continue; }
    if (now - entry.created_at > REVOCATION_GIVE_UP_MS) {
      dropRevocation(entry.account);
      createNotification({
        type: 'action_required',
        title: `Remove Timon's access in your Google account (${entry.email})`,
        body: 'Google could not be reached for a month to revoke the access of a disconnected account. Remove "Timon" from the third-party apps of your Google account.',
        anchor: revocationAnchor(entry.account),
        ownerUserId: entry.connected_by,
      });
      continue;
    }
    left++;
  }
  return { revoked, left };
}

/** Tests: a fresh process, which sends nothing yet. */
export function resetGoogleRevocationsForTests(): void {
  inFlight.clear();
}
