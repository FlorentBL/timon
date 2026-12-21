/**
 * The Google accounts agents are connected to, and their tokens
 * (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §4–§5).
 *
 * One credential per account, not per MCP server: Gmail, Calendar and Drive
 * of one account share it. Each account is ONE sealed `plugin_kv` row, the
 * model of `mcp-oauth-store.ts`: never a file an agent's shell could read,
 * never a `secrets` row a mission could be granted.
 *
 *  - Key `@settings/accounts/<client id hash>/<sub>`: `@settings/` is the
 *    prefix a master-key rotation carries over, and the client id hash keeps
 *    the dev and the prod client's tokens apart (switching asks to reconnect,
 *    it never sends one client's token to the other). The envelope is bound to
 *    its key: a row cannot be moved under another account.
 *  - `sub` (from the id_token) is the account key, never the email. Outside
 *    the daemon an account is named by `accountId(sub)`, a digest.
 *  - A refresh refused with `invalid_grant` (revoked, password changed,
 *    7-day expiry while the consent screen is in Testing) turns the account
 *    `reconnect_required`, once, with one notification; a passing failure
 *    (network, 5xx) changes nothing.
 *  - One refresh at a time per account: three MCP servers share its token, and
 *    two concurrent refreshes would race to store theirs.
 *  - The vault off, nothing is read nor stored: the account answers
 *    "unavailable", never a token written in clear.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { dbApi } from '../../db.js';
import { isSealed } from '../../secrets/box.js';
import { vaultEnabled } from '../../secrets/availability.js';
import { openWithVault, pluginKvIdentity, sealWithVault } from '../../secrets/store.js';
import { createNotification, resolveAnchor } from '../../notifications.js';
import { OAuthRefreshError, refreshTokens, type OAuthTokens } from '../../oauth.js';
import { GOOGLE_ACCOUNTS_STORE } from '../../google-revocations.js';
import { clientIdHash, googleAgentClient, GOOGLE_OAUTH_METADATA, oauthClientOf } from './client.js';
import {
  GOOGLE_LEVELS, GOOGLE_SERVICES, fitLevels, grantedLevels, minLevel, parseGrantedScopes,
  type GoogleLevels, type GoogleService,
} from './scopes.js';
import type { GoogleIdentity } from './id-token.js';
import { emitGoogleAccountChanged } from './events.js';

export { GOOGLE_ACCOUNTS_STORE };
const PREFIX = '@settings/accounts/';

export type GoogleAccountState = 'connected' | 'reconnect_required';

/**
 * Why an account must be reconnected: Google refused its grant, it holds no
 * refresh token, a server still refused its fresh token, or it was connected
 * with another OAuth client than this build's.
 */
export type ReconnectReason = 'invalid_grant' | 'no_refresh_token' | 'unauthorized' | 'client_changed';

const levelSchema = z.enum(GOOGLE_LEVELS);
const storedSchema = z.object({
  sub: z.string().min(1),
  email: z.string(),
  tokens: z.object({
    access_token: z.string(),
    token_type: z.string().optional(),
    refresh_token: z.string().optional(),
    expires_at: z.number().optional(),
    scope: z.string().optional(),
  }),
  granted_scopes: z.array(z.string()),
  levels: z.object({ gmail: levelSchema, calendar: levelSchema, drive: levelSchema }),
  state: z.enum(['connected', 'reconnect_required']),
  reconnect_reason: z.enum(['invalid_grant', 'no_refresh_token', 'unauthorized', 'client_changed']).optional(),
  connected_at: z.number(),
  updated_at: z.number(),
  connected_by: z.string().nullable(),
});

type StoredAccount = z.infer<typeof storedSchema>;

/** What the routes and the other modules see of an account: no token. */
export type GoogleAccountView = {
  id: string;
  email: string;
  state: GoogleAccountState;
  reconnect_reason: ReconnectReason | null;
  /** The levels the person asked for. */
  levels: GoogleLevels;
  /** What Google granted, per service: the highest level whose scopes are all granted. */
  granted: GoogleLevels;
  /** Usable now: the lower of asked and granted. */
  effective: GoogleLevels;
  granted_scopes: string[];
  connected_at: number;
  updated_at: number;
};

