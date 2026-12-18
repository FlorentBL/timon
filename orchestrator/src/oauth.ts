/**
 * OAuth 2.1 client for remote MCP servers.
 *
 * Implements the bits of the MCP authorization spec we actually need to let
 * users click a button and authorize a hosted MCP from the TIMON UI:
 *   - Resource/AS metadata discovery (RFC 9728 + RFC 8414).
 *   - Dynamic Client Registration (RFC 7591) — required for almost every
 *     MCP server in the wild today since they don't pre-register clients.
 *   - Authorization code flow with PKCE S256 (RFC 7636).
 *   - Refresh tokens.
 *   - Clients registered by hand as native apps, with no DCR (Google's agent
 *     client): a loopback redirect (`loopbackRedirectUri`), the publisher's
 *     own authorize parameters, the `id_token` kept apart, and flows of
 *     another kind finished by the module that owns them
 *     (`registerOAuthFlowCompletion`) behind the same callback route.
 *
 * A pending flow (its code_verifier is a secret) lives in memory and, sealed
 * under the vault's master key, in the database (`mcp-oauth-pending.ts`): a
 * restart between "Connect" and "Authorize" no longer loses it. Without a
 * vault it stays in memory only, and the callback page then says to start
 * again. A state that was used is remembered a while longer, so a callback the
 * browser replays (a double navigation on the consent page) is told what
 * already happened instead of "unknown state".
 */
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { OAuthClient, OAuthMetadata, OAuthTokens } from './plugins/sdk-contract/mcp-servers.js';
import {
  clearPendingFlowsForTests, dropPendingFlow, forgetPendingFlows, pendingFlowHashes, pendingStateHash,
  reapPendingFlows, savePendingFlow, takePendingFlow, type FlowMetadata, type OAuthFlowKind, type PendingFlowHeader,
} from './mcp-oauth-pending.js';
export type { OAuthClient, OAuthMetadata, OAuthTokens } from './plugins/sdk-contract/mcp-servers.js';
export { OAUTH_FLOW_KINDS, type OAuthFlowKind } from './mcp-oauth-pending.js';

export type PendingAuth = {
  mcp_id: string;
  mcp_url?: string;
  code_verifier: string;
  redirect_uri: string;
  metadata: FlowMetadata;
  client: OAuthClient;
  created_at: number;
  /** The app origin the browser goes back to after the callback: one of the
   *  origins the daemon knows its app under, checked at /oauth/start. */
  return_to?: string;
  /** The app page the browser goes back to (`OAUTH_RETURN_PATHS`), `/mcp` when absent. */
  return_path?: OAuthReturnPath;
  /**
   * A flow that is not an MCP server's own authorization: the callback hands
   * it to the completion its kind registered (`registerOAuthFlowCompletion`).
   * `mcp_id` then only labels the flow and names no server.
   */
  kind?: OAuthFlowKind;
  /** What that completion needs to finish the flow; it validates it itself. */
  payload?: unknown;
};

/**
 * Where a finished authorization may send the browser back: a closed list,
 * never a caller's path. `/connectors/google` is the Google connector's page,
 * which starts its own consents and reads their outcome itself.
 */
export const OAUTH_RETURN_PATHS = ['/mcp', '/apps', '/connectors/google'] as const;
export type OAuthReturnPath = typeof OAUTH_RETURN_PATHS[number];

export function oauthReturnPath(value: unknown): OAuthReturnPath | undefined {
  return (OAUTH_RETURN_PATHS as readonly unknown[]).includes(value) ? value as OAuthReturnPath : undefined;
}

/** Path of the callback the publisher sends the browser back to (a public route: `state` + PKCE are its credential). */
export const OAUTH_CALLBACK_PATH = '/api/mcp/oauth/callback';

/**
 * The redirect URI of a client registered by hand as a native app (RFC 8252
 * §7.3), whatever public address the daemon also has. Such a publisher (Google
 * for a desktop client) accepts any port and path on a loopback host and
 * nothing else: the public https callback would be refused. `127.0.0.1`
 * rather than `localhost` (RFC 8252 §8.3): a name can resolve elsewhere, and
 * the daemon always listens on that address (`listen-hosts.ts`).
 */
export function loopbackRedirectUri(port: number): string {
  return `http://127.0.0.1:${port}${OAUTH_CALLBACK_PATH}`;
}

