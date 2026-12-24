/**
 * `/mcp-relay/<route>/<agent>` — the daemon's side of the MCP relay
 * (`mcp-relay.ts`), for a server that carries a credential. Mounted on the daemon's own listener, BEFORE its auth and
 * body parser (`kernel-boot.ts`): the path takes its own relay token and
 * nothing else, and the body must reach the upstream byte for byte.
 *
 * Refused with one indistinct 403 (no oracle on which routes or agents exist):
 * a peer that is not this machine's loopback, a request a local proxy forwards,
 * a `Host` that does not name the loopback (a DNS-rebinding page in a browser),
 * a path of another shape, a token not minted for this route and agent, a
 * mission that is not this agent's, a route whose server was deleted or moved,
 * a server no longer among the mission's — all read again at every request, so
 * detaching a server from the agent, or deleting the agent, closes its route at
 * once (a Kanban task's mission keeps the list it was launched with).
 *
 * On the way out: the agent's `Authorization`, cookies and relay token are
 * dropped, the stored headers and the CURRENT bearer added; only same-origin
 * redirects are followed (3 at most); a 401 refreshes an OAuth token once and
 * replays (a key nothing can renew is not replayed). A server with no usable connection answers a JSON-RPC error with a
 * 200, never a 401 — a 401 would have the CLI start an OAuth flow of its own.
 * A Google server (`mcp-google.ts`) says why in that error: the account must
 * be reconnected, the service was not granted, the connector is off.
 * It reaches only an agent whose own configuration lists it: a mission's
 * extra or replacement servers never bring one (`missionHasServer`).
 * The relay token, the bearer and the stored headers are never logged.
 *
 * A `plugin` server (a route of a plugin's own) leaves nothing: after the same
 * checks, the request is handed in process to the plugin's own router
 * (`plugins/plugin-route-dispatch.ts`) at its path, with the identity a request
 * bearing the mission's OWN api token gets (`missionRequestAuth`), built from
 * the token's row, which may also use THAT plugin when the mission's account
 * may (`relayedPluginRouteAuth`, the one exception to the mission token's cap,
 * for this dispatch only): that token is never read, sent or written, and the relay
 * token, the CLI's `Authorization` and its cookies are removed before the
 * plugin sees the request. A plugin not loaded, or that the mission's account
 * may not use, answers the JSON-RPC error of a server not connected.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import type { NextFunction, Request, RequestHandler, Response as ExpressResponse } from 'express';
import { existsSync } from 'node:fs';
import { canonicalAgentName, loadConfig } from './agent-config.js';
import { dbApi } from './db.js';
import { applyMissionMcpServers } from './mission-mcp-servers.js';
import { agentConfig } from './paths.js';
import { isConversionSource } from './users/conversion-mission.js';
import { readOnlySource } from './read-only-mission.js';
import { isLoopbackPeer, proxyHeaderOf } from './http-peer.js';
import {
  isBridgedStdioMcp, isGoogleMcpServer, mcpPluginRoute, mcpRelayServerForRoute, mcpRelayUpstream,
  type McpRelayRefusal, type McpRelayUpstream,
} from './mcp.js';
import type { StdioBridge } from './mcp-stdio-bridge.js';
import { stdioBridgeFor } from './mcp-stdio-bridges.js';
import { MCP_RELAY_HEADER, isMcpRelayAgent, isMcpRelayRoute, mcpRelayKey, verifyMcpRelayToken } from './mcp-relay.js';
import { assertMcpLiteralAllowed, mcpPinnedLookup } from './mcp-url-guard.js';
import { DestinationRefusedError, guardedFetch, type DestinationPolicy } from './plugins/net-guard.js';
import { pluginRouteDispatcher, type PluginRouteDispatcher } from './plugins/plugin-route-dispatch.js';
import { relayedPluginRouteAuth } from './plugins-bundled/http/auth.js';
import { createRequestObserver } from './kernel/request-observer.js';
import { createBodyParser } from './kernel/body-parser.js';
import { createBetaGate } from './license/beta-gate.js';
import { viewerFromRequest, type RequestAuth } from './users/identity.js';
import { thirdPartyPluginVisible } from './users/surfaces.js';

/** An MCP message is a JSON-RPC request; anything this large is not one. */
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const MAX_REDIRECTS = 3;