export type GoogleAccountErrorCode = 'unavailable' | 'misconfigured' | 'not_connected' | 'reconnect_required' | 'upstream';

/** A refusal worded for a caller: a code and a sentence, never a token nor Google's body. */
export class GoogleAccountError extends Error {
  constructor(readonly code: GoogleAccountErrorCode, message: string) {
    super(message);
    this.name = 'GoogleAccountError';
  }
}

/** The opaque, stable id of an account: derived from `sub`, never `sub` itself. */
export function accountId(sub: string): string {
  return createHash('sha256').update(sub).digest('hex').slice(0, 16);
}

function keyOf(hash: string, sub: string): string {
  return `${PREFIX}${hash}/${sub}`;
}

function seal(key: string, account: StoredAccount): string {
  try {
    return sealWithVault(JSON.stringify(account), pluginKvIdentity(GOOGLE_ACCOUNTS_STORE, key));
  } catch {
    throw new GoogleAccountError('unavailable', 'The secrets vault is unavailable: Google tokens are stored nowhere else.');
  }
}

// Every read opens the row: an unopenable one is reported once per key and process.
const openWarned = new Set<string>();

function openRow(key: string, value: string): StoredAccount | null {
  if (!isSealed(value)) return null;
  try {
    const parsed = storedSchema.safeParse(JSON.parse(openWithVault(value, pluginKvIdentity(GOOGLE_ACCOUNTS_STORE, key))));
    openWarned.delete(key);
    return parsed.success ? parsed.data : null;
  } catch (error) {
    if (!openWarned.has(key)) {
      openWarned.add(key);
      // A vault error names no value; the key holds a digest and a sub, no secret.
      console.warn(`[google-connector] an account row cannot be opened (${(error as Error).message})`);
    }
    return null;
  }
}

function write(hash: string, account: StoredAccount): void {
  const key = keyOf(hash, account.sub);
  dbApi.pluginKvSet(GOOGLE_ACCOUNTS_STORE, key, seal(key, account));
}

type Row = { hash: string; account: StoredAccount };

function allRows(): Row[] {
  if (!vaultEnabled()) return [];
  const out: Row[] = [];
  for (const row of dbApi.pluginKvList(GOOGLE_ACCOUNTS_STORE, PREFIX)) {
    const rest = row.key.slice(PREFIX.length);
    const slash = rest.indexOf('/');
    if (slash <= 0) continue;
    const account = openRow(row.key, row.value);
    if (account) out.push({ hash: rest.slice(0, slash), account });
  }
  return out;
}

function currentHash(): string | null {
  const client = googleAgentClient();
  return client ? clientIdHash(client.clientId) : null;
}

function viewOf(account: StoredAccount, otherClient: boolean): GoogleAccountView {
  const granted = grantedLevels(account.granted_scopes);
  const effective = { ...granted };
  for (const service of GOOGLE_SERVICES) effective[service] = minLevel(account.levels[service], granted[service]);
  const state: GoogleAccountState = otherClient ? 'reconnect_required' : account.state;
  return {
    id: accountId(account.sub),
    email: account.email,
    state,
    reconnect_reason: otherClient ? 'client_changed' : account.state === 'reconnect_required' ? account.reconnect_reason ?? null : null,
    levels: { ...account.levels },
    granted,
    effective,
    granted_scopes: [...account.granted_scopes],
    connected_at: account.connected_at,
    updated_at: account.updated_at,
  };
}

/** Whether accounts can be read and stored: the vault holds them and nothing else does. */
export function googleAccountsStorable(): boolean {
  return vaultEnabled();
}

/**
 * Every account, sorted by email. One connected with another client than
 * this build's reads as `reconnect_required` (`client_changed`): its tokens
 * are never used, a new consent stores fresh ones under this client.
 */