/**
 * The redirect URI registered with a publisher. A public https address when
 * one is configured (remote access through a proxy); otherwise the daemon's
 * own loopback address (RFC 8252 § 7.3). Publishers accept plain http only
 * for `localhost` itself: Supabase refuses `http://api.timon.localhost`, the
 * old default, at dynamic registration — and nothing answered there anyway.
 */
export function oauthRedirectUri(publicApiUrl: string | null | undefined, port: number): string {
  const base = (publicApiUrl ?? '').trim().replace(/\/+$/, '');
  if (/^https:\/\/[^/]+/i.test(base)) return `${base}${OAUTH_CALLBACK_PATH}`;
  return `http://localhost:${port}${OAUTH_CALLBACK_PATH}`;
}

const PENDING = new Map<string, PendingAuth>();
const PENDING_TTL_MS = 10 * 60 * 1000;
/** Flows started and not answered yet: a person clicks a handful of buttons, not hundreds. */
export const PENDING_MAX = 64;

/** What became of a state once its callback arrived, or of a flow left unanswered. */
export type UsedStateOutcome = 'in_progress' | 'ok' | 'failed' | 'expired';
export type UsedState = OAuthReturn & { mcp_id: string; outcome: UsedStateOutcome; used_at: number };
/** Where the browser goes back after a callback: the app origin and page. */
export type OAuthReturn = { return_to?: string; return_path?: OAuthReturnPath };

/**
 * States this daemon issued whose flow is over: consumed by a callback, or
 * expired unanswered. Only a state found here or in `PENDING` gives a callback
 * the origin its flow started from: a state nobody issued gets nothing of it.
 */
const USED = new Map<string, UsedState>();
/** How long a consumed state still answers a replayed callback. */
export const USED_STATE_TTL_MS = 10 * 60 * 1000;
export const USED_MAX = 256;

/** Drop the oldest entries (a Map iterates in insertion order) beyond `max`. */
function capOldest<V>(map: Map<string, V>, max: number): void {
  for (const key of map.keys()) {
    if (map.size <= max) return;
    map.delete(key);
  }
}

function remember(state: string, used: UsedState): void {
  USED.delete(state);
  USED.set(state, used);
  capOldest(USED, USED_MAX);
}

function returnOf(p: OAuthReturn): OAuthReturn {
  return {
    ...(p.return_to ? { return_to: p.return_to } : {}),
    ...(p.return_path ? { return_path: p.return_path } : {}),
  };
}

/** The return of a stored row: its page only when it is one of `OAUTH_RETURN_PATHS`. */
function returnOfHeader(h: PendingFlowHeader): OAuthReturn {
  const path = oauthReturnPath(h.return_path);
  return { ...(h.return_to ? { return_to: h.return_to } : {}), ...(path ? { return_path: path } : {}) };
}

/**
 * States whose stored row expired before this process saw their callback,
 * keyed by state hash: the row is gone, the state itself was never stored, so
 * a late callback finds its server and app here by hashing what it brings.
 */
const EXPIRED_ROWS = new Map<string, UsedState>();

function reapPending(): void {
  const now = Date.now();
  const reapedHere = new Set<string>();
  for (const [k, v] of PENDING) {
    if (now - v.created_at <= PENDING_TTL_MS) continue;
    PENDING.delete(k);
    reapedHere.add(pendingStateHash(k));
    // Kept a while as expired, so a late callback still links back to its app.
    remember(k, { mcp_id: v.mcp_id, outcome: 'expired', used_at: v.created_at + PENDING_TTL_MS, ...returnOf(v) });
  }
  for (const { hash, header } of reapPendingFlows(now - PENDING_TTL_MS)) {
    // Its state is already remembered above: same flow, same cutoff.
    if (reapedHere.has(hash)) continue;
    EXPIRED_ROWS.delete(hash);
    EXPIRED_ROWS.set(hash, { mcp_id: header.mcp_id, outcome: 'expired', used_at: header.created_at + PENDING_TTL_MS, ...returnOfHeader(header) });
  }
  capOldest(EXPIRED_ROWS, USED_MAX);
  for (const [k, v] of USED) {
    if (now - v.used_at > USED_STATE_TTL_MS) USED.delete(k);
  }
  for (const [k, v] of EXPIRED_ROWS) {
    if (now - v.used_at > USED_STATE_TTL_MS) EXPIRED_ROWS.delete(k);
  }
}

