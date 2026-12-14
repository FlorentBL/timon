/**
 * The countries a form offers: every ISO 3166-1 alpha-2 code, named in the
 * interface language by `Intl` (no table of names to ship or translate), and
 * the one to preselect when the language says it.
 */
import { compareText, regionDisplayName, regionalTag } from './intl';
import type { Locale } from './i18n';

export const COUNTRY_CODES: readonly string[] = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ '
  + 'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET '
  + 'FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU '
  + 'ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY '
  + 'MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM '
  + 'PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ '
  + 'TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');

const KNOWN = new Set(COUNTRY_CODES);

export function isCountryCode(value: string): boolean {
  return KNOWN.has(value);
}

export type CountryOption = { code: string; name: string };

/** Every country, by name in the language's own order. */
export function countryOptions(locale?: Locale): CountryOption[] {
  return COUNTRY_CODES
    .map((code) => ({ code, name: regionDisplayName(code, locale) ?? code }))
    .sort((a, b) => compareText(a.name, b.name, locale));
}

const TAG = /^([a-z]{2,3})[-_]([a-z]{2})$/i;

function regionOf(tag: string): string | null {
  const region = TAG.exec(tag)?.[2]?.toUpperCase();
  return region && isCountryCode(region) ? region : null;
}

/**
 * The country the language points to, or `null`. A region the person's
 * browser names for that same language comes first (`fr-BE` for French); else
 * the region of the interface tag (`pt-BR`), else the language's likely one
 * (`ja` → `JP`). English names no country: spoken in too many to guess one.
 */
export function guessCountry(locale: Locale, browserLanguages: readonly string[] = []): string | null {
  const language = locale.split('-')[0]!.toLowerCase();
  for (const tag of browserLanguages) {
    if (TAG.exec(tag)?.[1]?.toLowerCase() !== language) continue;
    const region = regionOf(tag);
    if (region) return region;
  }
  if (TAG.test(locale)) return regionOf(locale);
  if (language === 'en') return null;
  return regionOf(regionalTag(locale));
}
