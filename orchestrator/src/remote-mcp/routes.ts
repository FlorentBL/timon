/**
 * The remote MCP endpoint, Streamable HTTP transport (MCP 2025-03-26 and
 * 2025-06-18): one POST per JSON-RPC message (or batch), answered with
 * `application/json`. Stateless — no `Mcp-Session-Id`, no server-initiated
 * stream: GET and DELETE answer 405, which the transport allows.
 *
 * Served at `/api/remote-mcp` (where plugins hand their missions' tokens) and
 * at `/mcp`, the short address a person pastes into an outside client; both
 * accept both grants (`auth.ts`).
 *
 * It listens wherever the daemon listens (loopback by default); reaching it
 * from another machine is the operator's choice of tunnel (`docs/SECURITY.md`).
 */
import type { Request, Response, Router } from 'express';
import { isUserGrant, MCP_PATH, REMOTE_MCP_PATH, refuseRemoteMcp, remoteMcpGrant, type McpGrant } from './auth.js';
import {
  handleRemoteMcpMessage, INVALID_REQUEST, isSupportedProtocolVersion, PARSE_ERROR, type JsonRpcResponse,
} from './server.js';

/**
 * A browser page elsewhere must not drive the endpoint through a user's
 * tunnel (DNS rebinding, which the MCP transport asks servers to guard
 * against). Agents send no `Origin`; a browser on the same host does.
 */
function crossOrigin(req: Request): boolean {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || origin.length === 0) return false;
  // Relayed by the web app, the host the browser used travels in
  // `X-Forwarded-Host`; a page elsewhere cannot set it without a CORS
  // preflight this endpoint never grants.
  const forwarded = req.headers['x-forwarded-host'];
  const host = typeof forwarded === 'string' && forwarded ? forwarded.split(',')[0]!.trim() : req.headers.host;
  try {
    return new URL(origin).host !== host;
  } catch {
    return true;
  }
}

function methodNotAllowed(_req: Request, res: Response): void {
  res.status(405).set('Allow', 'POST').json({ error: 'method not allowed' });
}

/** For a log line: which grant, never a secret nor a person's name. */
function grantLabel(grant: McpGrant): string {
  return isUserGrant(grant) ? `client grant ${grant.id.slice(0, 8)}` : `mission ${grant.missionId.slice(0, 8)}`;
}

async function handle(req: Request, res: Response): Promise<void> {
  // The auth middleware attached it; without it nothing here runs, whatever
  // other credential the request carried.
  const grant = remoteMcpGrant(req);
  if (!grant) { refuseRemoteMcp(req, res); return; }
  if (crossOrigin(req)) { res.status(403).json({ error: 'cross-origin request refused' }); return; }
  const version = req.headers['mcp-protocol-version'];
  if (typeof version === 'string' && !isSupportedProtocolVersion(version)) {
    res.status(400).json({ error: `unsupported MCP protocol version ${version}` });
    return;
  }
  if (!req.is('application/json')) {
    res.status(415).json({ jsonrpc: '2.0', id: null, error: { code: PARSE_ERROR, message: 'expected application/json' } });
    return;
  }
  const body: unknown = req.body;
  const batch = Array.isArray(body);
  const messages: unknown[] = batch ? body : [body];
  if (messages.length === 0) {
    res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: INVALID_REQUEST, message: 'empty batch' } });
    return;
  }
  try {
    const answers: JsonRpcResponse[] = [];
    for (const msg of messages) {
      const answer = await handleRemoteMcpMessage(msg, grant);
      if (answer) answers.push(answer);
    }
    if (answers.length === 0) { res.status(202).end(); return; }
    res.json(batch ? answers : answers[0]);
  } catch (err) {
    console.warn(`[remote-mcp] request failed for ${grantLabel(grant)}: ${(err as Error).message}`);
    res.status(500).json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: 'internal error' } });
  }
}

export function registerRemoteMcpRoutes(app: Router): void {
  for (const path of [REMOTE_MCP_PATH, MCP_PATH]) {
    app.post(path, handle);
    app.get(path, methodNotAllowed);
    app.delete(path, methodNotAllowed);
  }
}