export function putPending(state: string, p: PendingAuth): void {
  reapPending();
  PENDING.set(state, p);
  capOldest(PENDING, PENDING_MAX);
  // Sealed in the database too, so a restart before the callback keeps it.
  savePendingFlow(state, p, PENDING_MAX);
}

/** The pending flow of `state`, once: the state is then kept as used (`usedState`). */
export function takePending(state: string): PendingAuth | null {
  reapPending();
  const v = PENDING.get(state) ?? fromStore(state);
  if (!v) return null;
  PENDING.delete(state);
  dropPendingFlow(state);
  remember(state, { mcp_id: v.mcp_id, outcome: 'in_progress', used_at: Date.now(), ...returnOf(v) });
  return v;
}

/** The flow a previous process stored for `state`; a row the vault cannot open counts as expired. */
function fromStore(state: string): PendingAuth | null {
  const taken = takePendingFlow(state);
  if (!taken) return null;
  if (taken.kind === 'unreadable') {
    remember(state, { mcp_id: taken.header.mcp_id, outcome: 'expired', used_at: Date.now(), ...returnOfHeader(taken.header) });
    return null;
  }
  const { return_path, ...flow } = taken.flow;
  const path = oauthReturnPath(return_path);
  return { ...flow, ...(path ? { return_path: path } : {}) };
}

/** Record how the exchange of a used state ended, for a replayed callback. */
export function settleState(state: string, outcome: Exclude<UsedStateOutcome, 'in_progress' | 'expired'>): void {
  const used = USED.get(state);
  if (used) USED.set(state, { ...used, outcome });
}

/** A state this daemon issued whose flow is over, within `USED_STATE_TTL_MS`. */
export function usedState(state: string): UsedState | null {
  reapPending();
  return USED.get(state) ?? EXPIRED_ROWS.get(pendingStateHash(state)) ?? null;
}

/**
 * Separates the random part of a state from the MCP id it carries. The id is
 * not a secret (the publisher sees the server it authorizes), and it is never
 * read back: a callback learns its server from the flow its state names.
 */
const STATE_ID_SEPARATOR = '~';

/** A fresh state for an authorization of `mcpId`. */
export function oauthState(mcpId: string): string {
  return `${randomState()}${STATE_ID_SEPARATOR}${mcpId}`;
}

/** Forget every flow of a deleted server: none of its states answers any more. */
export function forgetOAuthFlows(mcpId: string): void {
  for (const [k, v] of PENDING) if (v.mcp_id === mcpId) PENDING.delete(k);
  for (const [k, v] of USED) if (v.mcp_id === mcpId) USED.delete(k);
  for (const [k, v] of EXPIRED_ROWS) if (v.mcp_id === mcpId) EXPIRED_ROWS.delete(k);
  forgetPendingFlows(mcpId);
}

/**
 * How a flow of another kind ends once its code arrived. Resolves with the
 * sentence the callback page shows; rejects with an `OAuthExchangeError` (or
 * an error whose message is safe to show, see `OAuthFlowError`) otherwise.
 */
export type OAuthFlowCompletion = (flow: PendingAuth, code: string) => Promise<{ message: string }>;

const COMPLETIONS = new Map<OAuthFlowKind, OAuthFlowCompletion>();

/**
 * The module that owns a kind of flow finishes it: the shared callback route
 * carries state, PKCE, replays and the way back to the app, and the module
 * stores what it obtained. Returns the disposer of the registration.
 */
export function registerOAuthFlowCompletion(kind: OAuthFlowKind, complete: OAuthFlowCompletion): () => void {
  COMPLETIONS.set(kind, complete);
  return () => {
    if (COMPLETIONS.get(kind) === complete) COMPLETIONS.delete(kind);
  };
}

/** The completion of a kind of flow, or null while the module that owns it is off. */
export function oauthFlowCompletion(kind: OAuthFlowKind): OAuthFlowCompletion | null {
  return COMPLETIONS.get(kind) ?? null;
}

/**
 * A completion's failure whose message is written for the callback page and
 * the log: it names neither a code, a token nor a publisher's body.
 */
export class OAuthFlowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OAuthFlowError';
  }
}

/** Test hook: how many flows each table holds, a flow both in memory and stored counting once. */
export function oauthFlowCountsForTests(): { pending: number; used: number } {
  const pending = new Set(pendingFlowHashes());
  for (const state of PENDING.keys()) pending.add(pendingStateHash(state));
  return { pending: pending.size, used: USED.size + EXPIRED_ROWS.size };
}

