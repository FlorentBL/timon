/**
 * Where the invitation page sends its two calls, and how it reads the token.
 *
 * Invitations belong to the plugin that serves the accounts (the multi-user
 * plugin), which answers on public routes of its own:
 *   POST `invite/lookup` with `{ token }` → `{ email, name }`, 404 when the invitation is unknown or spent;
 *   GET  `invite/<token>`, the same answer, for a provider that has no `invite/lookup`;
 *   POST `invite/accept` with `{ token, name, password }` → opens the session.
 * The daemon names that plugin and the lookup it declared (`GET /api/auth/account-provider`);
 * the page never reads a plugin id from the link, so a crafted link cannot send
 * a password to another installed plugin. The core has no invitation of its
 * own: with no provider there is nothing to call, and the page reads it as an
 * unknown link.
 *
 * The token is a credential. The link carries it after `#` (`/invite#token=…`),
 * which the browser never sends to a server; a link sent before carries it in
 * `?token=`. Either way the page takes it out of the address bar as soon as it
 * has read it, and sends it only in a request body when the provider allows.
 */

export type InviteLookup = 'body' | 'path';

export type InviteEndpoints = {
  /** `body`: POST the token; `path`: a provider that only knows `GET invite/<token>`. */
  lookupMode: InviteLookup;
  lookup(token: string): { url: string; init: RequestInit };
  accept: string;
};

export function inviteEndpoints(provider: string, lookupMode: InviteLookup = 'path'): InviteEndpoints {
  const base = `/api/ui/plugins/${encodeURIComponent(provider)}`;
  return {
    lookupMode,
    lookup: (token) => (lookupMode === 'body'
      ? {
        url: `${base}/invite/lookup`,
        init: {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ token }),
          cache: 'no-store',
        },
      }
      : { url: `${base}/invite/${encodeURIComponent(token)}`, init: { cache: 'no-store' } }),
    accept: `${base}/invite/accept`,
  };
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** `null` when no plugin serves the accounts, or when the daemon cannot say. */
export async function resolveInviteEndpoints(fetcher: Fetch = fetch): Promise<InviteEndpoints | null> {
  try {
    const response = await fetcher('/api/ui/auth/account-provider', { cache: 'no-store' });
    if (!response.ok) return null;
    const payload = await response.json() as { provider?: unknown; inviteLookup?: unknown };
    if (typeof payload.provider !== 'string' || !payload.provider) return null;
    // A daemon older than the field says nothing: its providers only know the path.
    return inviteEndpoints(payload.provider, payload.inviteLookup === 'body' ? 'body' : 'path');
  } catch {
    return null;
  }
}

export type InvitationSummary = { email: string; name: string | null };

/** The invitation the token opens, `null` when it is unknown, spent, or the call failed. */
export async function lookupInvitation(
  endpoints: InviteEndpoints, token: string, fetcher: Fetch = fetch,
): Promise<InvitationSummary | null> {
  try {
    const { url, init } = endpoints.lookup(token);
    const response = await fetcher(url, init);
    if (!response.ok) return null;
    const payload = await response.json() as { email?: unknown; name?: unknown };
    if (typeof payload.email !== 'string' || !payload.email) return null;
    return { email: payload.email, name: typeof payload.name === 'string' ? payload.name : null };
  } catch {
    return null;
  }
}

type Address = { pathname: string; search: string; hash: string };

/** The token a link carries: after `#token=` (current links), else in `?token=` (links sent before). */
export function inviteTokenFrom(address: Pick<Address, 'search' | 'hash'>): string {
  const fromHash = new URLSearchParams(address.hash.replace(/^#/, '')).get('token');
  if (fromHash) return fromHash;
  return new URLSearchParams(address.search).get('token') ?? '';
}

/**
 * The address with the token taken out, every other parameter kept: what the
 * page puts back in the bar, so the secret leaves the history entry, a copied
 * address and the `Referer` of the page's next requests.
 */
export function addressWithoutInviteToken(address: Address): string {
  // A part that holds no token is kept as written (`#section` stays `#section`).
  const strip = (raw: string): string => {
    const params = new URLSearchParams(raw);
    if (!params.has('token')) return raw;
    params.delete('token');
    return params.toString();
  };
  const query = strip(address.search.replace(/^\?/, ''));
  const fragment = strip(address.hash.replace(/^#/, ''));
  return `${address.pathname}${query ? `?${query}` : ''}${fragment ? `#${fragment}` : ''}`;
}
