/**
 * Which Google accounts the person granted to which plugin, and for which
 * scopes (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §7: default none).
 *
 * A grant is written when a consent a plugin opened (`requestScopes`, the
 * `consentUrl` of a `scope_missing` error) comes back: the person agreed, at
 * Google, to exactly those scopes from that plugin's screen. It is withdrawn
 * from the connector's routes, and dropped with the account.
 *
 * One `plugin_kv` row per account and plugin, key `<account id>/<plugin id>`.
 * Not sealed: it holds scope names and an account digest, never a token.
 */
import { z } from 'zod';
import { dbApi } from '../../db.js';

export const GOOGLE_PLUGIN_GRANTS_STORE = '@timon/google-plugin-grants';

const grantSchema = z.object({
  /** Full scope URLs. */
  scopes: z.array(z.string()),
  granted_at: z.number(),
  granted_by: z.string().nullable(),
});

export type GooglePluginGrant = {
  account: string;
  plugin: string;
  scopes: string[];
  granted_at: number;
  granted_by: string | null;
};

function keyOf(account: string, plugin: string): string {
  return `${account}/${plugin}`;
}

function parse(key: string, value: string): GooglePluginGrant | null {
  const slash = key.indexOf('/');
  if (slash <= 0) return null;
  try {
    const parsed = grantSchema.safeParse(JSON.parse(value));
    if (!parsed.success) return null;
    return { account: key.slice(0, slash), plugin: key.slice(slash + 1), ...parsed.data };
  } catch {
    return null;
  }
}

export function getGooglePluginGrant(account: string, plugin: string): GooglePluginGrant | null {
  const key = keyOf(account, plugin);
  const value = dbApi.pluginKvGet(GOOGLE_PLUGIN_GRANTS_STORE, key);
  return value === undefined || value === null ? null : parse(key, value);
}

/** The grants of one account, or of every account. */
export function listGooglePluginGrants(account?: string): GooglePluginGrant[] {
  const out: GooglePluginGrant[] = [];
  for (const row of dbApi.pluginKvList(GOOGLE_PLUGIN_GRANTS_STORE, account ? `${account}/` : '')) {
    const grant = parse(row.key, row.value);
    if (grant) out.push(grant);
  }
  return out.sort((a, b) => a.plugin.localeCompare(b.plugin));
}

/** Adds scopes to a plugin's grant on an account: a new consent never narrows what it was given before. */
export function addGooglePluginGrant(account: string, plugin: string, scopes: readonly string[], grantedBy: string | null): GooglePluginGrant {
  const previous = getGooglePluginGrant(account, plugin);
  const merged = [...new Set([...(previous?.scopes ?? []), ...scopes])].sort();
  const value = { scopes: merged, granted_at: Date.now(), granted_by: grantedBy ?? previous?.granted_by ?? null };
  dbApi.pluginKvSet(GOOGLE_PLUGIN_GRANTS_STORE, keyOf(account, plugin), JSON.stringify(value));
  return { account, plugin, ...value };
}

/** Withdraws a plugin's grant on an account. True when there was one. */
export function revokeGooglePluginGrant(account: string, plugin: string): boolean {
  const key = keyOf(account, plugin);
  if (dbApi.pluginKvGet(GOOGLE_PLUGIN_GRANTS_STORE, key) === undefined) return false;
  dbApi.pluginKvDelete(GOOGLE_PLUGIN_GRANTS_STORE, key);
  return true;
}

/** Withdraws a plugin's grants on every account: it was uninstalled, or another package took its id. */
export function dropGooglePluginGrantsOf(plugin: string): number {
  return listGooglePluginGrants().filter((grant) => grant.plugin === plugin && revokeGooglePluginGrant(grant.account, plugin)).length;
}

/** Drops every grant of an account: it was disconnected. */
export function dropGooglePluginGrants(account: string): void {
  for (const row of dbApi.pluginKvList(GOOGLE_PLUGIN_GRANTS_STORE, `${account}/`)) {
    dbApi.pluginKvDelete(GOOGLE_PLUGIN_GRANTS_STORE, row.key);
  }
}

/**
 * Every scope the plugins granted on an account rely on. A new consent asks
 * for them too: Google replaces the refresh token, and one that dropped a
 * scope would cut another plugin off without anyone asking. Without an
 * account: those of every account, for a consent that does not know yet which
 * account Google will land on.
 */
export function googlePluginScopesInUse(account?: string): string[] {
  return [...new Set(listGooglePluginGrants(account).flatMap((g) => g.scopes))].sort();
}

/** The plugins granted an account, for an event's audience. */
export function googleAccountPlugins(account: string): string[] {
  return listGooglePluginGrants(account).map((g) => g.plugin);
}
