/**
 * OAuth 2.1 authorization server of the MCP endpoint: what lets a person paste
 * ONE address into an outside MCP client (Claude, ChatGPT, Cursor, another
 * agent) and approve it in Timon, with no token to copy.
 *
 * The flow is the one the MCP specification asks of a server (2025-06-18,
 * "Authorization"): dynamic client registration (RFC 7591), authorization code
 * with PKCE S256 (mandatory, `plain` refused), short access tokens and rotating
 * refresh tokens. What makes the grant narrow, and where each property lives:
 *  - one person: `user_id`, who approved it on a session of their own; it
 *    acts with that person's rights under the mission cap, never as a
 *    superadmin (`REMOTE_MCP_USER_TOKEN_SCOPE`, `users/permissions.ts`);
 *  - the MCP endpoint only: its own tables, which the REST auth middleware
 *    never reads, so the general API answers 401 to these tokens;
 *  - short-lived: an access token lasts `OAUTH_ACCESS_TTL_MS`, a refresh token
 *    `OAUTH_REFRESH_TTL_MS` and is replaced at each use; presenting a replaced
 *    one again revokes the whole grant (a leaked copy is being used);
 *  - revocable: deleting the grant row kills both tokens at once;
 *  - plaintext never stored nor logged: only sha256 hashes live here.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { db, dbApi } from '../db.js';
import { hashSessionToken } from '../users/session.js';

export const OAUTH_ACCESS_TTL_MS = 60 * 60_000;
export const OAUTH_REFRESH_TTL_MS = 30 * 24 * 60 * 60_000;
export const OAUTH_CODE_TTL_MS = 5 * 60_000;
/** A registration nobody approved within a day is dropped. */
export const OAUTH_UNCLAIMED_CLIENT_TTL_MS = 24 * 60 * 60_000;
/** Registration is anonymous: a ceiling keeps it from filling the database. */
export const OAUTH_MAX_CLIENTS = 500;
export const OAUTH_MAX_REDIRECT_URIS = 10;

/** The one scope: the Timon tools the approving account may use. */
export const OAUTH_SCOPE = 'mcp';

/** Recognisable by secret scanners and in a leaked config, never by their value. */
export const OAUTH_ACCESS_PREFIX = 'tmoa_';
export const OAUTH_REFRESH_PREFIX = 'tmor_';
const CODE_PREFIX = 'tmoc_';
const CLIENT_PREFIX = 'tmcl_';

export type RemoteMcpUserGrant = {
  kind: 'user';
  id: string;
  userId: string;
  clientId: string;
  scopes: readonly string[];
  expiresAt: number;
};

export type OAuthServerClient = { id: string; name: string; redirectUris: string[]; createdAt: number };

export type IssuedOAuthTokens = {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
};

/** RFC 6749 §5.2 / RFC 7591 §3.2.2 error codes this server answers with. */
export type OAuthErrorCode =
  | 'invalid_request' | 'invalid_client' | 'invalid_grant' | 'unauthorized_client'
  | 'unsupported_grant_type' | 'invalid_scope' | 'invalid_redirect_uri' | 'invalid_client_metadata'
  | 'temporarily_unavailable';

export class OAuthError extends Error {
  constructor(readonly code: OAuthErrorCode, message: string) {
    super(message);
    this.name = 'OAuthError';
  }
}

type ClientRow = { id: string; name: string; redirect_uris: string; created_at: number };
type GrantRow = {
  id: string;
  client_id: string;
  user_id: string;
  scope: string;
  access_hash: string;
  access_expires_at: number;
  refresh_hash: string;
  refresh_expires_at: number;
  created_at: number;
  last_used_at: number | null;
};

function secret(prefix: string): string {
  return prefix + randomBytes(32).toString('base64url');
}

function toClient(row: ClientRow): OAuthServerClient {
  return { id: row.id, name: row.name, redirectUris: JSON.parse(row.redirect_uris) as string[], createdAt: row.created_at };
}

function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '::1' || (isIP(host) === 4 && host.startsWith('127.'));
}

/**
 * A redirect URI a client may register: https anywhere, http on the loopback
 * only (a native app's local listener, RFC 8252 §7.3), or a private-use scheme
 * of a desktop app (`cursor://…`, RFC 8252 §7.1). Never a fragment, never
 * credentials, never a scheme a browser would run or read locally.
 */
