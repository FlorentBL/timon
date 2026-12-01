// Pure helpers for pairing: no chrome.* here, so node --test can run them.

export const DEFAULT_BASE_URL = 'http://127.0.0.1:3000';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);

/** Normalises a user-typed daemon address to an origin, or null if it is not a loopback http origin. */
export function normalizeBaseUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname)) return null;
  return url.origin;
}

/**
 * The address of a Timon on ANOTHER computer, as the person typed it. Accepted: an HTTPS origin (a Tailscale name, a domain).
 * Never plain http (the token and the pages Timon reads would cross the network in the clear), never a loopback name (that is
 * "this computer"), never an address carrying a login. A scheme-less entry is taken as https; a path is dropped.
 * Returns { baseUrl } or { error: 'insecure' | 'invalid' }.
 */
export function checkRemoteUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return { error: 'invalid' };
  if (/^http:\/\//i.test(raw)) {
    // `http://localhost…` is the other mode's business; any other http address is the thing this mode refuses.
    return { error: 'insecure' };
  }
  let url;
  try {
    url = new URL(/^https:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return { error: 'invalid' };
  }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname || LOOPBACK_HOSTS.has(url.hostname) || url.hostname === '[::1]') return { error: 'invalid' };
  // A name needs a dot or a colon-free IP form: `https://server` alone is not an address a Chrome elsewhere could reach.
  if (!url.hostname.includes('.') && !url.hostname.startsWith('[')) return { error: 'invalid' };
  return { baseUrl: url.origin };
}

/** The address Timon is paired at: this computer's loopback (http) or another computer's HTTPS origin. */
export function normalizeServerUrl(input) {
  return normalizeBaseUrl(input) ?? checkRemoteUrl(input).baseUrl ?? null;
}

/** Whether a stored daemon address is a Timon on another computer (anything but the loopback http one). */
export function isRemoteBase(baseUrl) {
  return normalizeBaseUrl(baseUrl) === null && checkRemoteUrl(baseUrl).baseUrl !== undefined;
}

/**
 * The locale key of the message for a failed pairing, so that the person is told what to do and not just "failed".
 * `err` is what api.pair threw (an ApiError: kind, status, code). Pure, so node --test can run it.
 *  - unreachable: nothing answered at that address (the daemon is stopped, the port is wrong, or the browser blocks local access);
 *  - 401 / invalid_code: the code is wrong, expired or already used;
 *  - 429: too many attempts;
 *  - 403 / 421: the daemon answered but refused this caller (the address is not one it serves, or it did not see an extension).
 */
export function pairFailureKey(err) {
  if (err?.kind === 'unreachable') return 'pairUnreachable';
  if (err?.status === 401 || err?.code === 'invalid_code') return 'pairCodeRefused';
  if (err?.status === 429) return 'pairTooMany';
  if (err?.status === 403 || err?.status === 421) return 'pairRefused';
  return 'pairingFailed';
}

/** The optional host permission to ask for one remote Timon: that origin and nothing else. */
export const originPermission = (baseUrl) => ({ origins: [`${baseUrl}/*`] });

/**
 * Validates a pairing message from the Timon web app (runtime.onMessageExternal).
 * The sender must be a loopback page. Its `base_url` is the DAEMON's address, which in a normal install is another
 * port than the page's (app 3100, daemon 3000), so the two origins may differ; both must be loopback. A page can
 * claim any loopback address, so the caller then checks the token against that daemon (GET /me, `verifyPairing`)
 * before storing anything: only a daemon that vouches for the token for this extension is ever paired.
 * Returns { token, baseUrl } or { reason: 'origin' | 'token' | 'base_url' }, or null for a message that is not ours.
 */
export function checkExternalPairing(message, sender) {
  if (!message || message.type !== 'timon-pair') return null;
  if (typeof message.token !== 'string' || message.token.length < 16) return { reason: 'token' };
  const origin = normalizeBaseUrl(sender?.origin ?? sender?.url);
  if (!origin) return { reason: 'origin' };
  // The app's message says `base_url` (API.md); `baseUrl` is tolerated.
  const claimed = message.base_url ?? message.baseUrl;
  const baseUrl = claimed === undefined ? origin : normalizeBaseUrl(claimed);
  if (!baseUrl) return { reason: 'base_url' };
  return { token: message.token, baseUrl };
}

/** Same as checkExternalPairing, but null for anything refused. */
export function parseExternalPairing(message, sender) {
  const out = checkExternalPairing(message, sender);
  return out && out.token ? out : null;
}

/** An existing pairing is only replaced by one for the same daemon origin (token refresh). */
export function canReplaceConnection(existing, pairing) {
  return !existing || existing.baseUrl === pairing.baseUrl;
}

/**
 * Decides whether a checked pairing may be stored: not over a pairing to another daemon, and only when the daemon at the
 * claimed address vouches for the token (`verify` rejects otherwise). Resolves to { ok: true } or { ok: false, reason }.
 */
export async function acceptExternalPairing(pairing, { existing, verify }) {
  if (!canReplaceConnection(existing, pairing)) return { ok: false, reason: 'existing' };
  try {
    await verify(pairing.baseUrl, pairing.token);
  } catch (err) {
    return { ok: false, reason: err?.kind === 'unreachable' ? 'unreachable' : 'verify' };
  }
  return { ok: true };
}

const AUTOPAIR_CODE = /^[0-9A-Za-z]{5}-?[0-9A-Za-z]{5}$/;

/**
 * Validates the automatic-pairing message of the daemon's own page (runtime.onMessageExternal). The page is served by the
 * daemon at a loopback origin, which is the only place this is accepted from; the code is then redeemed AT THAT ORIGIN,
 * so a page cannot make the extension talk to a daemon other than the one that served it.
 * Returns { code, baseUrl } or null.
 */
export function parseExternalAutopair(message, sender) {
  if (!message || message.type !== 'timon-autopair' || typeof message.code !== 'string' || !AUTOPAIR_CODE.test(message.code)) return null;
  const origin = normalizeBaseUrl(sender?.origin ?? sender?.url);
  if (!origin) return null;
  const claimed = message.base_url ?? message.baseUrl;
  if (claimed !== undefined && normalizeBaseUrl(claimed) !== origin) return null;
  return { code: message.code, baseUrl: origin };
}
