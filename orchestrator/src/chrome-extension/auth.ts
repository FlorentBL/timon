/**
 * Gate of the routes the Chrome extension calls. The daemon's auth middleware
 * (`plugins-bundled/http/auth.ts`) hands these paths over BEFORE any other
 * credential is read, so they accept an extension token and nothing else:
 *  - not the daemon-token: the extension is a browser add-on, it never holds the
 *    operator's superadmin secret;
 *  - not a session cookie, a device token or a mission token.
 *
 * The same gate answers CORS: the only origin ever admitted is the
 * `chrome-extension://<id>` an extension token was granted to. The one
 * exception is the pairing request itself (`POST /pair`, the one-time code is
 * its credential), which may come from any extension origin so that a code can
 * be redeemed before the first token exists.
 *
 * The routes that mint, list or revoke tokens are NOT here: they are a
 * person's gesture and go through the normal session authentication.
 */
import type { NextFunction, Request, Response } from 'express';
import { apiError } from '../api-error.js';
import { isAppRelayRequest } from '../http-peer.js';
import type { UserRow } from '../db.js';
import { freeAccountAllowed, FREE_ACCOUNT_RESTRICTED_MESSAGE } from '../users/free-access.js';
import { trackLiveConnection } from '../users/live-connections.js';
import { extensionIdOfOrigin, extensionIsPaired, extensionOrigin, isExtensionToken, lookupExtensionToken, type ExtensionTokenRow } from './store.js';

export const CHROME_EXTENSION_PREFIX = '/api/chrome-extension';

/** Express matches routes case-insensitively and ignores a trailing slash: the gate catches every spelling. */
const PAIR_PATH_RE = /^\/api\/chrome-extension\/pair\/?$/i;
/** The automatic pairing, asked by the extension itself: a code, or a secret it holds, is the credential (like `pair`). */
const AUTOPAIR_PATH_RE = /^\/api\/chrome-extension\/autopair(?:\/requests(?:\/[0-9a-f-]{36}\/claim)?)?\/?$/i;
/** The static pages the daemon opens in a profile (`autopair-page.ts`): public, read-only, no credential at all. */
const PAGE_PATH_RE = /^\/api\/chrome-extension\/pages\/(?:autopair|autopair\.js|install)\/?$/i;
/** The pairing page tells the daemon no extension answered: the code is its credential, the daemon's own origin its only caller. */
const ABSENT_PATH_RE = /^\/api\/chrome-extension\/autopair\/absent\/?$/i;
/** The welcome screen's "is Timon here?" probe: public, read-only, nothing but the product's name. */
const HELLO_PATH_RE = /^\/api\/chrome-extension\/hello\/?$/i;
const TOKEN_PATH_RE = /^\/api\/chrome-extension\/(?:me|projects|agents|conversations|history|messages(?:\/group)?|stream|voice|tts|tasks|control|control\/stream|pending|pending\/[^/]+\/answer|clips(?:\/[0-9a-f-]{36})?|tabs\/presence|tabs\/result|autonomous\/(?:stream|presence|result)|agents-settings|skills|watches(?:\/[0-9a-f-]{36}(?:\/(?:check|history|reading|ack))?)?)\/?$/i;

export function isChromeExtensionTokenPath(path: string): boolean {
  return PAIR_PATH_RE.test(path) || AUTOPAIR_PATH_RE.test(path) || PAGE_PATH_RE.test(path) || HELLO_PATH_RE.test(path) || ABSENT_PATH_RE.test(path) || TOKEN_PATH_RE.test(path);
}

export type ExtensionGrant = { token: ExtensionTokenRow; user: UserRow };
const grants = new WeakMap<Request, ExtensionGrant>();

/** The grant the gate attached to this request, if any. */
export function extensionGrant(req: Request): ExtensionGrant | undefined {
  return grants.get(req);
}

function bearerOf(req: Pick<Request, 'headers'>): string | undefined {
  const header = req.headers.authorization;
  return typeof header === 'string' ? /^Bearer\s+(\S+)$/i.exec(header.trim())?.[1] : undefined;
}

/**
 * The extension token that opened `req` still acts for its account: the same
 * token row, live, and an account the licence serves. What an open stream of
 * the extension is re-checked against (`users/live-connections.ts`).
 */
export function extensionStillGranted(req: Pick<Request, 'headers'>, tokenId: string | undefined): ExtensionGrant | null {
  const given = bearerOf(req);
  const found = given && isExtensionToken(given) ? lookupExtensionToken(given) : null;
  if (!found || found.kind !== 'live' || found.row.id !== tokenId || !freeAccountAllowed(found.user.id)) return null;
  return { token: found.row, user: found.user };
}

/**
 * Registers an open stream of the extension: it closes when the token is
 * revoked, the account disabled or no longer served. Returns what forgets it.
 */
