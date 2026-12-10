/**
 * HTTP side of the MCP endpoint's OAuth 2.1 authorization server
 * (`oauth-store.ts`), as the MCP specification lays it out:
 *
 *   anonymous, the client's own steps (listed in `PUBLIC_ENDPOINTS`, behind
 *   the daemon's host policy):
 *     GET  /.well-known/oauth-protected-resource[/mcp]   RFC 9728
 *     GET  /.well-known/oauth-authorization-server[/mcp] RFC 8414
 *     POST /oauth/register                               RFC 7591
 *     GET  /oauth/authorize   → the consent page of the web app
 *     POST /oauth/token       code + PKCE, refresh with rotation
 *     POST /oauth/revoke      RFC 7009
 *
 *   a signed-in person, through the web app:
 *     GET    /api/remote-access                   the address to copy
 *     POST   /api/remote-access/authorize/preview what the consent page shows
 *     POST   /api/remote-access/authorize         allow or deny → where to go next
 *     GET    /api/remote-access/clients           the person's authorized clients
 *     DELETE /api/remote-access/clients/:id       revoke one
 *
 * The web app serves `/oauth/authorize` itself (the consent page) and relays
 * every other path above to here, so one address works for the whole flow.
 */
import express, { type Request, type Response, type Router } from 'express';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { apiError } from '../api-error.js';
import { isPersonAuth, isSessionAuth } from '../users/identity.js';
import { consentAppOrigin, mcpAddress } from './address.js';
import { MCP_PATH, PROTECTED_RESOURCE_METADATA_PATH, REMOTE_MCP_PATH } from './auth.js';
import {
  exchangeAuthorizationCode, getOAuthClient, issueAuthorizationCode, listOAuthGrants, normalizeScope,
  OAUTH_SCOPE, OAuthError, redirectHost, redirectUriRegistered, refreshOAuthGrant, registerOAuthClient,
  revokeOAuthGrant, revokeOAuthToken, validCodeChallenge, type OAuthServerClient,
} from './oauth-store.js';
import { requestOrigin } from './origin.js';

export const AUTHORIZATION_SERVER_METADATA_PATH = '/.well-known/oauth-authorization-server';
export const OAUTH_AUTHORIZE_PATH = '/oauth/authorize';
export const OAUTH_TOKEN_PATH = '/oauth/token';
export const OAUTH_REGISTER_PATH = '/oauth/register';
export const OAUTH_REVOKE_PATH = '/oauth/revoke';

/**
 * The anonymous paths of this file, for `PUBLIC_ENDPOINTS`: each is a step a
 * client takes before it holds any credential. The trailing `/mcp` (or
 * `/api/remote-mcp`) variants are where RFC 9728 and RFC 8414 put the
 * metadata of a resource or issuer that has a path.
 */
export const OAUTH_PUBLIC_ENDPOINTS: readonly { method: string; path: RegExp }[] = [
  { method: 'GET', path: /^\/\.well-known\/oauth-protected-resource(?:\/mcp|\/api\/remote-mcp)?\/?$/ },
  { method: 'GET', path: /^\/\.well-known\/oauth-authorization-server(?:\/mcp|\/api\/remote-mcp)?\/?$/ },
  { method: 'POST', path: /^\/oauth\/register\/?$/ },
  { method: 'GET', path: /^\/oauth\/authorize\/?$/ },
  { method: 'POST', path: /^\/oauth\/token\/?$/ },
  { method: 'POST', path: /^\/oauth\/revoke\/?$/ },
];

/** A token answer must never be cached by anything on the way (RFC 6749 §5.1). */
function noStore(res: Response): Response {
  return res.set('Cache-Control', 'no-store').set('Pragma', 'no-cache');
}

function oauthFailure(res: Response, err: unknown): void {
  if (err instanceof OAuthError) {
    const status = err.code === 'invalid_client' ? 401 : err.code === 'temporarily_unavailable' ? 503 : 400;
    noStore(res).status(status).json({ error: err.code, error_description: err.message });
    return;
  }
  console.warn(`[remote-mcp] oauth request failed: ${(err as Error).message}`);
  noStore(res).status(500).json({ error: 'server_error' });
}