const PATH_RE = /^\/mcp-relay\/([^/]+)\/([^/]+)\/?$/;

// Never forwarded upstream: they describe this hop, or they are the agent's
// credentials — the relay speaks for the daemon, with the daemon's.
const DROPPED_REQUEST = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'host', 'content-length',
  'authorization', 'cookie', 'origin', 'referer', MCP_RELAY_HEADER,
]);

// Never handed back: hop-by-hop, a cookie for an origin the CLI does not talk
// to, and a challenge that would start the CLI's own OAuth flow.
const DROPPED_RESPONSE = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'te', 'trailer', 'transfer-encoding', 'upgrade',
  'set-cookie', 'www-authenticate',
]);

/** Plain http and the LAN stay open to a server a human declared; `public_only` ones are pinned. */
const POLICY: DestinationPolicy = { allowPrivateNetwork: true, allowPlainHttp: true };

const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '::1']);

export type McpRelayDeps = {
  /** `null` while the vault is off: every request is then refused. */
  key: () => Buffer | null;
  /** The agent a mission belongs to, `null` when it does not exist. */
  missionAgent: (missionId: string) => string | null;
  serverForRoute: (route: string) => string | null;
  /** Whether the server is, right now, among the servers this agent's mission runs with. */
  attached: (missionId: string, agent: string, serverId: string) => boolean;
  upstream: (id: string, rejected: string | undefined, caller: { missionId: string; agent: string }, route: string) => Promise<McpRelayUpstream | McpRelayRefusal | null>;
  /** Whether the server is a stdio one the daemon runs itself (`mcp-stdio-bridge.ts`). */
  bridged: (serverId: string) => boolean;
  /** Its running bridge for this mission, started when none runs; `null` when it cannot start. */
  bridge: (missionId: string, agent: string, serverId: string) => Promise<StdioBridge | null>;
  /** The plugin route a `plugin` server leads to; `null` for any other server. */
  pluginRoute: (serverId: string) => { pluginId: string; path: string } | null;
  /**
   * The identity of a request bearing the mission's own api token, plus the use
   * of THIS plugin when the mission's account holds it (`relayedPluginRouteAuth`);
   * `null` when that token would be refused.
   */
  missionAuth: (missionId: string, pluginId: string) => RequestAuth | null;
  /** The plugin's own routers, `null` while it is not loaded. */
  pluginRouter: (pluginId: string) => PluginRouteDispatcher | null;
  /** Whether this identity may use the plugin: the rule of a plain request to its routes. */
  pluginUsable: (auth: RequestAuth, pluginId: string) => boolean;
  /** What a plain request passes between the daemon's auth and a route: observer, beta gate, body parser. */
  beforePluginRoute: () => RequestHandler[];
};

const DEFAULT_DEPS: McpRelayDeps = {
  key: mcpRelayKey,
  missionAgent: (missionId) => dbApi.getMission(missionId)?.agent_name ?? null,
  serverForRoute: mcpRelayServerForRoute,
  attached: missionHasServer,
  upstream: mcpRelayUpstream,
  bridged: isBridgedStdioMcp,
  bridge: stdioBridgeFor,
  pluginRoute: mcpPluginRoute,
  missionAuth: relayedPluginRouteAuth,
  pluginRouter: pluginRouteDispatcher,
  pluginUsable: (auth, pluginId) => thirdPartyPluginVisible(viewerFromRequest({ auth }), pluginId),
  beforePluginRoute: () => [createRequestObserver(), createBetaGate(), createBodyParser()],
};

/**
 * The spawn's own composition (`applyMissionMcpServers`), on the agent's
 * configuration as it is now: a server unticked on the agent, or an agent
 * deleted, is out at the next request — not at the next spawn. A mission that
 * converts a browser recording runs with none (`agent.ts`).
 */
export function missionHasServer(missionId: string, agent: string, serverId: string): boolean {
  const mission = dbApi.getMission(missionId);
  if (!mission || mission.agent_name !== agent) return false;
  if (isConversionSource(mission.source_meta) || readOnlySource(mission.source_meta)) return false;
  if (!existsSync(agentConfig(canonicalAgentName(agent)))) return false;
  let cfg: ReturnType<typeof loadConfig>;
  try {
    cfg = loadConfig(agent);
  } catch {
    return false;
  }
  // A Google account's server is granted to an agent by a person, on the agent itself.
  if (isGoogleMcpServer(serverId) && !(cfg.mcp_servers ?? []).includes(serverId)) return false;
  const servers = { mcp_servers: cfg.mcp_servers, excluded_mcp_servers: cfg.excluded_mcp_servers };
  applyMissionMcpServers(servers, mission);
  return Array.isArray(servers.mcp_servers) && servers.mcp_servers.includes(serverId);
}

