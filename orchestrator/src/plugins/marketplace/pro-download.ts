/**
 * Downloading a Pro plugin (`access: "pro"` in the signed index): the licence
 * token travels with the request for its archive, and nowhere else.
 *
 *  - Without paid rights nothing is requested at all.
 *  - The token goes only to the official catalog (`BRAND.catalogUrl`), in
 *    `Authorization`, on the first request: the signed address it redirects to
 *    is followed without it. A catalog set with `TIMON_MARKETPLACE_URL` never
 *    receives it.
 *  - The site tolerates no clock difference and the token is short-lived, so one
 *    about to expire is renewed first by the licence refresh loop; a token the
 *    site refuses is renewed once and presented once more, never in a loop.
 *  - Offline is never read as an invalid licence.
 *
 * No message here quotes the token, an address or a response body.
 */
import { readFileSync } from 'node:fs';
import { BRAND } from '../../brand.js';
import { paidRightsLapse, renewLicenseNow } from '../../license/refresh.js';
import { licenseState } from '../../license/runtime.js';
import { LICENSE_FILE } from '../../paths.js';
import { ArchiveError, fetchCatalogArchive } from './archive.js';
import type { FetchLike } from './client.js';
import type { IndexVersion } from './contract.js';

/** A token with less than this left is renewed before it is presented. */
export const TOKEN_MARGIN_SECONDS = 120;

export const PRO_REFUSAL_CODES = [
  'license_required', 'license_invalid', 'license_inactive', 'not_entitled', 'not_configured', 'license_unreachable',
] as const;
export type ProRefusalCode = (typeof PRO_REFUSAL_CODES)[number];

export const PRICING_URL = `https://${BRAND.domain}/pricing`;

/** What the person or the operator reads, gesture included: the CLI prints it as it is. */
const MESSAGES: Record<ProRefusalCode, string> = {
  license_required: `this plugin is part of Timon Pro and is downloaded with an active licence: activate yours in Settings > License or with \`timon license activate <key>\`; plans at ${PRICING_URL}`,
  license_invalid: 'the plugin catalog did not accept this licence: activate it again with your key, in Settings > License or with `timon license activate <key>`',
  license_inactive: `this licence is no longer active: renew it, then try again; plans at ${PRICING_URL}`,
  not_entitled: `your plan does not include this plugin; see the plans at ${PRICING_URL}`,
  not_configured: 'the plugin catalog cannot deliver Pro plugins at the moment: try again later',
  license_unreachable: 'Timon could not reach the licensing service to refresh your licence: check the connection, then try again',
};

/** The status each refusal of the site comes with; another pairing is not read as that refusal. */
const SITE_REFUSALS: Partial<Record<ProRefusalCode, number>> = {
  license_required: 401,
  license_invalid: 401,
  license_inactive: 403,
  not_entitled: 403,
  not_configured: 503,
};

export class ProDownloadError extends Error {
  constructor(readonly code: ProRefusalCode) {
    super(MESSAGES[code]);
    this.name = 'ProDownloadError';
  }
}

export type ProLicence = {
  read(): {
    /** Paid rights are in force. */
    paid: boolean;
    /** Paid rights were lost: `offline` without an answer, `refused` by the server. */
    lapse: 'offline' | 'refused' | null;
    /** The licensing service has not answered since the token was last renewed. */
    offline: boolean;
  };
  /** The installed token, `null` when there is none. */
  token(): string | null;
  /** One renewal through the licence refresh loop. */
  renew(): Promise<void>;
};

/** The licence of this daemon. */
export function installedLicence(): ProLicence {
  return {
    read() {
      const state = licenseState();
      return {
        paid: state.status === 'valid',
        lapse: paidRightsLapse(state)?.cause ?? null,
        offline: state.offlineSince !== null,
      };
    },
    token() {
      try {
        return readFileSync(LICENSE_FILE, 'utf8').trim() || null;
      } catch {
        return null;
      }
    },
    renew: renewLicenseNow,
  };
}

/** `exp` of a token in Unix seconds, `0` when it cannot be read: such a token is renewed. */
function expiryOf(token: string): number {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: unknown };
    return typeof claims.exp === 'number' ? claims.exp : 0;
  } catch {
    return 0;
  }
}

/**
 * Whether the token may go with a request for `url`: the catalog in use is the
 * official one, and the archive is served by its origin.
 */
export function receivesLicence(catalog: string | null, url: string): boolean {
  if (catalog !== BRAND.catalogUrl) return false;
  try {
    return new URL(url).origin === new URL(BRAND.catalogUrl).origin;
  } catch {
    return false;
  }
}

async function requirePaid(licence: ProLicence): Promise<void> {
  let state = licence.read();
  // An expired paid licence whose key is still here is renewed; Free asks nobody.
  if (!state.paid) {
    await licence.renew();
    state = licence.read();
  }
  if (state.paid) return;
  if (state.lapse === 'offline') throw new ProDownloadError('license_unreachable');
  throw new ProDownloadError(state.lapse === 'refused' ? 'license_inactive' : 'license_required');
}

async function presentableToken(licence: ProLicence, now: () => number): Promise<string> {
  let token = licence.token();
  if (!token) throw new ProDownloadError('license_required');
  if (expiryOf(token) - now() < TOKEN_MARGIN_SECONDS) {
    await licence.renew();
    await requirePaid(licence);
    token = licence.token() ?? token;
    // Still expired: the renewal did not go through, and the site would call it invalid.
    if (expiryOf(token) <= now()) throw new ProDownloadError('license_unreachable');
  }
  return token;
}

/** The site's refusal as this daemon names it; anything else is left as it came. */
function refusalOf(error: unknown): unknown {
  if (!(error instanceof ArchiveError) || !error.refusal) return error;
  const { code, status } = error.refusal;
  const known = PRO_REFUSAL_CODES.find((candidate) => candidate === code && SITE_REFUSALS[candidate] === status);
  return known ? new ProDownloadError(known) : error;
}

export type ProDownloadDeps = {
  /** False: Timon is offline or the catalog module is off. */
  allowed: () => boolean;
  /** The catalog in use (`MarketplaceClient.origin()`). */
  catalog: () => string | null;
  licence: ProLicence;
  fetch?: FetchLike;
  timeoutMs?: number;
  /** Unix seconds. */
  now?: () => number;
};

/** The archive of a Pro version, its size and SHA-256 checked as any other. */
export async function fetchProArchive(entry: Pick<IndexVersion, 'url' | 'size' | 'sha256'>, deps: ProDownloadDeps): Promise<Buffer> {
  if (!deps.allowed()) throw new ArchiveError('offline', 'the plugin catalog is off');
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  await requirePaid(deps.licence);
  const download = async (token: string | null): Promise<Buffer> => {
    try {
      return await fetchCatalogArchive(entry, {
        allowed: deps.allowed,
        fetch: deps.fetch,
        timeoutMs: deps.timeoutMs,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      });
    } catch (error) {
      throw refusalOf(error);
    }
  };
  if (!receivesLicence(deps.catalog(), entry.url)) return download(null);
  try {
    return await download(await presentableToken(deps.licence, now));
  } catch (error) {
    if (!(error instanceof ProDownloadError) || error.code !== 'license_invalid') throw error;
  }
  // One renewal, one more try, then the site's word stands.
  await deps.licence.renew();
  await requirePaid(deps.licence);
  if (deps.licence.read().offline) throw new ProDownloadError('license_unreachable');
  const renewed = deps.licence.token();
  if (!renewed) throw new ProDownloadError('license_required');
  return download(renewed);
}
