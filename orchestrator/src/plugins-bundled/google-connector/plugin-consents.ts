/**
 * A plugin's request for a Google account, waiting for the person's click
 * (decision of 04/12/2026, docs/GOOGLE-CONNECTOR.md).
 *
 * Google's consent screen names "Timon", never the plugin: sending a person
 * there straight from a plugin would let a third-party plugin collect a grant
 * the person never knew was for it. So `requestScopes` (and the `consentUrl`
 * of `scope_missing`) hand out the address of a Timon page instead. The page
 * names the plugin, the account and the scopes; only its "Allow" click, made
 * by a signed-in person, opens Google's consent (or grants at once when
 * Google already granted every scope). Without that click no grant exists.
 *
 * One `plugin_kv` row per request, single use, kept a day. Not sealed: a
 * plugin id, an address, scope names.
 */
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { dbApi } from '../../db.js';

export const GOOGLE_PLUGIN_CONSENTS_STORE = '@timon/google-plugin-consents';

/** Long enough for a link shown in a notification, short enough not to pile up. */
export const PLUGIN_CONSENT_TTL_MS = 24 * 60 * 60_000;

/** The app page that shows a request; the id travels in the query. */
export const PLUGIN_CONSENT_PAGE = '/connectors/google';

const MAX_PER_PLUGIN = 20;

export const PLUGIN_CONSENT_ID = /^[A-Za-z0-9_-]{22}$/;

const requestSchema = z.object({
  plugin: z.string(),
  plugin_label: z.string(),
  email: z.string().nullable(),
  /** Full scope URLs. */
  scopes: z.array(z.string()).min(1),
  /** The account the plugin acted for; null when the plugin acted alone (a job). */
  owner_user_id: z.string().nullable(),
  /**
   * Google refused a scope Timon believed granted: the "Allow" click goes to
   * Google even when the stored grant covers the scopes, so a fresh token
   * replaces the stale one.
   */
  reconsent: z.boolean().optional(),
  created_at: z.number(),
});

export type GooglePluginConsentRequest = z.infer<typeof requestSchema> & { id: string; expires_at: number };

function sweep(now: number): void {
  for (const row of dbApi.pluginKvList(GOOGLE_PLUGIN_CONSENTS_STORE)) {
    const parsed = parse(row.key, row.value);
    if (!parsed || parsed.expires_at <= now) dbApi.pluginKvDelete(GOOGLE_PLUGIN_CONSENTS_STORE, row.key);
  }
}

function parse(id: string, value: string): GooglePluginConsentRequest | null {
  try {
    const parsed = requestSchema.safeParse(JSON.parse(value));
    return parsed.success ? { id, ...parsed.data, expires_at: parsed.data.created_at + PLUGIN_CONSENT_TTL_MS } : null;
  } catch {
    return null;
  }
}

/** Records a request and returns it; its page is `consentPagePath(id)`. */
export function createGooglePluginConsent(input: {
  plugin: string; pluginLabel: string; email: string | null; scopes: readonly string[]; ownerUserId: string | null;
  reconsent?: boolean;
}): GooglePluginConsentRequest {
  const now = Date.now();
  sweep(now);
  const scopes = [...new Set(input.scopes)].sort();
  // A plugin that hits `scope_missing` on every call gets the same request
  // back, not one more row per call.
  const ofPlugin: GooglePluginConsentRequest[] = [];
  for (const row of dbApi.pluginKvList(GOOGLE_PLUGIN_CONSENTS_STORE)) {
    const same = parse(row.key, row.value);
    if (!same || same.plugin !== input.plugin) continue;
    if (same.email === input.email && same.owner_user_id === input.ownerUserId && same.scopes.join(' ') === scopes.join(' ')
      && (same.reconsent ?? false) === (input.reconsent ?? false)) return same;
    ofPlugin.push(same);
  }
  // A plugin keeps at most this many requests waiting: the oldest goes first.
  ofPlugin.sort((a, b) => a.created_at - b.created_at);
  while (ofPlugin.length >= MAX_PER_PLUGIN) {
    const oldest = ofPlugin.shift();
    if (oldest) dbApi.pluginKvDelete(GOOGLE_PLUGIN_CONSENTS_STORE, oldest.id);
  }
  const id = randomBytes(16).toString('base64url');
  const value = {
    plugin: input.plugin, plugin_label: input.pluginLabel, email: input.email, scopes,
    owner_user_id: input.ownerUserId, ...(input.reconsent ? { reconsent: true } : {}), created_at: now,
  };
  dbApi.pluginKvSet(GOOGLE_PLUGIN_CONSENTS_STORE, id, JSON.stringify(value));
  return { id, ...value, expires_at: now + PLUGIN_CONSENT_TTL_MS };
}

export function consentPagePath(id: string): string {
  return `${PLUGIN_CONSENT_PAGE}?consent=${encodeURIComponent(id)}`;
}

/** A live request, or null (unknown, expired, already answered). */
export function getGooglePluginConsent(id: string): GooglePluginConsentRequest | null {
  if (!PLUGIN_CONSENT_ID.test(id)) return null;
  const value = dbApi.pluginKvGet(GOOGLE_PLUGIN_CONSENTS_STORE, id);
  if (value === undefined) return null;
  const parsed = parse(id, value);
  if (!parsed || parsed.expires_at <= Date.now()) {
    dbApi.pluginKvDelete(GOOGLE_PLUGIN_CONSENTS_STORE, id);
    return null;
  }
  return parsed;
}

/** Drops a plugin's waiting requests: an "Allow" click would grant whatever holds its id next. */
export function dropGooglePluginConsentsOf(plugin: string): void {
  for (const row of dbApi.pluginKvList(GOOGLE_PLUGIN_CONSENTS_STORE)) {
    if (parse(row.key, row.value)?.plugin === plugin) dbApi.pluginKvDelete(GOOGLE_PLUGIN_CONSENTS_STORE, row.key);
  }
}

/** Answers a request: it is used once, whatever the answer. */
export function closeGooglePluginConsent(id: string): void {
  if (PLUGIN_CONSENT_ID.test(id)) dbApi.pluginKvDelete(GOOGLE_PLUGIN_CONSENTS_STORE, id);
}
