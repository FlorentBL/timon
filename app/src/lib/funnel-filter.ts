/**
 * The Tailscale Funnel filter of the web app: what a request that came in from
 * the internet may reach. Copy of `orchestrator/src/remote-mcp/funnel-filter.ts`
 * (the two packages are independent), with one more rule that only the app has.
 *
 * Funnel is opened on port 443, which also serves the interface to the
 * tailnet, so Timon refuses everything an outside AI connector does not need:
 * `/mcp` (its endpoint, not the page a browser opens there), the OAuth steps
 * `/oauth/register|token|revoke` and the `.well-known` OAuth metadata. The
 * consent page `/oauth/authorize` stays on the tailnet.
 *
 * Tailscale marks a Funnel request with `Tailscale-Funnel-Request: ?1`,
 * overwrites a value the sender wrote and strips imitated identity headers; a
 * tailnet request has no such header.
 *
 * Applied by the custom server (`server.ts`), before Next: unlike the login
 * gate (`proxy.ts`) it sees `/api/`, static files and WebSocket upgrades.
 */
export const FUNNEL_HEADER = 'tailscale-funnel-request';

/**
 * Exact spellings only, case included (Next routes are case-sensitive): a path
 * the allow-list does not name is refused, never normalised into one it does.
 */
const FUNNEL_ALLOWED_PATHS = new RegExp([
  String.raw`^\/mcp\/?$`,
  String.raw`^\/oauth\/(?:register|token|revoke)\/?$`,
  String.raw`^\/\.well-known\/oauth-(?:protected-resource|authorization-server)(?:\/mcp|\/api\/remote-mcp)?\/?$`,
].join('|'));

type Headers = Readonly<Record<string, string | string[] | undefined>>;

/**
 * Whether the request came in through Funnel. Any value counts, `?0` too:
 * Tailscale never writes anything but `?1`, so a header that is there at all
 * is Funnel or someone imitating its absence, and refusing reads both safely.
 */
export function isFunnelRequest(headers: Headers): boolean {
  return Object.keys(headers).some((name) => name.toLowerCase() === FUNNEL_HEADER);
}

/** The path of a raw request URL, without its query string. */
export function pathnameOf(rawUrl: string | undefined): string {
  const url = rawUrl ?? '/';
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

function wantsHtml(headers: Headers): boolean {
  const accept = headers.accept;
  return (Array.isArray(accept) ? accept.join(',') : accept ?? '').includes('text/html');
}

/**
 * Whether a request that came through Funnel may reach this path. `/mcp` is
 * the endpoint for a client and a page for a browser (`mcp-client-paths.ts`):
 * a browser asking for HTML is not a connector.
 */
export function funnelMayReach(method: string | undefined, rawUrl: string | undefined, headers: Headers): boolean {
  const pathname = pathnameOf(rawUrl);
  if (!FUNNEL_ALLOWED_PATHS.test(pathname)) return false;
  if (/^\/mcp\/?$/.test(pathname)) {
    const verb = (method ?? 'GET').toUpperCase();
    if ((verb === 'GET' || verb === 'HEAD') && wantsHtml(headers)) return false;
  }
  return true;
}

/** Whether this request must be refused: it came through Funnel for something a connector does not need. */
export function funnelRefuses(method: string | undefined, rawUrl: string | undefined, headers: Headers): boolean {
  return isFunnelRequest(headers) && !funnelMayReach(method, rawUrl, headers);
}