export function isMcpRelayPath(path: string): boolean {
  // Every spelling of the prefix: none may fall through to the API's own auth.
  return /^\/mcp-relay(\/|$)/i.test(path);
}

/** The hostname of a `Host` header: `[::1]:3001` → `::1`, `localhost:3001` → `localhost`. */
function hostnameOf(host: string | undefined): string | null {
  if (!host) return null;
  const value = host.trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end > 0 ? value.slice(1, end) : null;
  }
  return value.split(':')[0] ?? null;
}

function isLoopbackHostname(hostname: string | null): boolean {
  return hostname !== null && (LOOPBACK_NAMES.has(hostname) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname));
}

function forbid(res: ServerResponse): void {
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(403, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'forbidden' }));
}

async function readBody(req: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.byteLength;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/** The JSON-RPC id of a parsed request. */
function rpcIdOfValue(parsed: unknown): string | number | null {
  const id = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as { id?: unknown }).id : undefined;
  return typeof id === 'string' || typeof id === 'number' ? id : null;
}

/** The JSON-RPC id of the request, so the CLI pairs the error with its call. */
function rpcIdOf(body: Buffer | undefined): string | number | null {
  if (!body?.byteLength) return null;
  try {
    return rpcIdOfValue(JSON.parse(body.toString('utf8')));
  } catch {
    return null;
  }
}

/** No usable connection: an error the model can read, in a shape that starts no OAuth flow. */
function notConnected(res: ServerResponse, method: string, body: Buffer | undefined, serverId: string, detail?: McpRelayRefusal): void {
  notConnectedFor(res, method, rpcIdOf(body), serverId, detail);
}

function notConnectedFor(res: ServerResponse, method: string, rpcId: string | number | null, serverId: string, detail?: McpRelayRefusal): void {
  if (res.headersSent) { res.destroy(); return; }
  // A GET opens the optional event stream: 405 is the spec's "none here", which a client accepts quietly.
  if (method === 'GET') {
    res.writeHead(405, { 'content-type': 'application/json', allow: 'POST' });
    res.end(JSON.stringify({ error: 'not connected' }));
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({
    jsonrpc: '2.0',
    id: rpcId,
    error: {
      code: -32001,
      message: detail?.refusal ?? `MCP server ${serverId} is not connected, or refused its credentials: check it in Timon, under Marketplace → MCP connectors.`,
      data: { reason: detail?.reason ?? 'upstream_unavailable' },
    },
  }));
}

function upstreamHeaders(req: IncomingMessage, upstream: McpRelayUpstream): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || DROPPED_REQUEST.has(name) || proxyHeaderOf({ [name]: true }) !== undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }
  for (const [name, value] of Object.entries(upstream.headers)) headers.set(name, value);
  return headers;
}

async function forward(
  req: IncomingMessage, upstream: McpRelayUpstream, body: Buffer | undefined, signal: AbortSignal,
): Promise<Response> {
  const origin = new URL(upstream.url).origin;
  return guardedFetch(upstream.url, {
    method: req.method,
    headers: upstreamHeaders(req, upstream),
    body: body?.byteLength ? new Uint8Array(body) : undefined,
    signal,
  }, {
    maxRedirects: MAX_REDIRECTS,
    // No time limit of the relay's own: a server that asks the person to
    // confirm (MCP elicitation) keeps its `tools/call` response open, silent,
    // until the card is answered. The CLI closing its side aborts the request.
    idleMs: 0,
    destination: (url) => {
      // The credential is the server's, for its origin: a hop elsewhere is refused, not stripped and followed.
      if (url.origin !== origin) throw new DestinationRefusedError('redirect to another origin refused');
      if (upstream.publicOnly) assertMcpLiteralAllowed(url.hostname);
      return POLICY;
    },
    ...(upstream.publicOnly ? { lookup: mcpPinnedLookup } : {}),
  });
}