export function validRedirectUri(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2000) return false;
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  const authority = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i.exec(raw)?.[1];
  if (raw.includes('#') || url.username || url.password || authority?.includes('@')) return false;
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (scheme === 'https') return url.hostname.length > 0;
  if (scheme === 'http') return isLoopbackHostname(url.hostname);
  if (['javascript', 'data', 'file', 'vbscript', 'blob', 'about', 'ws', 'wss', 'ftp'].includes(scheme)) return false;
  // A private-use scheme names its app: `cursor`, `com.example.app`.
  return /^[a-z][a-z0-9+.-]*$/.test(scheme);
}

/**
 * Whether `uri` is one the client registered. Exact match, except the port of
 * a loopback http URI, which a native app picks at random each run (RFC 8252 §7.3).
 */
export function redirectUriRegistered(client: OAuthServerClient, uri: string): boolean {
  if (!validRedirectUri(uri)) return false;
  if (client.redirectUris.includes(uri)) return true;
  const asked = new URL(uri);
  if (asked.protocol !== 'http:' || !isLoopbackHostname(asked.hostname)) return false;
  // Compare the original spellings so URL normalization cannot change any other component.
  const port = /^(http:\/\/(?:\[[^\]]+\]|[^/:?#]+)):\d+(?=[/?]|$)/i;
  const withoutPort = uri.replace(port, '$1');
  return client.redirectUris.some((registered) =>
    validRedirectUri(registered) && registered.replace(port, '$1') === withoutPort);
}

function purgeExpired(now: number): void {
  db.prepare(`DELETE FROM oauth_codes WHERE expires_at <= ?`).run(now);
  db.prepare(`DELETE FROM oauth_grants WHERE refresh_expires_at <= ?`).run(now);
  db.prepare(
    `DELETE FROM oauth_clients WHERE created_at <= ?
       AND id NOT IN (SELECT client_id FROM oauth_grants)
       AND id NOT IN (SELECT client_id FROM oauth_codes)`,
  ).run(now - OAUTH_UNCLAIMED_CLIENT_TTL_MS);
}

/** RFC 7591: anyone reaching the endpoint may register a public client. */
export function registerOAuthClient(input: { name?: unknown; redirectUris?: unknown }, now: number = Date.now()): OAuthServerClient {
  const uris = Array.isArray(input.redirectUris) ? [...new Set(input.redirectUris)] : [];
  if (uris.length === 0 || uris.length > OAUTH_MAX_REDIRECT_URIS) {
    throw new OAuthError('invalid_redirect_uri', `redirect_uris must list between 1 and ${OAUTH_MAX_REDIRECT_URIS} addresses`);
  }
  for (const uri of uris) {
    if (!validRedirectUri(uri)) {
      throw new OAuthError('invalid_redirect_uri', 'a redirect URI must be https, http on the loopback, or an app scheme, without a fragment');
    }
  }
  // Shown on the consent page: one line of plain text, whatever was sent.
  const rawName = typeof input.name === 'string' ? input.name : '';
  const name = rawName.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80) || 'MCP client';
  purgeExpired(now);
  const count = (db.prepare(`SELECT COUNT(*) AS n FROM oauth_clients`).get() as { n: number }).n;
  if (count >= OAUTH_MAX_CLIENTS) {
    throw new OAuthError('temporarily_unavailable', 'too many registered clients; try again later');
  }
  const id = CLIENT_PREFIX + randomBytes(16).toString('base64url');
  db.prepare(`INSERT INTO oauth_clients (id, name, redirect_uris, created_at) VALUES (?, ?, ?, ?)`)
    .run(id, name, JSON.stringify(uris), now);
  return { id, name, redirectUris: uris as string[], createdAt: now };
}

export function getOAuthClient(id: unknown): OAuthServerClient | undefined {
  if (typeof id !== 'string' || !id.startsWith(CLIENT_PREFIX)) return undefined;
  const row = db.prepare(`SELECT * FROM oauth_clients WHERE id = ?`).get(id) as ClientRow | undefined;
  return row ? toClient(row) : undefined;
}

/** `mcp` when absent; anything else than `mcp` is refused. */
export function normalizeScope(raw: unknown): string {
  if (raw === undefined || raw === null || raw === '') return OAUTH_SCOPE;
  if (typeof raw !== 'string') throw new OAuthError('invalid_scope', 'scope must be a string');
  const asked = raw.split(/\s+/).filter(Boolean);
  if (asked.some((s) => s !== OAUTH_SCOPE)) throw new OAuthError('invalid_scope', `the only scope is \`${OAUTH_SCOPE}\``);
  return OAUTH_SCOPE;
}

/** S256 challenges are 43 base64url characters (a sha256). */
export function validCodeChallenge(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{43}$/.test(raw);
}

function s256(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}

/** Issued once a person approved on a session of their own. */
export function issueAuthorizationCode(input: {
  clientId: string;
  userId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  now?: number;
}): string {
  const now = input.now ?? Date.now();
  const code = secret(CODE_PREFIX);
  db.prepare(
    `INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, scope, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(hashSessionToken(code), input.clientId, input.userId, input.redirectUri, input.codeChallenge, input.scope, now, now + OAUTH_CODE_TTL_MS);
  return code;
}

function userActive(userId: string): boolean {
  return dbApi.getUserById(userId)?.status === 'active';
}

function mintTokens(): { access: string; refresh: string } {
  return { access: secret(OAUTH_ACCESS_PREFIX), refresh: secret(OAUTH_REFRESH_PREFIX) };
}

function tokensOut(access: string, refresh: string, scope: string): IssuedOAuthTokens {
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: Math.floor(OAUTH_ACCESS_TTL_MS / 1000),
    refresh_token: refresh,
    scope,
  };
}

const INVALID_GRANT = 'the authorization code or refresh token is invalid, expired or already used';

/**
 * `grant_type=authorization_code`. The code is single-use: it is deleted
 * before anything else is checked, so a second attempt fails whatever happens
 * to the first. Every mismatch answers the same `invalid_grant`.
 */
export function exchangeAuthorizationCode(input: {
  code: unknown;
  clientId: unknown;
  redirectUri: unknown;
  codeVerifier: unknown;
  now?: number;
}): IssuedOAuthTokens {
  const now = input.now ?? Date.now();
  if (typeof input.code !== 'string' || typeof input.clientId !== 'string') throw new OAuthError('invalid_request', 'code and client_id are required');
  const row = db.prepare(`DELETE FROM oauth_codes WHERE code_hash = ? RETURNING *`).get(hashSessionToken(input.code)) as {
    client_id: string; user_id: string; redirect_uri: string; code_challenge: string; scope: string; expires_at: number;
  } | undefined;
  if (typeof input.codeVerifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(input.codeVerifier)) {
    throw new OAuthError('invalid_grant', 'code_verifier is missing or malformed');
  }
  if (!row || row.expires_at <= now || row.client_id !== input.clientId || row.redirect_uri !== input.redirectUri
    || s256(input.codeVerifier) !== row.code_challenge || !userActive(row.user_id) || !getOAuthClient(row.client_id)) {
    throw new OAuthError('invalid_grant', INVALID_GRANT);
  }
  const { access, refresh } = mintTokens();
  db.prepare(
    `INSERT INTO oauth_grants (id, client_id, user_id, scope, access_hash, access_expires_at, refresh_hash, refresh_expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(randomUUID(), row.client_id, row.user_id, row.scope, hashSessionToken(access), now + OAUTH_ACCESS_TTL_MS,
    hashSessionToken(refresh), now + OAUTH_REFRESH_TTL_MS, now);
  return tokensOut(access, refresh, row.scope);
}

/**
 * `grant_type=refresh_token`, with rotation: the presented token is replaced,
 * and so is the access token. A replaced refresh token presented again means
 * two parties hold it: the grant is revoked for both.
 */
export function refreshOAuthGrant(input: { refreshToken: unknown; clientId: unknown; now?: number }): IssuedOAuthTokens {
  const now = input.now ?? Date.now();
  if (typeof input.refreshToken !== 'string' || typeof input.clientId !== 'string') {
    throw new OAuthError('invalid_request', 'refresh_token and client_id are required');
  }
  const hash = hashSessionToken(input.refreshToken);
  // The revocation on a replay must commit: decided inside the transaction,
  // thrown after it.
  const out = db.transaction((): IssuedOAuthTokens | null => {
    const replay = db.prepare(
      `DELETE FROM oauth_grants WHERE id = (SELECT grant_id FROM oauth_spent_refresh_tokens WHERE token_hash = ?)`,
    ).run(hash);
    if (replay.changes > 0) return null;
    const row = db.prepare(`SELECT * FROM oauth_grants WHERE refresh_hash = ?`).get(hash) as GrantRow | undefined;
    if (!row || row.refresh_expires_at <= now || row.client_id !== input.clientId || !userActive(row.user_id)) return null;
    const { access, refresh } = mintTokens();
    db.prepare(`INSERT INTO oauth_spent_refresh_tokens (token_hash, grant_id) VALUES (?, ?)`).run(hash, row.id);
    db.prepare(
      `UPDATE oauth_grants SET access_hash = ?, access_expires_at = ?, refresh_hash = ?, refresh_expires_at = ? WHERE id = ?`,
    ).run(hashSessionToken(access), now + OAUTH_ACCESS_TTL_MS, hashSessionToken(refresh), now + OAUTH_REFRESH_TTL_MS, row.id);
    return tokensOut(access, refresh, row.scope);
  })();
  if (!out) throw new OAuthError('invalid_grant', INVALID_GRANT);
  return out;
}

function liveGrant(row: GrantRow | undefined, now: number): row is GrantRow {
  return !!row && row.access_expires_at > now && userActive(row.user_id);
}

function toGrant(row: GrantRow): RemoteMcpUserGrant {
  return {
    kind: 'user',
    id: row.id,
    userId: row.user_id,
    clientId: row.client_id,
    scopes: row.scope.split(' '),
    expiresAt: row.access_expires_at,
  };
}

/**
 * The grant behind a presented access token, or `undefined`: unknown, expired,
 * revoked, replaced by a refresh, or its account no longer active. One answer
 * for all of them.
 */
export function verifyOAuthAccessToken(raw: string, now: number = Date.now()): RemoteMcpUserGrant | undefined {
  if (!raw.startsWith(OAUTH_ACCESS_PREFIX)) return undefined;
  const row = db.prepare(`SELECT * FROM oauth_grants WHERE access_hash = ?`).get(hashSessionToken(raw)) as GrantRow | undefined;
  if (!liveGrant(row, now)) return undefined;
  db.prepare(`UPDATE oauth_grants SET last_used_at = ? WHERE id = ?`).run(now, row.id);
  return toGrant(row);
}

/** The same checks again during a request: a batch may outlive its token. */
export function revalidateOAuthGrant(grant: RemoteMcpUserGrant, now: number = Date.now()): RemoteMcpUserGrant | undefined {
  const row = db.prepare(`SELECT * FROM oauth_grants WHERE id = ?`).get(grant.id) as GrantRow | undefined;
  if (!liveGrant(row, now) || row.user_id !== grant.userId) return undefined;
  return toGrant(row);
}

/**
 * RFC 7009: either token ends the grant. If supplied, the client ID must match.
 * The response is the same for an unknown token or a mismatched client.
 */
export function revokeOAuthToken(token: string, clientId?: string): void {
  const hash = hashSessionToken(token);
  db.prepare(
    `DELETE FROM oauth_grants WHERE (access_hash = ? OR refresh_hash = ?) AND (? IS NULL OR client_id = ?)`,
  ).run(hash, hash, clientId ?? null, clientId ?? null);
}

export type OAuthGrantView = {
  id: string;
  clientName: string;
  /** Where the client sends people back: what tells two "Claude" apart. */
  redirectHost: string | null;
  createdAt: number;
  lastUsedAt: number | null;
};

function redirectHostOf(uris: string[]): string | null {
  const first = uris[0];
  if (!first) return null;
  try {
    const url = new URL(first);
    return url.host || `${url.protocol}`;
  } catch { return null; }
}

/** The person's own authorized clients, most recent first. */
export function listOAuthGrants(userId: string): OAuthGrantView[] {
  const rows = db.prepare(
    `SELECT g.id, g.created_at, g.last_used_at, c.name, c.redirect_uris
       FROM oauth_grants g JOIN oauth_clients c ON c.id = g.client_id
      WHERE g.user_id = ? AND g.refresh_expires_at > ?
      ORDER BY COALESCE(g.last_used_at, g.created_at) DESC`,
  ).all(userId, Date.now()) as { id: string; created_at: number; last_used_at: number | null; name: string; redirect_uris: string }[];
  return rows.map((r) => ({
    id: r.id,
    clientName: r.name,
    redirectHost: redirectHostOf(JSON.parse(r.redirect_uris) as string[]),
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
  }));
}

/** Only the person who approved a grant ends it here; anything else is `false`. */
export function revokeOAuthGrant(id: string, userId: string): boolean {
  return db.prepare(`DELETE FROM oauth_grants WHERE id = ? AND user_id = ?`).run(id, userId).changes > 0;
}

export function redirectHost(client: OAuthServerClient): string | null {
  return redirectHostOf(client.redirectUris);
}
