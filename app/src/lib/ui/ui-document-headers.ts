/**
 * Headers the Next proxy relays with a document's HTML (ADR-MCPUI D3, D4).
 *
 * A white list, like `proxyMedia`: nothing the upstream says rides along
 * unless it is named here, `set-cookie` above all.
 *
 * The document's isolation does not depend on what crossed the hop from the
 * daemon. A local HTTP filter (an ad blocker filtering loopback traffic) or a
 * daemon of another version can rewrite or reorder the daemon's CSP; the
 * proxy used to replace any policy that did not literally open with `sandbox`
 * by one with `frame-ancestors 'none'`, which blanked every card
 * (`ERR_BLOCKED_BY_RESPONSE`) without a word. Now a document always carries
 * the proxy's own copy of the daemon's policy (`DOCUMENT_BASE_CSP`), and the
 * upstream one next to it when there is one: every policy of a response is
 * enforced, so the upstream can only tighten the base, never loosen it, and
 * its directive order no longer matters.
 *
 * An error answer (401, 404, 5xx) gets a policy with no script and no
 * subresource, framed by the app's own origin only: the card shows the
 * daemon's error text instead of an empty frame.
 */

const RELAYED = [
  'content-type', 'x-content-type-options', 'referrer-policy',
  'cross-origin-resource-policy', 'permissions-policy',
] as const;

/** The proxy's copy of the daemon's `DOCUMENT_CSP` (`plugins-bundled/ui-documents/model.ts`), kept equal by test. */
export const DOCUMENT_BASE_CSP = [
  'sandbox allow-scripts allow-forms',
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
].join('; ');

/** An error answer: inert text, still readable in the card that asked for it. */
export const ERROR_DOCUMENT_CSP = "sandbox; default-src 'none'; frame-ancestors 'self'";

export function uiDocumentProxyHeaders(upstream: Headers, ok: boolean): Headers {
  const out = new Headers();
  for (const name of RELAYED) {
    const value = upstream.get(name);
    if (value) out.set(name, value);
  }
  if (ok) {
    out.set('content-security-policy', DOCUMENT_BASE_CSP);
    const relayed = upstream.get('content-security-policy')?.trim();
    if (relayed) out.append('content-security-policy', relayed);
  } else {
    out.set('content-security-policy', ERROR_DOCUMENT_CSP);
  }
  out.set('x-content-type-options', 'nosniff');
  out.set('cache-control', 'private, no-store');
  if (!out.has('referrer-policy')) out.set('referrer-policy', 'no-referrer');
  return out;
}