async function relay(req: Request, res: ExpressResponse, deps: McpRelayDeps): Promise<void> {
  // The TCP peer, not `req.ip`; a forwarding header means a local proxy speaking for someone else;
  // the `Host` a browser page sends after a DNS rebinding names the attacker's domain.
  if (!isLoopbackPeer(req) || proxyHeaderOf(req.headers) !== undefined || !isLoopbackHostname(hostnameOf(req.headers.host))) {
    forbid(res);
    return;
  }
  const match = PATH_RE.exec(req.path);
  const route = match?.[1] ?? '';
  let agent = '';
  try { agent = decodeURIComponent(match?.[2] ?? ''); } catch { agent = ''; }
  if (!isMcpRelayRoute(route) || !isMcpRelayAgent(agent)) {
    forbid(res);
    return;
  }
  const token = req.headers[MCP_RELAY_HEADER];
  const key = typeof token === 'string' ? deps.key() : null;
  const missionId = key && typeof token === 'string' ? verifyMcpRelayToken(key, token, route, agent) : null;
  if (!missionId || deps.missionAgent(missionId) !== agent) {
    forbid(res);
    return;
  }
  // Read at every request: deleting the server, or changing its url, closes the route at once.
  const serverId = deps.serverForRoute(route);
  if (!serverId || !deps.attached(missionId, agent, serverId)) {
    forbid(res);
    return;
  }
  const method = req.method ?? 'GET';
  // Before the body is read: a plugin route reads it with the daemon's own parser.
  const pluginRoute = deps.pluginRoute(serverId);
  if (pluginRoute) {
    await toPluginRoute(req, res, deps, { missionId, serverId }, pluginRoute, method);
    return;
  }
  const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
  if (body === null) {
    res.status(413).json({ error: 'request body too large' });
    return;
  }
  if (deps.bridged(serverId)) {
    await toBridge(req, res, deps, { missionId, agent, serverId }, method, body);
    return;
  }
  const caller = { missionId, agent };
  const first = await deps.upstream(serverId, undefined, caller, route);
  if (!first || !('headers' in first)) {
    notConnected(res, method, body, serverId, first ?? undefined);
    return;
  }
  let upstream: McpRelayUpstream = first;
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  let response: Response;
  try {
    response = await forward(req, upstream, body, abort.signal);
    if (response.status === 401) {
      await response.body?.cancel().catch(() => undefined);
      const next = await deps.upstream(serverId, upstream.headers.Authorization ?? upstream.headers.authorization ?? '', caller, route);
      if (!next || !('headers' in next)) {
        notConnected(res, method, body, serverId, next ?? { reason: 'upstream_unauthorized' });
        return;
      }
      upstream = next;
      response = await forward(req, upstream, body, abort.signal);
      if (response.status === 401) {
        await response.body?.cancel().catch(() => undefined);
        upstream.onUnauthorized?.();
        notConnected(res, method, body, serverId, { reason: 'upstream_unauthorized' });
        return;
      }
    }
  } catch (error) {
    if (abort.signal.aborted) return;
    const refused = error instanceof DestinationRefusedError;
    // Transport errors can quote the URL or the entire Authorization header.
    console.warn(`[timon] mcp relay ${serverId} (agent ${agent}): ${refused ? 'destination refused' : 'upstream failed'}`);
    if (!res.headersSent) res.status(502).json({ error: refused ? 'destination refused' : 'upstream unreachable' });
    return;
  }
  const out: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    if (!DROPPED_RESPONSE.has(name)) out[name] = value;
  });
  // The body may have been decompressed, or will be streamed: its length is not the upstream's.
  delete out['content-length'];
  res.writeHead(response.status, out);
  if (!response.body) { res.end(); return; }
  const stream = Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

/**
 * A stdio server the daemon runs: the request goes to its process, not to an
 * url. `DELETE` ends no session — the process lives as long as its mission.
 */
async function toBridge(
  req: Request, res: ExpressResponse, deps: McpRelayDeps,
  caller: { missionId: string; agent: string; serverId: string }, method: string, body: Buffer | undefined,
): Promise<void> {
  if (method !== 'POST' && method !== 'GET') {
    res.writeHead(405, { allow: 'GET, POST' }).end();
    return;
  }
  const bridge = await deps.bridge(caller.missionId, caller.agent, caller.serverId);
  if (!bridge) {
    notConnected(res, method, body, caller.serverId);
    return;
  }
  if (method === 'GET') await bridge.openStream(req, res);
  else await bridge.post(req, res, body ?? Buffer.alloc(0));
}