export function listGoogleAccounts(): GoogleAccountView[] {
  const hash = currentHash();
  const bySub = new Map<string, GoogleAccountView>();
  for (const row of allRows()) {
    const ours = row.hash === hash;
    // This client's row wins over another client's for the same person.
    if (bySub.has(row.account.sub) && !ours) continue;
    bySub.set(row.account.sub, viewOf(row.account, !ours));
  }
  return [...bySub.values()].sort((a, b) => a.email.localeCompare(b.email));
}

/** One account by its opaque id, or null. */
export function getGoogleAccount(id: string): GoogleAccountView | null {
  return listGoogleAccounts().find((a) => a.id === id) ?? null;
}

/** The `sub` and email behind an opaque id, for a new consent of the same account. */
export function googleAccountIdentity(id: string): GoogleIdentity | null {
  for (const row of allRows()) {
    if (accountId(row.account.sub) === id) return { sub: row.account.sub, email: row.account.email };
  }
  return null;
}

/**
 * Who connected an account: `null` when nobody signed in did (a machine with
 * no account yet), `undefined` when the account is unknown. A plugin acting
 * for a person only reaches the accounts that person connected.
 */
export function googleAccountConnectedBy(id: string): string | null | undefined {
  for (const row of allRows()) {
    if (accountId(row.account.sub) === id) return row.account.connected_by;
  }
  return undefined;
}

function reconnectAnchor(sub: string): string {
  return `google-account:${accountId(sub)}`;
}

/**
 * Stores what a consent returned. The granted scopes are the response's
 * `scope` field (Google may grant less than asked); without one, RFC 6749
 * §5.1 says the grant equals the request. A response without a refresh token
 * keeps the account's previous one.
 */
export function saveGoogleConsent(input: {
  identity: GoogleIdentity;
  tokens: OAuthTokens;
  levels: GoogleLevels;
  requestedScopes: readonly string[];
  connectedBy: string | null;
  /** The consent asked everything: keep, per service, only what Google granted. */
  fitToGrant?: boolean;
}): GoogleAccountView {
  const hash = currentHash();
  if (!hash) throw new GoogleAccountError('unavailable', 'This build has no Google client.');
  if (!vaultEnabled()) throw new GoogleAccountError('unavailable', 'The secrets vault is unavailable: Google tokens are stored nowhere else.');
  const key = keyOf(hash, input.identity.sub);
  const stored = dbApi.pluginKvGet(GOOGLE_ACCOUNTS_STORE, key);
  const previous = stored ? openRow(key, stored) : null;
  const granted = parseGrantedScopes(input.tokens.scope);
  const grantedScopes = granted.length > 0 ? granted : parseGrantedScopes(input.requestedScopes.join(' '));
  const now = Date.now();
  const refresh = input.tokens.refresh_token ?? previous?.tokens.refresh_token;
  const account: StoredAccount = {
    sub: input.identity.sub,
    email: input.identity.email,
    tokens: { ...input.tokens, ...(refresh ? { refresh_token: refresh } : {}) },
    granted_scopes: grantedScopes,
    levels: input.fitToGrant ? fitLevels(input.levels, grantedLevels(grantedScopes)) : { ...input.levels },
    state: refresh ? 'connected' : 'reconnect_required',
    ...(refresh ? {} : { reconnect_reason: 'no_refresh_token' as const }),
    connected_at: previous?.connected_at ?? now,
    updated_at: now,
    connected_by: input.connectedBy ?? previous?.connected_by ?? null,
  };
  write(hash, account);
  if (account.state === 'connected') resolveAnchor(reconnectAnchor(account.sub));
  return viewOf(account, false);
}

/**
 * Lowers or keeps the levels of an account without a new consent: allowed
 * only when Google already granted every scope they need (the caller checks).
 */
export function setGoogleAccountLevels(id: string, levels: GoogleLevels): GoogleAccountView {
  const row = ownRow(id);
  const next: StoredAccount = { ...row.account, levels: { ...levels }, updated_at: Date.now() };
  write(row.hash, next);
  return viewOf(next, false);
}

