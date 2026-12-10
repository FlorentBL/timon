/**
 * The pure half of the MCP relay (`mcp-relay.ts`): which requests it takes and
 * which headers it passes on. No server import, so the proxy (`src/proxy.ts`)
 * and the tests load it as is.
 */

/** Where the MCP endpoint is relayed on the web app's address (`app/api/mcp-relay`). */
export const MCP_RELAY_PATH = '/api/mcp-relay';

/**
 * The host the client used, carried across the proxy's rewrite of `/mcp`:
 * Next hands the rewritten request its own host (`localhost:<port>`), which
 * would make the daemon name an address the client cannot reach.
 */
export const MCP_CLIENT_HOST_HEADER = 'x-timon-mcp-client-host';

/**
 * `/mcp` is two things on the web app's address: the MCP page a person opens,
 * and the endpoint an outside MCP client was given (the daemon's path, so the
 * one address works on both). A browser opening the page asks for HTML; a
 * client posts JSON-RPC or asks for an event stream.
 */
export function isMcpClientRequest(req: { method: string; headers: { get(name: string): string | null } }, pathname: string): boolean {
  if (pathname !== '/mcp' && pathname !== '/mcp/') return false;
  const method = req.method.toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return true;
  return !(req.headers.get('accept') ?? '').includes('text/html');
}

/**
 * The OAuth metadata a client reads, at the paths RFC 9728 and RFC 8414 derive
 * from the MCP address. Served through the relay rather than a
 * `app/.well-known/` folder: a dot folder is ignored by git and may be left
 * out of a package.
 */
const METADATA_PATH = /^\/\.well-known\/(oauth-protected-resource|oauth-authorization-server)(\/mcp|\/api\/remote-mcp)?\/?$/;

/**
 * Where the proxy rewrites a request an outside MCP client makes on the web
 * app's address, or null when it is not one. The relay route reads the
 * daemon path back with `relayDaemonPath`.
 */
export function mcpRelayRewrite(req: { method: string; headers: { get(name: string): string | null } }, pathname: string): string | null {
  if (isMcpClientRequest(req, pathname)) return MCP_RELAY_PATH;
  const meta = METADATA_PATH.exec(pathname);
  if (!meta) return null;
  return `${MCP_RELAY_PATH}/well-known/${meta[1]}${meta[2] ?? ''}`;
}

/**
 * The daemon path the relay forwards to, from the segments after
 * `/api/mcp-relay`: nothing is `/mcp`, `well-known/…` is one of the metadata
 * paths, anything else is refused (null) so the relay never reaches another
 * daemon route.
 */
export function relayDaemonPath(segments: readonly string[]): string | null {
  if (segments.length === 0) return '/mcp';
  if (segments[0] !== 'well-known') return null;
  const path = `/.well-known/${segments.slice(1).join('/')}`;
  return METADATA_PATH.test(path) ? path.replace(/\/$/, '') : null;
}

const REQUEST_HEADERS = ['authorization', 'content-type', 'accept', 'mcp-protocol-version', 'origin', 'user-agent'] as const;

function firstValue(raw: string | null): string | null {
  const value = raw?.split(',')[0]?.trim();
  return value ? value : null;
}

/**
 * What reaches the daemon of a client's request: its own headers, never the
 * browser session's cookie, and the host it used as `X-Forwarded-Host` (the
 * scheme only when a proxy in front said it: the daemon infers it otherwise).
 * Whatever a client writes there only names its own answer's URLs, and the
 * daemon admits no name its host policy refuses (`remote-mcp/origin.ts`).
 */
export function relayHeaders(incoming: { get(name: string): string | null }): Headers {
  const out = new Headers();
  for (const name of REQUEST_HEADERS) {
    const value = incoming.get(name);
    if (value) out.set(name, value);
  }
  const host = firstValue(incoming.get(MCP_CLIENT_HOST_HEADER)) ?? firstValue(incoming.get('host'));
  if (host) out.set('x-forwarded-host', host);
  const proto = firstValue(incoming.get('x-forwarded-proto'));
  if (proto === 'https' || proto === 'http') out.set('x-forwarded-proto', proto);
  return out;
}