/** Headers the plugin never sees: this hop's credential (the relay token) and the CLI's own. */
const HIDDEN_FROM_PLUGIN = new Set([MCP_RELAY_HEADER, 'authorization', 'proxy-authorization', 'cookie']);

function hideCredentials(req: IncomingMessage): void {
  for (const name of HIDDEN_FROM_PLUGIN) delete req.headers[name];
  // `rawHeaders` holds them too, as name/value pairs: cut them in place.
  for (let i = req.rawHeaders.length - 2; i >= 0; i -= 2) {
    if (HIDDEN_FROM_PLUGIN.has((req.rawHeaders[i] ?? '').toLowerCase())) req.rawHeaders.splice(i, 2);
  }
}

function isRoutingSignal(err: unknown): boolean {
  return err === undefined || err === null || err === 'route' || err === 'router';
}

/** Runs one middleware; `true` when it passed the request on, `false` when it answered or failed. */
function through(handler: RequestHandler, req: Request, res: ExpressResponse): Promise<boolean> {
  return new Promise((resolve) => {
    const answered = (): void => resolve(false);
    res.once('close', answered);
    handler(req, res, (err?: unknown) => {
      res.off('close', answered);
      if (isRoutingSignal(err)) { resolve(true); return; }
      if (!res.headersSent) {
        const status = (err as { status?: unknown }).status;
        // The body parser's refusal of a malformed body is the client's; anything else is the relay's.
        if (status === 400) res.status(400).json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        else res.status(typeof status === 'number' && status > 400 && status < 600 ? status : 500).json({ error: 'relay failure' });
      }
      resolve(false);
    });
  });
}

/**
 * A route of a plugin's own: dispatched in process to the plugin's router, as
 * the mission. Nothing is fetched and no credential is forwarded: the identity
 * is put on the request object itself, where only the daemon writes.
 */
async function toPluginRoute(
  req: Request, res: ExpressResponse, deps: McpRelayDeps,
  caller: { missionId: string; serverId: string }, target: { pluginId: string; path: string }, method: string,
): Promise<void> {
  hideCredentials(req);
  // Read again at every request: the account losing the plugin, or the plugin unloaded, closes the route at once.
  const auth = deps.missionAuth(caller.missionId, target.pluginId);
  const router = deps.pluginRouter(target.pluginId);
  if (!auth || !router || !deps.pluginUsable(auth, target.pluginId)) {
    const body = method === 'GET' || method === 'HEAD' ? undefined : await readBody(req);
    notConnected(res, method, body ?? undefined, caller.serverId);
    return;
  }
  const { prefix, handle } = router;
  req.auth = auth;
  // The path the plugin declared, under its own prefix: the relay's route and agent are not the plugin's business.
  req.url = `${prefix}${target.path}`;
  req.originalUrl = req.url;
  for (const handler of deps.beforePluginRoute()) {
    if (!(await through(handler, req, res))) return;
  }
  // What the plugin's mount makes of it: its prefix as the base, its path as the url.
  req.baseUrl = prefix;
  req.url = target.path;
  await new Promise<void>((resolve) => {
    res.once('close', () => resolve());
    handle(req, res, (err?: unknown) => {
      if (!isRoutingSignal(err)) {
        if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
      } else if (!res.headersSent) {
        // No route of the plugin answers that path: the server is unusable, not missing.
        notConnectedFor(res, method, rpcIdOfValue(req.body), caller.serverId);
      }
      resolve();
    });
  });
}

/** Answers every `/mcp-relay…` path itself; anything else goes on to the API. */
export function createMcpRelayMiddleware(deps: Partial<McpRelayDeps> = {}): RequestHandler {
  const full: McpRelayDeps = { ...DEFAULT_DEPS, ...deps };
  return (req: Request, res: ExpressResponse, next: NextFunction): void => {
    if (!isMcpRelayPath(req.path)) { next(); return; }
    relay(req, res, full).catch(() => {
      console.warn('[timon] mcp relay: request failed');
      if (!res.headersSent) res.status(502).json({ error: 'relay failure' });
      else res.destroy();
    });
  };
}
