/**
 * The link that confirms a change of sign-in email, and how its page reads it.
 *
 * The token is the whole credential of that link. It travels after `#`
 * (`/confirm-email#token=…`), which a browser never sends to a server, so it
 * stays out of access logs, proxies and the `Referer` of the page's requests.
 * A link made before carries it as a path segment (`/confirm-email/<token>`):
 * the page still reads it, then puts `/confirm-email` back in the address bar.
 */

export const CONFIRM_EMAIL_PAGE = '/confirm-email';

export function confirmEmailLink(origin: string, token: string): string {
  return `${origin}${CONFIRM_EMAIL_PAGE}#token=${encodeURIComponent(token)}`;
}

/** The token an address carries: after `#token=`, else in the path of an older link. */
export function confirmEmailTokenFrom(address: { pathname: string; hash: string }): string {
  const fromHash = new URLSearchParams(address.hash.replace(/^#/, '')).get('token');
  if (fromHash) return fromHash;
  const prefix = `${CONFIRM_EMAIL_PAGE}/`;
  if (!address.pathname.startsWith(prefix)) return '';
  const segment = address.pathname.slice(prefix.length).split('/')[0] ?? '';
  try {
    return decodeURIComponent(segment);
  } catch {
    return '';
  }
}