/** Test hook: forget every flow, stored ones included, as a fresh install has none. */
export function resetOAuthFlowsForTests(): void {
  restartOAuthFlowsForTests();
  clearPendingFlowsForTests();
}

/** Test hook: forget what this process holds in memory, as a restart of the daemon does. */
export function restartOAuthFlowsForTests(): void {
  PENDING.clear();
  USED.clear();
  EXPIRED_ROWS.clear();
}

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export function randomState(): string {
  return b64url(randomBytes(24));
}

const protectedMetadata = z.object({
  resource: z.string().optional().catch(undefined),
  authorization_servers: z.array(z.string()).catch([]),
});

/** Never copy credentials, query parameters or a different origin into a consent URL. */
export function mcpResource(mcpUrl: string, advertised?: string): string {
  const endpoint = new URL(mcpUrl);
  if (advertised && URL.canParse(advertised)) {
    const target = new URL(advertised);
    if (target.protocol === endpoint.protocol && target.origin === endpoint.origin
      && !target.username && !target.password && !/[?#]/.test(target.href)) {
      return target.pathname === '/' && !advertised.endsWith('/') ? target.origin : target.href;
    }
  }
  return endpoint.origin + endpoint.pathname;
}

/**
 * Resolve the OAuth metadata for an MCP HTTP endpoint.
 *
 * Strategy:
 *   1. Probe the MCP URL with an unauthenticated POST. If we get a 401 with
 *      a `WWW-Authenticate: Bearer resource_metadata="..."` hint, follow it.
 *   2. Otherwise try `/.well-known/oauth-protected-resource` relative to the
 *      MCP URL — if present it gives us the authorization_servers[] list.
 *   3. Fall back to `/.well-known/oauth-authorization-server` on the MCP's
 *      origin (common for self-hosted MCPs that serve auth from the same host).
 */
export async function discoverOAuth(mcpUrl: string, registered?: OAuthMetadata): Promise<OAuthMetadata & { resource: string }> {
  const { origin, pathname } = new URL(mcpUrl);

  // (1) probe the MCP endpoint and look at the WWW-Authenticate hint
  let resourceMetadataUrl: string | undefined;
  try {
    const r = await fetch(mcpUrl, {
      method: 'POST',
      headers: { accept: 'application/json,text/event-stream', 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'timon', version: '0' } },
      }),
    });
    if (r.status === 401) {
      const www = r.headers.get('www-authenticate') || '';
      const m = www.match(/resource_metadata="([^"]+)"/i);
      if (m) resourceMetadataUrl = m[1];
    }
    await r.body?.cancel();
  } catch {
    // network failure here is fine — we fall through to well-known probing.
  }

  // The challenge takes precedence over path-specific and origin-wide metadata.
  const wellKnown = origin + '/.well-known/oauth-protected-resource';
  const candidates = new Set([resourceMetadataUrl, pathname === '/' ? undefined : wellKnown + pathname, wellKnown]);
  const triedAsUrls: string[] = [];
  let resource = mcpResource(mcpUrl);
  for (const candidate of candidates) {
    if (!candidate) continue;
    const parsed = protectedMetadata.safeParse(await fetchJsonSafe(candidate));
    if (!parsed.success) continue;
    resource = mcpResource(mcpUrl, parsed.data.resource);
    for (const issuer of parsed.data.authorization_servers) {
      if (URL.canParse(issuer)) triedAsUrls.push(asMetadataUrl(issuer));
    }
    if (triedAsUrls.length || parsed.data.resource) break;
  }
  // A registered client's credentials belong only to its original issuer.
  if (registered) return { ...registered, resource };

  // (4) last resort: AS metadata directly on the MCP's origin
  if (!triedAsUrls.length) {
    triedAsUrls.push(origin + '/.well-known/oauth-authorization-server');
  }

  for (const url of triedAsUrls) {
    const md = await fetchJsonSafe(url);
    const auth = typeof md?.authorization_endpoint === 'string' ? md.authorization_endpoint : null;
    const tok = typeof md?.token_endpoint === 'string' ? md.token_endpoint : null;
    if (auth && tok) {
      const reg = typeof md?.registration_endpoint === 'string' ? md.registration_endpoint : undefined;
      const scopes = Array.isArray(md?.scopes_supported)
        ? (md!.scopes_supported as unknown[]).filter((x): x is string => typeof x === 'string')
        : undefined;
      const ccm = Array.isArray(md?.code_challenge_methods_supported)
        ? (md!.code_challenge_methods_supported as unknown[]).filter((x): x is string => typeof x === 'string')
        : undefined;
      return {
        resource,
        authorization_endpoint: auth,
        token_endpoint: tok,
        registration_endpoint: reg,
        scopes_supported: scopes,
        code_challenge_methods_supported: ccm,
      };
    }
  }

  throw new Error(
    'could not discover OAuth metadata for the MCP server' +
    ' (tried WWW-Authenticate hint, /.well-known/oauth-protected-resource, /.well-known/oauth-authorization-server)',
  );
}