function ownRow(id: string): Row {
  const hash = currentHash();
  if (!hash) throw new GoogleAccountError('unavailable', 'This build has no Google client.');
  if (!vaultEnabled()) throw new GoogleAccountError('unavailable', 'The secrets vault is unavailable: Google tokens are stored nowhere else.');
  const found = allRows().find((r) => accountId(r.account.sub) === id);
  if (!found) throw new GoogleAccountError('not_connected', 'This Google account is not connected.');
  if (found.hash !== hash) throw new GoogleAccountError('reconnect_required', 'This Google account must be reconnected.');
  return found;
}

/**
 * Turns an account `reconnect_required`, once: the person is told once per
 * account, not once per call. The relay calls it when a server still refuses
 * a freshly refreshed token (`unauthorized`).
 */
export function markGoogleReconnectRequired(id: string, reason: Exclude<ReconnectReason, 'client_changed'>): void {
  let row: Row;
  try {
    row = ownRow(id);
  } catch {
    return;
  }
  if (row.account.state === 'reconnect_required') return;
  write(row.hash, { ...row.account, state: 'reconnect_required', reconnect_reason: reason, updated_at: Date.now() });
  emitGoogleAccountChanged({ account: id, change: 'reconnect_required' });
  const client = googleAgentClient();
  createNotification({
    type: 'action_required',
    title: `Reconnect the Google account ${row.account.email}`,
    body: client?.testing
      ? 'Google asks to reconnect every 7 days while Timon\'s access is in review. Agents cannot use this account until then.'
      : 'Google no longer accepts Timon\'s access to this account. Agents cannot use it until it is reconnected.',
    anchor: reconnectAnchor(row.account.sub),
    ownerUserId: row.account.connected_by,
  });
}

/** An access token this close to its expiry is refreshed first. */
const EXPIRY_MARGIN_MS = 60_000;

const refreshing = new Map<string, Promise<string>>();

/**
 * A valid access token of an account, refreshed when it expires within a
 * minute, when `force` says the server refused it, or when the stored token is
 * still `rejected` (the one a server just refused). `rejected` is the safe form
 * of `force`: callers that were all refused the same token share one refresh,
 * and one that arrives after it finds the new token instead of starting a
 * second refresh. Throws a `GoogleAccountError`: `not_connected`,
 * `reconnect_required`, `unavailable` (no client, no vault) or `upstream`
 * (Google unreachable; nothing changed).
 */
export async function googleAccessToken(id: string, opts: { force?: boolean; rejected?: string } = {}): Promise<string> {
  const row = ownRow(id);
  if (row.account.state === 'reconnect_required') {
    throw new GoogleAccountError('reconnect_required', 'This Google account must be reconnected.');
  }
  const { tokens } = row.account;
  const fresh = tokens.expires_at === undefined || tokens.expires_at - EXPIRY_MARGIN_MS > Date.now();
  const refused = opts.force === true || (opts.rejected !== undefined && opts.rejected === tokens.access_token);
  if (fresh && !refused) return tokens.access_token;
  const lockKey = keyOf(row.hash, row.account.sub);
  const running = refreshing.get(lockKey);
  if (running) return running;
  const next = refreshAccount(id, row).finally(() => refreshing.delete(lockKey));
  refreshing.set(lockKey, next);
  return next;
}

