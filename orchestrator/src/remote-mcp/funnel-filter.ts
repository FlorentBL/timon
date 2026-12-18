/**
 * The Tailscale Funnel filter: what a request that came in from the internet
 * may reach.
 *
 * Claude and ChatGPT call a custom connector from their own servers, so the
 * address they are given must be open on the internet (Funnel, port 443). That
 * same port serves the web interface to the tailnet, so Timon itself keeps the
 * internet out of everything but what a connector needs:
 *  - `/mcp`, the endpoint (it authenticates with its own grants, `auth.ts`);
 *  - `/oauth/register`, `/oauth/token`, `/oauth/revoke`, the client's own steps;
 *  - the `.well-known` OAuth metadata a client reads first.
 * Everything else answers 404, the consent page `/oauth/authorize` included:
 * the person approving a client is on the tailnet.
 *
 * Tailscale marks a request that came through Funnel with
 * `Tailscale-Funnel-Request: ?1`, overwrites a value the sender wrote, and
 * strips the identity headers a sender imitates; a request from the tailnet
 * carries no such header. The web app has its own copy of this rule
 * (`app/src/lib/funnel-filter.ts`, the two packages being independent): the
 * daemon refuses on its own as well, so a Funnel pointed at either is safe.
 */
import type { Request, Response } from 'express';

export const FUNNEL_HEADER = 'tailscale-funnel-request';

/** Exact spellings only: a path the allow-list does not name is refused, never normalised into one it does. */
const FUNNEL_ALLOWED_PATHS = new RegExp([
  String.raw`^\/mcp\/?$`,
  String.raw`^\/oauth\/(?:register|token|revoke)\/?$`,
  String.raw`^\/\.well-known\/oauth-(?:protected-resource|authorization-server)(?:\/mcp|\/api\/remote-mcp)?\/?$`,
].join('|'), 'i');

/**
 * Whether the request came in through Funnel. Any value counts, `?0` too:
 * Tailscale never writes anything but `?1`, so a header that is there at all
 * is either Funnel or someone imitating the tailnet's absence of it, and
 * refusing is the safe reading of both.
 */
export function isFunnelRequest(headers: Readonly<Record<string, string | string[] | undefined>>): boolean {
  return Object.keys(headers).some((name) => name.toLowerCase() === FUNNEL_HEADER);
}

/** Whether a request that came through Funnel may reach `pathname` (no query string). */
export function funnelMayReach(pathname: string): boolean {
  return FUNNEL_ALLOWED_PATHS.test(pathname);
}

/** The path of a raw request URL, without its query string. */
export function pathnameOf(rawUrl: string | undefined): string {
  const url = rawUrl ?? '/';
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

/** Whether this request must be refused: it came through Funnel for a path a connector does not need. */
export function funnelRefuses(headers: Readonly<Record<string, string | string[] | undefined>>, rawUrl: string | undefined): boolean {
  return isFunnelRequest(headers) && !funnelMayReach(pathnameOf(rawUrl));
}

/**
 * Answers 404 and returns `true` when the request came through Funnel for a
 * path outside the connector's: the same answer as a path that does not exist,
 * before any credential is read.
 */
export function refuseFunnelRequest(req: Request, res: Response): boolean {
  if (!funnelRefuses(req.headers, req.originalUrl || req.url)) return false;
  res.status(404).json({ error: 'not found' });
  return true;
}
