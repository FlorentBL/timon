// @ts-check
/**
 * Account usage of the `kimi-code` backend: the plan quotas of the Kimi account `kimi login` signed in
 * to (the rolling 5 hours, the week, the month), as Kimi Code's own `/usage` screen shows them.
 *
 * Read from the Kimi Code 2.10.0 npm package (its `packages/oauth` sources, read without running it):
 *  - the figures come from `GET {base}/usages` with the account's OAuth access token as a bearer. The
 *    base is `https://api.kimi.com/coding/v1`, or `https://api.kimi.ai/coding/v1` for the global region,
 *    or `KIMI_CODE_BASE_URL`. No CLI subcommand and no ACP method returns them: ACP's usage carries the
 *    session's tokens and context window only;
 *  - the answer is `usages.{limit_5h, limit_7d, limit_month_total, limit_month_code}`, each
 *    `{ used_ratio, reset_time }` with a ratio in [0, 1]. `limit_month_code` is the Kimi Code share of
 *    the monthly total, which Kimi draws as a breakdown of the total and not as a quota of its own: it is
 *    left out. `boosterWallet` is a prepaid credit balance with an optional monthly charge cap, which is
 *    not the billed overage against a monthly limit that `AccountUsage.extra` stands for: left out too;
 *  - the token sits in `<home>/credentials/<slot>.json` (`access_token`, `refresh_token`, `expires_at` in
 *    epoch SECONDS), the home being `KIMI_CODE_HOME` or `~/.kimi-code`. The slot is `kimi-code` for the
 *    default region and `kimi-code-env-<16 hex>` for any other pair of sign-in host and API base, the
 *    hex being the start of the SHA-256 of `{"oauthHost":…,"baseUrl":…}`. Which region the account is
 *    in is written in `<home>/region` (`mainland-cn` or `global`). Kimi also lets its `config.toml` pin
 *    a slot; that file is not read here, the two regions' slots are tried instead.
 *
 * The token is read, never refreshed: Kimi owns the refresh, and each one rotates the refresh token, so
 * a refresh made here would sign the CLI out. An expired or revoked token is "not signed in" (Kimi
 * renews it the next time it runs), never a failure. Neither the token nor the raw answer reaches a log
 * or an error: only the kind of failure does.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Kimi Code's two regions (`KIMI_REGION_PROFILES` in its sources). */
export const KIMI_REGIONS = Object.freeze({
  'mainland-cn': Object.freeze({ oauthHost: 'https://auth.kimi.com', baseUrl: 'https://api.kimi.com/coding/v1' }),
  global: Object.freeze({ oauthHost: 'https://auth.kimi.ai', baseUrl: 'https://api.kimi.ai/coding/v1' }),
});
const DEFAULT_REGION = KIMI_REGIONS['mainland-cn'];
/** The chat polls every 30 s; a plan quota moves turn by turn. */
const CACHE_TTL_MS = 60_000;
/** A failed reading is retried sooner than a good one is refreshed, but not at the polling rate. */
const ERROR_TTL_MS = 30_000;
const REQUEST_TIMEOUT_MS = 8_000;
/** Kimi's window → Timon's window key, the words the gauges already label. */
const WINDOWS = Object.freeze([
  ['limit_5h', 'five_hour'],
  ['limit_7d', 'seven_day'],
  ['limit_month_total', 'monthly'],
]);

/**
 * @typedef {{ oauthHost: string; baseUrl: string }} KimiEndpoint
 * @typedef {import('@timon-ai/sdk/provider').AccountUsage} AccountUsage
 * @typedef {import('@timon-ai/sdk/provider').UsageWindow} UsageWindow
 */

/** @param {unknown} v @returns {Record<string, unknown> | null} */
function asRecord(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? /** @type {Record<string, unknown>} */ (v) : null;
}

/** @param {string} url */
function trimUrl(url) {
  return url.trim().replace(/\/+$/, '');
}