function metadataOrigin(req: Request, res: Response): string | null {
  const origin = requestOrigin(req);
  if (!origin) res.status(400).json(apiError('host_required', 'the request names no host'));
  return origin;
}

function resourceMetadata(req: Request, res: Response): void {
  const origin = metadataOrigin(req, res);
  if (!origin) return;
  const resourcePath = /\/api\/remote-mcp\/?$/.test(req.path) ? REMOTE_MCP_PATH : MCP_PATH;
  res.set('Cache-Control', 'no-store').json({
    resource: `${origin}${resourcePath}`,
    authorization_servers: [origin],
    scopes_supported: [OAUTH_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Timon',
  });
}

function authorizationServerMetadata(req: Request, res: Response): void {
  const origin = metadataOrigin(req, res);
  if (!origin) return;
  res.set('Cache-Control', 'no-store').json({
    issuer: origin,
    authorization_endpoint: `${origin}${OAUTH_AUTHORIZE_PATH}`,
    token_endpoint: `${origin}${OAUTH_TOKEN_PATH}`,
    registration_endpoint: `${origin}${OAUTH_REGISTER_PATH}`,
    revocation_endpoint: `${origin}${OAUTH_REVOKE_PATH}`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [OAUTH_SCOPE],
  });
}

const RegisterBody = z.object({
  client_name: z.string().max(500).optional(),
  redirect_uris: z.array(z.string().max(2000)).max(50),
}).passthrough();

const TokenBody = z.object({
  grant_type: z.string().max(100),
  code: z.string().max(500).optional(),
  redirect_uri: z.string().max(2000).optional(),
  client_id: z.string().max(200).optional(),
  code_verifier: z.string().max(500).optional(),
  refresh_token: z.string().max(500).optional(),
}).passthrough();

const RevokeBody = z.object({
  token: z.string().max(500),
  client_id: z.string().max(200).optional(),
}).passthrough();

/** The query of an authorization request, as the client sent it. */
const AuthorizeParams = z.object({
  client_id: z.string().max(200).optional(),
  redirect_uri: z.string().max(2000).optional(),
  response_type: z.string().max(100).optional(),
  code_challenge: z.string().max(200).optional(),
  code_challenge_method: z.string().max(20).optional(),
  scope: z.string().max(500).optional(),
  state: z.string().max(2000).optional(),
  resource: z.string().max(2000).optional(),
}).passthrough();
type AuthorizeParams = z.infer<typeof AuthorizeParams>;

type AuthorizeCheck =
  | { ok: true; client: OAuthServerClient; redirectUri: string; codeChallenge: string; scope: string; state: string | undefined }
  /** `redirect`: where the error goes back to the client; absent when the client or its address is not trusted. */
  | { ok: false; error: string; description: string; redirect?: string };

/** `uri` with these parameters added, whatever its scheme (`cursor://…` included). */
function withParams(uri: string, params: Record<string, string | undefined>): string {
  const url = new URL(uri);
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
  return url.toString();
}

/**
 * RFC 6749 §4.1.2.1: an unknown client or redirect address is shown, never
 * redirected to (that would make this server an open redirector); every later
 * error goes back to the client's registered address.
 */
function checkAuthorize(params: AuthorizeParams): AuthorizeCheck {
  const client = getOAuthClient(params.client_id);
  if (!client) return { ok: false, error: 'invalid_client', description: 'This app is not registered with this Timon. Add it again from the app.' };
  const redirectUri = params.redirect_uri ?? (client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
  if (!redirectUri || !redirectUriRegistered(client, redirectUri)) {
    return { ok: false, error: 'invalid_request', description: 'This app asked to return to an address it did not register.' };
  }
  const back = (error: string, description: string): AuthorizeCheck => ({
    ok: false, error, description, redirect: withParams(redirectUri, { error, error_description: description, state: params.state }),
  });
  if (params.response_type !== 'code') return back('unsupported_response_type', 'only response_type=code is supported');
  if (params.code_challenge_method !== 'S256' || !validCodeChallenge(params.code_challenge)) {
    return back('invalid_request', 'PKCE with code_challenge_method=S256 is required');
  }
  let scope: string;
  try { scope = normalizeScope(params.scope); } catch (err) { return back('invalid_scope', (err as Error).message); }
  return { ok: true, client, redirectUri, codeChallenge: params.code_challenge, scope, state: params.state };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** The daemon's only page: a refusal it cannot send back to the client. */
function sendAuthorizePage(res: Response, status: number, title: string, message: string): void {
  const nonce = randomBytes(16).toString('base64');
  res.status(status)
    .set('Content-Security-Policy', `default-src 'none'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`)
    .set('X-Content-Type-Options', 'nosniff')
    .set('Referrer-Policy', 'no-referrer')
    .type('html')
    .send(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Timon</title>
<style nonce="${nonce}">body{font:14px/1.5 -apple-system,system-ui,sans-serif;max-width:540px;margin:60px auto;padding:0 20px}h1{font-size:18px}</style>
<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></html>`);
}

/**
 * Reached on the daemon's own address: checked here, then handed to the
 * consent page of the web app with the very same query, where the person's
 * session lives.
 */
function authorizeOnDaemon(req: Request, res: Response): void {
  const parsed = AuthorizeParams.safeParse(req.query);
  if (!parsed.success) { sendAuthorizePage(res, 400, 'Invalid request', 'The app sent a malformed authorization request.'); return; }
  const check = checkAuthorize(parsed.data);
  if (!check.ok) {
    if (check.redirect) { res.redirect(302, check.redirect); return; }
    sendAuthorizePage(res, 400, 'This app cannot connect', check.description);
    return;
  }
  const app = consentAppOrigin(req);
  if (!app) {
    sendAuthorizePage(res, 409, 'Open Timon to approve',
      'Timon does not know the address of its web interface from here. Add this connection from the address shown in Timon, under MCP.');
    return;
  }
  const query = new URL(req.originalUrl, 'http://placeholder').search;
  res.redirect(302, `${app}${OAUTH_AUTHORIZE_PATH}${query}`);
}

const formBody = express.urlencoded({ extended: false, limit: '16kb' });

function tokenEndpoint(req: Request, res: Response): void {
  const parsed = TokenBody.safeParse(req.body ?? {});
  if (!parsed.success) { oauthFailure(res, new OAuthError('invalid_request', 'malformed token request')); return; }
  const body = parsed.data;
  try {
    if (body.grant_type === 'authorization_code') {
      noStore(res).json(exchangeAuthorizationCode({
        code: body.code, clientId: body.client_id, redirectUri: body.redirect_uri, codeVerifier: body.code_verifier,
      }));
      return;
    }
    if (body.grant_type === 'refresh_token') {
      noStore(res).json(refreshOAuthGrant({ refreshToken: body.refresh_token, clientId: body.client_id }));
      return;
    }
    throw new OAuthError('unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
  } catch (err) {
    oauthFailure(res, err);
  }
}

function registerEndpoint(req: Request, res: Response): void {
  const parsed = RegisterBody.safeParse(req.body ?? {});
  if (!parsed.success) { oauthFailure(res, new OAuthError('invalid_client_metadata', 'redirect_uris is required')); return; }
  try {
    const client = registerOAuthClient({ name: parsed.data.client_name, redirectUris: parsed.data.redirect_uris });
    noStore(res).status(201).json({
      client_id: client.id,
      client_id_issued_at: Math.floor(client.createdAt / 1000),
      client_name: client.name,
      redirect_uris: client.redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: OAUTH_SCOPE,
    });
  } catch (err) {
    oauthFailure(res, err);
  }
}

function revokeEndpoint(req: Request, res: Response): void {
  const parsed = RevokeBody.safeParse(req.body ?? {});
  if (!parsed.success) { oauthFailure(res, new OAuthError('invalid_request', 'token is required')); return; }
  revokeOAuthToken(parsed.data.token, parsed.data.client_id);
  noStore(res).status(200).json({});
}

/** The consent is a person's act on a session of their own, never an agent's nor a relayed device's. */
function requireSession(req: Request, res: Response): string | null {
  if (!isSessionAuth(req.auth) || !req.auth.user) {
    res.status(403).json(apiError('session_required', 'only a signed-in person can approve an app'));
    return null;
  }
  return req.auth.user.id;
}

function requirePerson(req: Request, res: Response): string | null {
  if (!isPersonAuth(req.auth) || !req.auth.user) {
    res.status(403).json(apiError('person_required', 'only a signed-in person can manage connected apps'));
    return null;
  }
  return req.auth.user.id;
}

const DecisionBody = AuthorizeParams.extend({ approve: z.boolean() });

export function registerOAuthRoutes(app: Router): void {
  for (const path of [PROTECTED_RESOURCE_METADATA_PATH, `${PROTECTED_RESOURCE_METADATA_PATH}${MCP_PATH}`,
    `${PROTECTED_RESOURCE_METADATA_PATH}${REMOTE_MCP_PATH}`]) {
    app.get(path, resourceMetadata);
  }
  for (const path of [AUTHORIZATION_SERVER_METADATA_PATH, `${AUTHORIZATION_SERVER_METADATA_PATH}${MCP_PATH}`,
    `${AUTHORIZATION_SERVER_METADATA_PATH}${REMOTE_MCP_PATH}`]) {
    app.get(path, authorizationServerMetadata);
  }
  app.post(OAUTH_REGISTER_PATH, registerEndpoint);
  app.get(OAUTH_AUTHORIZE_PATH, authorizeOnDaemon);
  app.post(OAUTH_TOKEN_PATH, formBody, tokenEndpoint);
  app.post(OAUTH_REVOKE_PATH, formBody, revokeEndpoint);

  app.get('/api/remote-access', (req, res) => {
    if (!requirePerson(req, res)) return;
    res.json({ ...mcpAddress(), canPublish: req.auth?.isSuperadmin === true });
  });

  app.post('/api/remote-access/authorize/preview', (req, res) => {
    if (!requireSession(req, res)) return;
    const parsed = AuthorizeParams.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json(apiError('invalid_request', 'malformed authorization request')); return; }
    const check = checkAuthorize(parsed.data);
    if (!check.ok) {
      res.status(400).json({ ...apiError('authorize_refused', check.description), oauth_error: check.error, ...(check.redirect ? { redirect: check.redirect } : {}) });
      return;
    }
    const user = req.auth!.user!;
    res.json({
      client: { name: check.client.name, redirectHost: redirectHost(check.client) },
      account: { name: user.name, email: user.email },
    });
  });

  app.post('/api/remote-access/authorize', (req, res) => {
    const userId = requireSession(req, res);
    if (!userId) return;
    const parsed = DecisionBody.safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json(apiError('invalid_request', 'malformed authorization decision')); return; }
    const check = checkAuthorize(parsed.data);
    if (!check.ok) {
      res.status(400).json({ ...apiError('authorize_refused', check.description), oauth_error: check.error, ...(check.redirect ? { redirect: check.redirect } : {}) });
      return;
    }
    if (!parsed.data.approve) {
      res.json({ redirect: withParams(check.redirectUri, { error: 'access_denied', state: check.state }) });
      return;
    }
    const code = issueAuthorizationCode({
      clientId: check.client.id, userId, redirectUri: check.redirectUri, codeChallenge: check.codeChallenge, scope: check.scope,
    });
    noStore(res).json({ redirect: withParams(check.redirectUri, { code, state: check.state }) });
  });

  app.get('/api/remote-access/clients', (req, res) => {
    const userId = requirePerson(req, res);
    if (!userId) return;
    res.json({ clients: listOAuthGrants(userId) });
  });

  app.delete('/api/remote-access/clients/:id', (req, res) => {
    const userId = requirePerson(req, res);
    if (!userId) return;
    const id = String(req.params.id ?? '');
    if (!revokeOAuthGrant(id, userId)) { res.status(404).json(apiError('not_found', 'no such connected app')); return; }
    res.json({ ok: true });
  });
}
