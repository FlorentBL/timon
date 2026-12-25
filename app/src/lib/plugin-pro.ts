/**
 * Timon Pro as the screens see it: which plugin is Pro, and what this reader
 * may do about it. The daemon alone decides what is downloaded; this words it.
 */
import { BRAND } from './brand';
import { t } from './i18n';
import type { PublicLicense } from './license';
import type { CatalogEntry } from './marketplace';

/** The offers of the site, opened in the browser. */
export const PRICING_URL = `https://${BRAND.domain}/pricing`;
/** Where a key is entered: the one activation screen of the app. */
export const LICENCE_HREF = '/license';

/**
 * The Pro plugins Timon ships a presentation of: shown with no catalog at all.
 * Their words are `pluginsPro.plugins.<id>`; the permissions are the ones the
 * plugin's own consent sheet asks.
 */
export const SHIPPED_PRO: Readonly<Record<string, { permissions: readonly string[]; sensitive: readonly string[]; benefits: readonly string[] }>> = {
  'multi-user': {
    permissions: ['storage:sql', 'accounts:provision', 'accounts:permissions-source', 'projects:membership-source', 'projects:read', 'http:public'],
    sensitive: ['accounts:provision', 'accounts:permissions-source', 'projects:membership-source', 'http:public'],
    benefits: ['invitations', 'groups', 'projects', 'log'],
  },
};
export const SHIPPED_PRO_PLUGINS: readonly string[] = Object.keys(SHIPPED_PRO);

/**
 * Timon's own name and sentence for a plugin it presents, in the reader's
 * language: they stand everywhere in place of the catalog's, which are English.
 */
export function shippedWords(id: string): { name: string; description: string } | null {
  // A catalog id may be any word, `constructor` included.
  if (!Object.hasOwn(SHIPPED_PRO, id)) return null;
  return { name: t(`pluginsPro.plugins.${id}.name`), description: t(`pluginsPro.plugins.${id}.description`) };
}

/** The catalog's word when it lists the plugin, else what Timon ships with. */
export function isProPlugin(id: string, entry: Pick<CatalogEntry, 'access'> | null): boolean {
  return entry ? entry.access === 'pro' : SHIPPED_PRO_PLUGINS.includes(id);
}

export type ProStanding = {
  /** A licence is in force, whatever its plan is named; `null` while it is read. */
  licensed: boolean | null;
  /** May enter a key: a superadmin of this install. */
  canActivate: boolean;
  /** Paid rights were lost, or accounts are suspended for lack of them. */
  ended: boolean;
};

/** Why the daemon did not download a Pro plugin; the update route names them `update_<code>`. */
export const PRO_REFUSALS = [
  'license_required', 'license_invalid', 'license_inactive', 'not_entitled', 'not_configured', 'license_unreachable',
] as const;
export type ProRefusal = (typeof PRO_REFUSALS)[number];

export function proRefusal(code: string | null): ProRefusal | null {
  const bare = code?.replace(/^update_/, '');
  return PRO_REFUSALS.find((refusal) => refusal === bare) ?? null;
}

export type ProGesture = { kind: 'activate' | 'renew' | 'plans'; href: string; external: boolean };

/** What the reader can do about a refusal; `null` when only waiting helps. */
export function proGesture(code: string | null): ProGesture | null {
  switch (proRefusal(code)) {
    case 'license_required':
    case 'license_invalid':
      return { kind: 'activate', href: LICENCE_HREF, external: false };
    case 'license_inactive':
      return { kind: 'renew', href: PRICING_URL, external: true };
    case 'not_entitled':
      return { kind: 'plans', href: PRICING_URL, external: true };
    default:
      return null;
  }
}

export function proStanding(license: PublicLicense | null, superadmin: boolean): ProStanding {
  const licensed = license === null ? null : license.status === 'valid';
  return {
    licensed,
    canActivate: superadmin,
    ended: licensed === false && (Boolean(license?.lapse) || (license?.restrictedAccounts ?? 0) > 0),
  };
}