function asMetadataUrl(asIssuer: string): string {
  // Per RFC 8414 the metadata URL is /.well-known/oauth-authorization-server
  // appended to the issuer's *path*, not always its origin. For most
  // real-world MCP setups the issuer is just the origin so this is a no-op.
  const u = new URL(asIssuer);
  const path = u.pathname.replace(/\/$/, '');
  return `${u.origin}/.well-known/oauth-authorization-server${path}`;
}

async function fetchJson(url: string): Promise<Record<string, unknown>> {
  const r = await fetch(url, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`fetch ${url} → ${r.status}`);
  return (await r.json()) as Record<string, unknown>;
}

async function fetchJsonSafe(url: string): Promise<Record<string, unknown> | null> {
  try {
    return await fetchJson(url);
  } catch {
    return null;
  }
}

/**
 * RFC 7591 Dynamic Client Registration. Most MCP servers don't pre-issue
 * client_ids so we register one on the fly the first time we authorize.
 */
export async function dynamicRegister(
  metadata: OAuthMetadata,
  redirectUri: string,
  clientName = 'TIMON',
): Promise<OAuthClient> {
  if (!metadata.registration_endpoint) {
    throw new Error('authorization server does not support dynamic client registration');
  }
  const r = await fetch(metadata.registration_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none', // public client + PKCE
    }),
  });
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    throw new Error(`dynamic client registration failed: ${r.status} ${body.slice(0, 200)}`);
  }
  const j = (await r.json()) as Record<string, unknown>;
  const client_id = j.client_id;
  if (typeof client_id !== 'string') throw new Error('registration response missing client_id');
  return { client_id, client_secret: typeof j.client_secret === 'string' ? j.client_secret : undefined };
}

/**
 * `extra` carries a publisher's own parameters (Google's `access_type`,
 * `prompt`, `include_granted_scopes`, `login_hint`). It cannot replace one of
 * the parameters the flow relies on: those are set after it.
 */
export function buildAuthorizeUrl(
  metadata: FlowMetadata,
  client: OAuthClient,
  redirectUri: string,
  state: string,
  challenge: string,
  scope?: string,
  extra?: Readonly<Record<string, string>>,
): string {
  const u = new URL(metadata.authorization_endpoint);
  for (const [key, value] of Object.entries(extra ?? {})) u.searchParams.set(key, value);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('client_id', client.client_id);
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('state', state);
  u.searchParams.set('code_challenge', challenge);
  u.searchParams.set('code_challenge_method', 'S256');
  if (scope) u.searchParams.set('scope', scope);
  if (metadata.resource) u.searchParams.set('resource', metadata.resource);
  return u.toString();
}

export async function exchangeCode(
  metadata: FlowMetadata,
  client: OAuthClient,
  redirectUri: string,
  code: string,
  codeVerifier: string,
): Promise<OAuthTokens> {
  return (await exchangeCodeWithIdToken(metadata, client, redirectUri, code, codeVerifier)).tokens;
}

/**
 * `exchangeCode`, keeping the OpenID Connect `id_token` of the response apart
 * from the tokens: it says who consented (`sub`), and has no place among the
 * credentials an MCP server stores.
 */
export async function exchangeCodeWithIdToken(
  metadata: FlowMetadata,
  client: OAuthClient,
  redirectUri: string,
  code: string,
  codeVerifier: string,
): Promise<TokenResponse> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: client.client_id,
    code_verifier: codeVerifier,
  });
  if (metadata.resource) body.set('resource', metadata.resource);
  if (client.client_secret) body.set('client_secret', client.client_secret);
  const r = await fetch(metadata.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: body.toString(),
  });
  if (!r.ok) {
    // The status and the OAuth error code only: the provider's body may echo
    // the code it refuses, and this message reaches the callback page and the log.
    const errorCode = await r.json().then((j: unknown) => oauthErrorCode((j as { error?: unknown } | null)?.error)).catch(() => null);
    throw new OAuthExchangeError(`token exchange failed: HTTP ${r.status}${errorCode ? ` (${errorCode})` : ''}`);
  }
  return parseTokenResponse(await tokenResponseJson(r, 'token exchange failed'));
}