export function trackExtensionStream(req: Request, res: Response): () => void {
  const grant = extensionGrant(req);
  if (!grant) return () => {};
  return trackLiveConnection({
    kind: 'extension',
    userId: grant.user.id,
    stillAllowed: () => extensionStillGranted(req, grant.token.id) !== null,
    close: () => { res.destroy(); },
  });
}

function allowOrigin(res: Response, extensionId: string): void {
  res.setHeader('Access-Control-Allow-Origin', extensionOrigin(extensionId));
  res.setHeader('Vary', 'Origin');
}

/**
 * Handles one request on an extension path. `hostOk` says whether the `Host`
 * is one the daemon admits (a page that rebound its own domain onto the
 * loopback must not reach the unauthenticated pairing route).
 */
export function gateChromeExtension(req: Request, res: Response, next: NextFunction, hostOk: boolean): void {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const originId = extensionIdOfOrigin(origin);
  const isPair = PAIR_PATH_RE.test(req.path) || AUTOPAIR_PATH_RE.test(req.path);
  // A request the app's relay forwarded comes from a Chrome on another computer, whatever it declares: the flows that
  // read this machine's browser folders (the automatic pairing and its pages) are not for it, even if a client reached them.
  const relayed = isAppRelayRequest(req);
  if (relayed && (AUTOPAIR_PATH_RE.test(req.path) || PAGE_PATH_RE.test(req.path) || ABSENT_PATH_RE.test(req.path))) {
    res.status(403).json(apiError('local_only_route', 'this route is for the Chrome of this computer'));
    return;
  }

  if (PAGE_PATH_RE.test(req.path)) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.status(405).json(apiError('method_not_allowed', 'method not allowed'));
      return;
    }
    // A page that rebound its own name onto the loopback must not read even these.
    if (!hostOk) {
      res.status(421).json(apiError('misdirected_request', 'misdirected request'));
      return;
    }
    // The script is the page's only code: nothing inline, nothing loaded from elsewhere, no framing, no referrer.
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
    return;
  }

  if (HELLO_PATH_RE.test(req.path)) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.status(405).json(apiError('method_not_allowed', 'method not allowed'));
      return;
    }
    if (!hostOk) {
      res.status(421).json(apiError('misdirected_request', 'misdirected request'));
      return;
    }
    // Readable by an extension (its welcome screen); a web page gets no CORS header and so cannot read the answer.
    if (originId) allowOrigin(res, originId);
    res.setHeader('Cache-Control', 'no-store');
    next();
    return;
  }

  if (ABSENT_PATH_RE.test(req.path)) {
    if (!hostOk) {
      res.status(421).json(apiError('misdirected_request', 'misdirected request'));
      return;
    }
    // Same origin only: the page the daemon served. A browser always names its origin on a POST; another site, or none, is refused.
    if (req.method !== 'POST' || !origin || origin !== `http://${req.headers.host}`) {
      res.status(403).json(apiError('same_origin_required', 'this call comes from the pairing page itself'));
      return;
    }
    next();
    return;
  }

  if (req.method === 'OPTIONS') {
    // A preflight carries no credential: answer only for an origin that could pass the gate.
    if (originId && hostOk && (isPair || extensionIsPaired(originId))) {
      allowOrigin(res, originId);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    res.status(204).end();
    return;
  }

  if (isPair) {
    if (!hostOk) {
      res.status(421).json(apiError('misdirected_request', 'misdirected request'));
      return;
    }
    // Origin is the extension's identity here: a page or a script elsewhere cannot claim it.
    if (!originId) {
      res.status(403).json(apiError('extension_origin_required', 'pairing comes from the extension itself'));
      return;
    }
    allowOrigin(res, originId);
    next();
    return;
  }

  const given = bearerOf(req);
  const found = given && isExtensionToken(given) ? lookupExtensionToken(given) : null;
  if (!found || found.kind !== 'live') {
    res.status(401).json(apiError('extension_token_invalid', 'unauthorized'));
    return;
  }
  // A request through the relay is a remote Chrome: only a token paired as remote may ride it. A token paired on this
  // computer carries no `remote_origin` and would otherwise unlock the features tied to this machine's disk.
  if (relayed && !found.row.remote_origin) {
    res.status(403).json(apiError('relay_requires_remote_pairing', 'this token was paired on this computer: pair again through this address'));
    return;
  }
  // A browser always names its origin: it must be the extension this token was granted to.
  if (origin !== undefined && originId !== found.row.extension_id) {
    res.status(403).json(apiError('extension_origin_mismatch', 'this token belongs to another extension'));
    return;
  }
  // Same rule as a session: an account the licence no longer serves keeps its
  // token and its data, but the extension stops acting for it until it does.
  if (!freeAccountAllowed(found.user.id)) {
    res.status(403).json(apiError('free_account_restricted', FREE_ACCOUNT_RESTRICTED_MESSAGE));
    return;
  }
  if (originId) allowOrigin(res, originId);
  grants.set(req, { token: found.row, user: found.user });
  req.auth = { kind: 'chrome-extension', user: found.user, isSuperadmin: found.user.is_superadmin, extensionTokenId: found.row.id };
  next();
}
