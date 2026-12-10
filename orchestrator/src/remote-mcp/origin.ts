/**
 * The origin an outside MCP client used to reach this daemon, rebuilt from
 * the request: the OAuth metadata (RFC 9728, RFC 8414) must name absolute
 * URLs on THAT origin, or the client follows them to an address it cannot
 * reach. One daemon answers under several at once: the loopback, its tailnet
 * name (`tailscale serve`), and the web app's public address, which relays
 * these paths here (`app/src/lib/ui/mcp-relay.ts`).
 *
 * `X-Forwarded-Host` is read because the web app's relay sets it; any client
 * may send it, but it only changes the URLs in the answer to that same client,
 * and only to a name the daemon's host policy already admits (`http-host.ts`).
 * Nothing here is ever stored or used to decide who may do what.
 */
import type { Request } from 'express';
import { isIP } from 'node:net';
import { config } from '../config/load.js';
import { daemonHostPolicy, hostAllowed, hostnameOfHeader } from '../http-host.js';

function firstValue(header: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(header) ? header[0] : header;
  const value = raw?.split(',')[0]?.trim();
  return value ? value : undefined;
}

function hostOf(req: Request): string | undefined {
  const forwarded = firstValue(req.headers['x-forwarded-host']);
  if (forwarded && hostAllowed(forwarded, daemonHostPolicy(config()))) return forwarded;
  return firstValue(req.headers.host);
}

/**
 * The scheme the client used. A proxy says it (`X-Forwarded-Proto`); without
 * one, a `.ts.net` name is only ever served over HTTPS by Tailscale, and a
 * name behind a declared TLS proxy too. The daemon itself never terminates TLS.
 */
function schemeOf(req: Request, hostname: string): 'http' | 'https' {
  const forwarded = firstValue(req.headers['x-forwarded-proto']);
  if (forwarded === 'https' || forwarded === 'http') return forwarded;
  if (hostname.endsWith('.ts.net')) return 'https';
  const local = hostname === 'localhost' || hostname.endsWith('.localhost') || isIP(hostname) !== 0;
  return !local && config().daemon.behindTlsProxy ? 'https' : 'http';
}

/** `https://host[:port]`, or `null` when the request names no usable host. */
export function requestOrigin(req: Request): string | null {
  const host = hostOf(req);
  if (!host) return null;
  const hostname = hostnameOfHeader(host);
  if (hostname === null) return null;
  try {
    const url = new URL(`${schemeOf(req, hostname)}://${host}`);
    if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}
