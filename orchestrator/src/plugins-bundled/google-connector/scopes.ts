/**
 * Levels → scopes, least privilege (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §1).
 *
 * The person picks a level per service; Timon asks Google for the union of
 * their scopes plus the identity ones. Levels are cumulative
 * (`none` < `read` < `draft` < `organize`); Calendar and Drive have no
 * organize scope of their own, so their `draft` and `organize` ask the same.
 * Only the scopes declared on the consent screen appear here: never Gmail's
 * `mail.google.com/` nor `gmail.settings.basic`, never Drive's `drive`.
 */
import { z } from 'zod';

export const GOOGLE_SERVICES = ['gmail', 'calendar', 'drive'] as const;
export type GoogleService = typeof GOOGLE_SERVICES[number];

export const GOOGLE_LEVELS = ['none', 'read', 'draft', 'organize'] as const;
export type GoogleLevel = typeof GOOGLE_LEVELS[number];

export type GoogleLevels = Record<GoogleService, GoogleLevel>;

const AUTH = 'https://www.googleapis.com/auth/';

/** Who consented: `openid` yields the id_token and its `sub`, `userinfo.email` its email. */
export const IDENTITY_SCOPES: readonly string[] = ['openid', `${AUTH}userinfo.email`];

/** The scopes each level adds to the one below it. */
const LEVEL_STEPS: Record<GoogleService, Record<Exclude<GoogleLevel, 'none'>, readonly string[]>> = {
  gmail: {
    read: [`${AUTH}gmail.readonly`],
    draft: [`${AUTH}gmail.compose`],
    // `modify` alone may prove enough once each tool's check is known; until
    // then the three Google documents for its MCP server are all requested.
    organize: [`${AUTH}gmail.modify`],
  },
  calendar: {
    read: [`${AUTH}calendar.calendarlist.readonly`, `${AUTH}calendar.events.freebusy`, `${AUTH}calendar.events.readonly`],
    draft: [`${AUTH}calendar.events`],
    organize: [],
  },
  drive: {
    read: [`${AUTH}drive.readonly`],
    draft: [`${AUTH}drive.file`],
    organize: [],
  },
};

export const NO_LEVELS: GoogleLevels = { gmail: 'none', calendar: 'none', drive: 'none' };

/**
 * What "Connect an account" asks: every service at its highest level. The
 * person unticks on Google's screen what agents should not have, and the
 * account keeps what was granted (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §1).
 */
export const CONNECT_ALL_LEVELS: GoogleLevels = { gmail: 'organize', calendar: 'draft', drive: 'draft' };

/** Per service, the lower of asked and granted: the levels an account keeps once its consent took what it took. */
export function fitLevels(levels: GoogleLevels, granted: GoogleLevels): GoogleLevels {
  const out: GoogleLevels = { ...NO_LEVELS };
  for (const service of GOOGLE_SERVICES) out[service] = minLevel(levels[service], granted[service]);
  return out;
}

function rank(level: GoogleLevel): number {
  return GOOGLE_LEVELS.indexOf(level);
}

/** Every scope a service needs at `level`, the lower levels' included. */
export function serviceScopes(service: GoogleService, level: GoogleLevel): string[] {
  const out: string[] = [];
  for (const step of GOOGLE_LEVELS) {
    if (step === 'none' || rank(step) > rank(level)) continue;
    out.push(...LEVEL_STEPS[service][step]);
  }
  return out;
}

/** The scopes a consent for these levels asks: the identity first, then each service's. */
export function scopesForLevels(levels: GoogleLevels): string[] {
  const all = [...IDENTITY_SCOPES];
  for (const service of GOOGLE_SERVICES) all.push(...serviceScopes(service, levels[service]));
  return [...new Set(all)];
}

/** Google's short spellings of the identity scopes, as a token response may return them. */
const SCOPE_ALIASES: Readonly<Record<string, string>> = {
  email: `${AUTH}userinfo.email`,
  profile: `${AUTH}userinfo.profile`,
};

/**
 * The scopes a token response's `scope` field grants, normalised and sorted.
 * Google may grant less than asked (the person unticks a box): this field,
 * not the request, is what Timon may use.
 */
export function parseGrantedScopes(scope: string | undefined): string[] {
  const out = new Set<string>();
  for (const raw of (scope ?? '').split(/\s+/)) {
    if (!raw) continue;
    out.add(SCOPE_ALIASES[raw] ?? raw);
  }
  return [...out].sort();
}

/**
 * Per service, the highest level whose scopes are all granted. A partial grant
 * reads as a lower level ("read only, drafting was not granted"), never as an error.
 */
export function grantedLevels(granted: readonly string[]): GoogleLevels {
  const have = new Set(granted);
  const out: GoogleLevels = { ...NO_LEVELS };
  for (const service of GOOGLE_SERVICES) {
    for (const level of GOOGLE_LEVELS) {
      if (level === 'none') continue;
      if (serviceScopes(service, level).every((s) => have.has(s))) out[service] = level;
      else break;
    }
  }
  return out;
}

/** Whether every scope these levels need is already granted: then no consent is needed. */
export function levelsCovered(levels: GoogleLevels, granted: readonly string[]): boolean {
  const have = new Set(granted);
  return scopesForLevels(levels).every((s) => have.has(s));
}

/** The lower of two levels: what the person asked, capped by what Google granted. */
export function minLevel(a: GoogleLevel, b: GoogleLevel): GoogleLevel {
  return rank(a) <= rank(b) ? a : b;
}

/** Whether these levels open at least one service. */
export function anyService(levels: GoogleLevels): boolean {
  return GOOGLE_SERVICES.some((s) => levels[s] !== 'none');
}

/** The levels a request body may carry: a service left out stays at `none`. */
export const levelsSchema = z.object({
  gmail: z.enum(GOOGLE_LEVELS).optional(),
  calendar: z.enum(GOOGLE_LEVELS).optional(),
  drive: z.enum(GOOGLE_LEVELS).optional(),
}).strict();

export function completeLevels(partial: z.infer<typeof levelsSchema>): GoogleLevels {
  return { gmail: partial.gmail ?? 'none', calendar: partial.calendar ?? 'none', drive: partial.drive ?? 'none' };
}
