/**
 * Authentication of the remote MCP endpoint. Called by the daemon's auth
 * middleware (`plugins-bundled/http/auth.ts`) BEFORE any other credential is
 * looked at, so this path accepts the two MCP grants and nothing else:
 *  - a mission's `tmcp_` token, issued by a plugin (`tokens.ts`);
 *  - an outside client's `tmoa_` OAuth access token, approved by a person
 *    (`oauth-store.ts`).
 * Refused whatever else it carries:
 *  - the daemon-token: it is the operator's superadmin credential, and the
 *    operator's own agents use the stdio server; letting it through here would
 *    turn a tunnelled endpoint into a superadmin door;
 *  - a mission `api_tokens` row nor a session cookie: those open the REST
 *    API, this endpoint is reserved to the narrower grants.
 * The token is read from `Authorization: Bearer` only, never the query string.
 */
import type { Request, Response } from 'express';
import { verifyRemoteMcpToken, type RemoteMcpGrant } from './tokens.js';
import { verifyOAuthAccessToken, type RemoteMcpUserGrant } from './oauth-store.js';
import { requestOrigin } from './origin.js';
import { remoteMcpEnabled } from './switch.js';

export const REMOTE_MCP_PATH = '/api/remote-mcp';
/**
 * The address a person pastes into an outside client. Short, and outside
 * `/api/` on purpose: the web app reserves that prefix (its catch-all answers
 * 404 there), and serves this path itself in front of the daemon.
 */
export const MCP_PATH = '/mcp';

/** Where the protected resource metadata of `MCP_PATH` lives (RFC 9728 §3.1). */
export const PROTECTED_RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource';

// Express matches routes case-insensitively and ignores a trailing slash: the
// gate must catch every spelling the routes would answer.
const REMOTE_MCP_PATH_RE = /^\/(?:api\/remote-mcp|mcp)\/?$/i;

export type McpGrant = RemoteMcpGrant | RemoteMcpUserGrant;

const grants = new WeakMap<Request, McpGrant>();

export function isRemoteMcpPath(path: string): boolean {
  return REMOTE_MCP_PATH_RE.test(path);
}

export function isUserGrant(grant: McpGrant): grant is RemoteMcpUserGrant {
  return 'kind' in grant && grant.kind === 'user';
}

/** The grant the middleware attached to this request, if any. */
export function remoteMcpGrant(req: Request): McpGrant | undefined {
  return grants.get(req);
}

/**
 * 401 with the pointer an MCP client follows to start OAuth on its own
 * (RFC 9728 §5.1): this is what turns one pasted address into a sign-in page.
 */
export function refuseRemoteMcp(req: Request, res: Response): void {
  // Switched off, there is no OAuth server to point at (`switch.ts`).
  const origin = remoteMcpEnabled() ? requestOrigin(req) : null;
  const challenge = origin
    ? `Bearer realm="timon-mcp", resource_metadata="${origin}${PROTECTED_RESOURCE_METADATA_PATH}${MCP_PATH}"`
    : 'Bearer realm="timon-mcp"';
  res.status(401).set('WWW-Authenticate', challenge).json({ error: 'unauthorized' });
}

function verify(raw: string): McpGrant | undefined {
  const mission = verifyRemoteMcpToken(raw);
  if (mission) return mission;
  // Switched off, an access token issued while it was on opens nothing.
  return remoteMcpEnabled() ? verifyOAuthAccessToken(raw) : undefined;
}

/** `true` with the grant attached, or `false` after answering 401. */
export function authenticateRemoteMcp(req: Request, res: Response): boolean {
  const header = req.headers.authorization;
  const match = typeof header === 'string' ? /^Bearer\s+(\S+)$/i.exec(header.trim()) : null;
  const grant = match?.[1] ? verify(match[1]) : undefined;
  if (!grant) {
    refuseRemoteMcp(req, res);
    return false;
  }
  grants.set(req, grant);
  return true;
}