/** A token response: the tokens, and the `id_token` when the publisher sent one. */
export type TokenResponse = { tokens: OAuthTokens; id_token?: string };

/**
 * The error codes a publisher may send (RFC 6749 §4.1.2.1 and §5.2, plus
 * `invalid_target` of RFC 8707, which MCP uses). A closed list: a free-form
 * value can carry anything, the code verifier included, and the code reaches
 * the page, its link and the log.
 */
export const OAUTH_ERROR_CODES = [
  'invalid_request', 'unauthorized_client', 'access_denied', 'unsupported_response_type',
  'invalid_scope', 'server_error', 'temporarily_unavailable',
  'invalid_client', 'invalid_grant', 'unsupported_grant_type', 'invalid_target',
] as const;
export type OAuthErrorCode = typeof OAUTH_ERROR_CODES[number] | 'unknown_error';

/** A known OAuth error code, else `unknown_error`: never the value itself. */
export function oauthErrorCode(value: unknown): OAuthErrorCode {
  return (OAUTH_ERROR_CODES as readonly unknown[]).includes(value) ? value as OAuthErrorCode : 'unknown_error';
}

/**
 * A failed token exchange, worded for the callback page and the log: a
 * status and a known error code at most, never the publisher's body.
 */
export class OAuthExchangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OAuthExchangeError';
  }
}

/**
 * The JSON body of a token response. The parser's own error quotes the start
 * of what it could not read, which may be a token: it is replaced.
 */
async function tokenResponseJson(r: Response, what: string): Promise<unknown> {
  try {
    return await r.json();
  } catch {
    throw new OAuthExchangeError(`${what}: the token response is not valid JSON`);
  }
}

/**
 * A refused refresh names its HTTP status and, from a closed list, the OAuth
 * error code: the provider's body may echo the refresh token it refuses, and
 * this error ends up in the daemon's log. The code tells a grant that is gone
 * for good (`invalid_grant`: revoked, expired, password changed) from a
 * passing failure.
 */
export class OAuthRefreshError extends Error {
  constructor(readonly status: number, readonly code: OAuthErrorCode | null = null) {
    super(`refresh failed: HTTP ${status}${code ? ` (${code})` : ''}`);
    this.name = 'OAuthRefreshError';
  }
}

export async function refreshTokens(
  metadata: FlowMetadata,
  client: OAuthClient,
  refreshToken: string,
): Promise<OAuthTokens> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: client.client_id,
  });
  if (metadata.resource) body.set('resource', metadata.resource);
  if (client.client_secret) body.set('client_secret', client.client_secret);
  const r = await fetch(metadata.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: body.toString(),
  });
  if (!r.ok) {
    const errorCode = await r.json()
      .then((j: unknown) => oauthErrorCode((j as { error?: unknown } | null)?.error))
      .catch(() => null);
    throw new OAuthRefreshError(r.status, errorCode);
  }
  const next = parseTokenResponse(await tokenResponseJson(r, 'refresh failed')).tokens;
  // Servers may omit refresh_token on refresh → keep the old one.
  if (!next.refresh_token) next.refresh_token = refreshToken;
  return next;
}

function parseTokenResponse(j: unknown): TokenResponse {
  const o = (j ?? {}) as Record<string, unknown>;
  const access_token = o.access_token;
  if (typeof access_token !== 'string') throw new OAuthExchangeError('token response missing access_token');
  const expires_in = typeof o.expires_in === 'number' ? o.expires_in : undefined;
  const tokens: OAuthTokens = {
    access_token,
    token_type: typeof o.token_type === 'string' ? o.token_type : 'Bearer',
    refresh_token: typeof o.refresh_token === 'string' ? o.refresh_token : undefined,
    expires_at: expires_in ? Date.now() + expires_in * 1000 : undefined,
    scope: typeof o.scope === 'string' ? o.scope : undefined,
  };
  return typeof o.id_token === 'string' ? { tokens, id_token: o.id_token } : { tokens };
}