async function refreshAccount(id: string, row: Row): Promise<string> {
  const client = googleAgentClient();
  if (!client) throw new GoogleAccountError('unavailable', 'This build has no Google client.');
  const refreshToken = row.account.tokens.refresh_token;
  if (!refreshToken) {
    markGoogleReconnectRequired(id, 'no_refresh_token');
    throw new GoogleAccountError('reconnect_required', 'This Google account must be reconnected.');
  }
  let next: OAuthTokens;
  try {
    next = await refreshTokens(GOOGLE_OAUTH_METADATA, oauthClientOf(client), refreshToken);
  } catch (err) {
    if (err instanceof OAuthRefreshError && err.code === 'invalid_grant') {
      // The refresh token this call sent may have been replaced while Google
      // answered (a consent landed): its refusal says nothing of the new one.
      const key = keyOf(row.hash, row.account.sub);
      const stored = dbApi.pluginKvGet(GOOGLE_ACCOUNTS_STORE, key);
      const current = stored ? openRow(key, stored) : null;
      if (!current) throw new GoogleAccountError('not_connected', 'This Google account is not connected.');
      if (current.tokens.refresh_token !== refreshToken) return current.tokens.access_token;
      markGoogleReconnectRequired(id, 'invalid_grant');
      throw new GoogleAccountError('reconnect_required', 'This Google account must be reconnected.');
    }
    // Opaque on purpose: a parse error quotes Google's body, a network error its url.
    const why = err instanceof OAuthRefreshError ? `HTTP ${err.status}${err.code ? ` ${err.code}` : ''}` : (err as Error).name;
    console.warn(`[google-connector] refresh failed for account ${id} (${why})`);
    throw new GoogleAccountError('upstream', 'Google could not be reached to refresh the access. Try again.');
  }
  // A consent or a disconnect may have landed while Google answered: only the
  // row this refresh started from is updated, never one stored since.
  const key = keyOf(row.hash, row.account.sub);
  const stored = dbApi.pluginKvGet(GOOGLE_ACCOUNTS_STORE, key);
  const current = stored ? openRow(key, stored) : null;
  if (!current) throw new GoogleAccountError('not_connected', 'This Google account is not connected.');
  if (current.tokens.refresh_token !== refreshToken) return current.tokens.access_token;
  const granted = next.scope ? parseGrantedScopes(next.scope) : current.granted_scopes;
  write(row.hash, { ...current, tokens: next, granted_scopes: granted, updated_at: Date.now() });
  if ([...granted].sort().join(' ') !== [...current.granted_scopes].sort().join(' ')) emitGoogleAccountChanged({ account: id, change: 'scopes_changed' });
  return next.access_token;
}

/** The services an account can serve now, for the relay and the plugin API. */
export function servedServices(view: GoogleAccountView): GoogleService[] {
  if (view.state !== 'connected') return [];
  return GOOGLE_SERVICES.filter((s) => view.effective[s] !== 'none');
}

/** What a removed account leaves to revoke at Google. */
export type RemovedGoogleAccount = { email: string; connectedBy: string | null; tokens: string[] };

/**
 * Deletes every row of an account, this client's and another client's alike,
 * and returns the tokens Google must revoke (the refresh token when there is
 * one: revoking it revokes the access tokens it issued). From now on the
 * account answers `not_connected` everywhere; a refresh still in flight finds
 * no row to write back to. Null when no row is this account's.
 */
export function removeGoogleAccount(id: string): RemovedGoogleAccount | null {
  if (!vaultEnabled()) throw new GoogleAccountError('unavailable', 'The secrets vault is unavailable: Google tokens are stored nowhere else.');
  const rows = allRows().filter((r) => accountId(r.account.sub) === id);
  const first = rows[0];
  if (!first) return null;
  const tokens = new Set<string>();
  for (const row of rows) {
    const token = row.account.tokens.refresh_token ?? row.account.tokens.access_token;
    if (token) tokens.add(token);
    const key = keyOf(row.hash, row.account.sub);
    dbApi.pluginKvDelete(GOOGLE_ACCOUNTS_STORE, key);
    refreshing.delete(key);
  }
  resolveAnchor(reconnectAnchor(first.account.sub));
  return { email: first.account.email, connectedBy: first.account.connected_by, tokens: [...tokens] };
}

/** Tests: the raw rows, to prove they are sealed. */
export function googleAccountRowsForTests(): { key: string; value: string }[] {
  return dbApi.pluginKvList(GOOGLE_ACCOUNTS_STORE, PREFIX).map(({ key, value }) => ({ key, value }));
}

/** Tests: an empty store, as a fresh install has. */
export function clearGoogleAccountsForTests(): void {
  for (const row of dbApi.pluginKvList(GOOGLE_ACCOUNTS_STORE, PREFIX)) dbApi.pluginKvDelete(GOOGLE_ACCOUNTS_STORE, row.key);
  refreshing.clear();
  openWarned.clear();
}