/** @param {string | undefined} value */
function present(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/**
 * The name of the credentials file Kimi Code keeps the token of `endpoint` in (`resolveKimiCodeOAuthKey`,
 * then `resolveKimiTokenStorageName`, in its sources).
 *
 * @param {KimiEndpoint} endpoint
 */
export function kimiTokenSlot(endpoint) {
  const oauthHost = trimUrl(endpoint.oauthHost);
  const baseUrl = trimUrl(endpoint.baseUrl);
  if (oauthHost === DEFAULT_REGION.oauthHost && baseUrl === DEFAULT_REGION.baseUrl) return 'kimi-code';
  const digest = createHash('sha256').update(JSON.stringify({ oauthHost, baseUrl })).digest('hex').slice(0, 16);
  return `kimi-code-env-${digest}`;
}

/**
 * Kimi Code's data folder for this environment: `KIMI_CODE_HOME`, else `~/.kimi-code`.
 *
 * @param {Readonly<Record<string, string | undefined>>} env
 */
export function kimiCodeHome(env) {
  return present(env.KIMI_CODE_HOME) ?? join(homedir(), '.kimi-code');
}

/**
 * The endpoints whose sign-in may hold the account, in the order Kimi Code itself would pick them. The
 * environment overrides win alone, as they do in Kimi; otherwise the region the home's `region` file
 * names comes first, then the other one.
 *
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {string} home
 * @returns {KimiEndpoint[]}
 */
export function kimiEndpoints(env, home) {
  const envBase = present(env.KIMI_CODE_BASE_URL);
  const envHost = present(env.KIMI_CODE_OAUTH_HOST) ?? present(env.KIMI_OAUTH_HOST);
  if (envBase || envHost) {
    const region = Object.values(KIMI_REGIONS).find((r) => envHost && trimUrl(envHost) === r.oauthHost) ?? DEFAULT_REGION;
    return [{ oauthHost: trimUrl(envHost ?? region.oauthHost), baseUrl: trimUrl(envBase ?? region.baseUrl) }];
  }
  let marker = '';
  try {
    marker = readFileSync(join(home, 'region'), 'utf8').trim();
  } catch {
    marker = '';
  }
  return marker === 'global'
    ? [KIMI_REGIONS.global, KIMI_REGIONS['mainland-cn']]
    : [KIMI_REGIONS['mainland-cn'], KIMI_REGIONS.global];
}

/**
 * The stored sign-in of the first endpoint that has one: its access token and the base to ask, or why
 * there is none. Only the access token and its expiry are read.
 *
 * @param {Readonly<Record<string, string | undefined>>} env
 * @param {number} now epoch milliseconds
 * @returns {{ state: 'ok'; token: string; baseUrl: string } | { state: 'missing' | 'revoked' | 'expired' }}
 */
export function readKimiSignIn(env, now) {
  const home = kimiCodeHome(env);
  for (const endpoint of kimiEndpoints(env, home)) {
    let raw;
    try {
      raw = readFileSync(join(home, 'credentials', `${kimiTokenSlot(endpoint)}.json`), 'utf8');
    } catch {
      continue;
    }
    let stored;
    try {
      stored = asRecord(JSON.parse(raw));
    } catch {
      stored = null;
    }
    if (!stored) continue;
    const token = typeof stored.access_token === 'string' ? stored.access_token : '';
    // Kimi leaves a tombstone with an empty token when the sign-in was revoked.
    if (!token) return { state: 'revoked' };
    const expiresAt = typeof stored.expires_at === 'number' && Number.isFinite(stored.expires_at) ? stored.expires_at : 0;
    if (expiresAt > 0 && expiresAt * 1000 <= now) return { state: 'expired' };
    return { state: 'ok', token, baseUrl: endpoint.baseUrl };
  }
  return { state: 'missing' };
}

/** @param {unknown} value */
function ratio(value) {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * The `/usages` answer as Timon's gauge, or `null` when it holds no window at all. A window Kimi lists
 * but whose figures cannot be read is `null` (shown as unavailable), never a zero; one it does not list
 * is left out.
 *
 * @param {unknown} payload
 * @param {Pick<import('@timon-ai/sdk/provider').ProviderRuntime['usage'], 'usageWindow' | 'accountUsage'>} helpers
 * @returns {AccountUsage | null}
 */
export function parseKimiCodeUsage(payload, helpers) {
  const usages = asRecord(asRecord(payload)?.usages);
  if (!usages) return null;
  /** @type {Record<string, UsageWindow | null>} */
  const windows = {};
  for (const [source, key] of WINDOWS) {
    if (!Object.hasOwn(usages, source)) continue;
    const entry = asRecord(usages[source]);
    const used = ratio(entry?.used_ratio);
    const reset = typeof entry?.reset_time === 'string' ? entry.reset_time : '';
    windows[key] = used === null || !reset ? null : helpers.usageWindow(Math.max(0, Math.min(100, used * 100)), reset);
  }
  return Object.keys(windows).length > 0 ? helpers.accountUsage(windows, null) : null;
}

/**
 * The probe, with its cache and its in-flight requests, built from `ctx.provider`: the "not signed in"
 * error and the gauge helpers are the daemon's.
 *
 * @param {Pick<import('@timon-ai/sdk/provider').ProviderServices, 'runtime'>} services
 * @param {{ fetchImpl?: typeof fetch; now?: () => number }} [deps]
 */
export function createKimiCodeUsage(services, deps = {}) {
  const { UsageNotSignedInError, isUsageNotSignedInError, usageWindow, accountUsage } = services.runtime.usage;
  const now = deps.now ?? Date.now;
  /** @type {Map<string, { at: number; usage: AccountUsage | null } | { at: number; error: Error }>} */
  const cache = new Map();
  /** @type {Map<string, Promise<AccountUsage | null>>} */
  const inFlight = new Map();

  /**
   * @param {string} token
   * @param {string} baseUrl
   * @returns {Promise<AccountUsage | null>}
   */
  async function request(token, baseUrl) {
    const fetchImpl = deps.fetchImpl ?? fetch;
    let response;
    try {
      response = await fetchImpl(`${baseUrl}/usages`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      // The cause may name the host's address: only the kind of failure is kept.
      throw new Error('Kimi Code usage unreachable; retry shortly');
    }
    if (response.status === 401 || response.status === 403) {
      await response.text().catch(() => '');
      throw new UsageNotSignedInError('Kimi Code refused its stored sign-in; run `kimi login` and retry');
    }
    // Kimi's own words: "Usage endpoint not available". The account or the endpoint has no plan quota to
    // show, which is "no gauge here", not an outage.
    if (response.status === 404) {
      await response.text().catch(() => '');
      return null;
    }
    if (!response.ok) {
      await response.text().catch(() => '');
      throw new Error(`Kimi Code usage unavailable (HTTP ${response.status}); retry shortly`);
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new Error('Kimi Code usage answer unreadable; retry shortly');
    }
    const usage = parseKimiCodeUsage(payload, { usageWindow, accountUsage });
    if (!usage) throw new Error('Kimi Code reported no plan quota');
    return usage;
  }

  /**
   * The account's plan usage. Throws `UsageNotSignedInError` when no usable sign-in is stored (checked
   * at every call: it is a file read, and a renewed token shows at once), a plain error when the endpoint
   * cannot answer; resolves `null` when the endpoint has no plan quota for this account.
   *
   * @param {Readonly<Record<string, string | undefined>>} [env] the profile's environment over the daemon's
   * @param {{ force?: boolean }} [options]
   * @returns {Promise<AccountUsage | null>}
   */
  async function getKimiCodeUsage(env = process.env, options = {}) {
    const at = now();
    const signIn = readKimiSignIn(env, at);
    if (signIn.state === 'missing') throw new UsageNotSignedInError('No Kimi Code sign-in; run `kimi login` and retry');
    if (signIn.state === 'revoked') throw new UsageNotSignedInError('The Kimi Code sign-in was revoked; run `kimi login` and retry');
    if (signIn.state === 'expired') {
      throw new UsageNotSignedInError('The Kimi Code sign-in has expired; it renews the next time Kimi Code runs, or run `kimi login`');
    }
    // One reading per home and endpoint: the token itself never becomes a key.
    const key = `${kimiCodeHome(env)}\0${signIn.baseUrl}`;
    const cached = cache.get(key);
    if (!options.force && cached) {
      if ('error' in cached) {
        if (at - cached.at < ERROR_TTL_MS) throw cached.error;
      } else if (at - cached.at < CACHE_TTL_MS) {
        return cached.usage;
      }
    }
    const pending = inFlight.get(key);
    if (pending) return pending;
    const reading = (async () => {
      try {
        const usage = await request(signIn.token, signIn.baseUrl);
        cache.set(key, { at: now(), usage });
        return usage;
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        // A refused sign-in is never cached: the next token Kimi writes must show at once.
        if (isUsageNotSignedInError(err)) cache.delete(key);
        else cache.set(key, { at: now(), error: err });
        throw err;
      } finally {
        inFlight.delete(key);
      }
    })();
    inFlight.set(key, reading);
    return reading;
  }

  /** @type {import('@timon-ai/sdk/provider').UsageStrategy} */
  const usage = {
    // `options.force`: a person's ↻, already spaced by the daemon's floor.
    probe: (profile, options) => getKimiCodeUsage({ ...process.env, ...(profile?.env ?? {}) }, { force: options?.force === true }),
  };
  return { getKimiCodeUsage, usage };
}
