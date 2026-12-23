/**
 * The registry of secret holders: every place where Timon keeps a value that
 * is sealed (or otherwise protected), declared once.
 *
 * Two readers share this list, so a storage can no longer be rotated without
 * being shown, or shown without being rotated:
 *  - the key rotation (`store.ts`: `rekeyVault`, `findSealedWitness`) takes
 *    the `plugin_kv` prefixes and the sealed columns from here;
 *  - the inventory (`GET /api/secrets/holders`) takes the labels, the owners,
 *    the counters and the screen that manages each one.
 *
 * A holder is declared statically, not registered by its owning module at
 * import time: a module that is switched off today (the Machines plugin)
 * still owns rows sealed while it was on, and they must rotate with the rest.
 *
 * This file is a leaf: it must not import `store.ts`, which imports it.
 */
import { db, dbApi } from '../db.js';
import { ENVELOPE_PREFIX, type SecretIdentity } from './box.js';

/** Prefix of `plugin_kv` keys that hold manifest settings. Same marker as
 *  `SETTINGS_PREFIX` in `plugins/context.ts` — sealed envelopes live only
 *  there; a plugin's free storage is opaque JSON and is never a witness. */
export const PLUGIN_SETTING_KV_PREFIX = '@settings/';
/** Secrets a user deposited for a plugin connection (`plugins/user-connections.ts`). */
export const PLUGIN_CONNECTION_KV_PREFIX = '@connections/';
/** A plugin's own secrets (`ctx.storage.secrets`, API 31): a token it received, sealed like a setting. */
export const PLUGIN_OWN_SECRET_KV_PREFIX = '@secrets/';

/** Where the browser keeps its sealed passwords, inside the settings prefix (`browser-credentials.ts`). */
const BROWSER_CREDENTIAL_KV_PREFIX = '@settings/browser-credentials/';

/** Identity a machine's device token is sealed for (`machines/store.ts`). */
export function machineTokenIdentity(machineId: string): SecretIdentity {
  return { secretId: `machine:${machineId}`, name: 'DEVICE_TOKEN' };
}

/** Identity of the secret that verifies a trigger's incoming webhook calls (`triggers/store.ts`). */
export function triggerSecretIdentity(triggerId: string): SecretIdentity {
  return { secretId: `trigger:${triggerId}`, name: 'WEBHOOK_SECRET' };
}

/** Identity of the secret that signs a trigger's outgoing `webhook` actions. */
export function triggerOutboundSecretIdentity(triggerId: string): SecretIdentity {
  return { secretId: `trigger:${triggerId}`, name: 'OUTBOUND_SECRET' };
}

/** Identity an MCP authorization waiting for its callback is sealed for (`mcp-oauth-pending.ts`). */
export function mcpOAuthPendingIdentity(stateHash: string): SecretIdentity {
  return { secretId: `mcp-oauth-pending:${stateHash}`, name: 'PENDING_FLOW' };
}

export type SealedColumn = {
  table: string;
  /** Primary key column, bound into the identity. */
  key: string;
  column: string;
  identity: (key: string) => SecretIdentity;
};

export type HolderOwner = 'vault' | 'mcp' | 'plugin' | 'trigger' | 'machine' | 'browser';

/** What a holder reads from. */
export type HolderSource =
  /** The `secrets` table. `mcp` selects the rows MCP servers created (`MCP_*`) or all the others. */
  | { kind: 'secrets'; mcp: boolean }
  /** `plugin_kv` rows under a key prefix. `narrow` selects a sub-population; the holder is then a view. */
  | { kind: 'plugin-kv'; prefix: string; narrow?: 'browser' | 'not-browser' }
  /** A sealed column of another table. */
  | { kind: 'column'; column: SealedColumn }
  /** Held outside the database (OS keychain): nothing to count from here. */
  | { kind: 'external' };

export type Holder = {
  id: string;
  /** Plain English; the screen translates by `id`. */
  label: string;
  owner: HolderOwner;
  /** Sealed under the master key, so a rotation reseals it. */
  rotates: boolean;
  /** The screen that manages these values, or null when none does. */
  manage: string | null;
  source: HolderSource;
  /**
   * The rows are already listed by another holder (the MCP secrets are rows of
   * `secrets`): the rotation must not walk them twice.
   */
  view?: true;
};

export const HOLDERS: readonly Holder[] = [
  { id: 'vault', label: 'Secrets', owner: 'vault', rotates: true, manage: '/secrets', source: { kind: 'secrets', mcp: false } },
  { id: 'mcp', label: 'MCP server variables, headers and arguments', owner: 'mcp', rotates: true, manage: '/plugins/connectors', source: { kind: 'secrets', mcp: true }, view: true },
  { id: 'plugin-settings', label: 'Plugin and provider settings', owner: 'plugin', rotates: true, manage: '/plugins', source: { kind: 'plugin-kv', prefix: PLUGIN_SETTING_KV_PREFIX, narrow: 'not-browser' } },
  { id: 'plugin-connections', label: 'Plugin connections', owner: 'plugin', rotates: true, manage: '/plugins', source: { kind: 'plugin-kv', prefix: PLUGIN_CONNECTION_KV_PREFIX } },
  { id: 'plugin-own', label: 'Plugins’ own secrets', owner: 'plugin', rotates: true, manage: '/plugins', source: { kind: 'plugin-kv', prefix: PLUGIN_OWN_SECRET_KV_PREFIX } },
  { id: 'browser-credentials', label: 'Browser passwords', owner: 'browser', rotates: true, manage: null, source: { kind: 'plugin-kv', prefix: BROWSER_CREDENTIAL_KV_PREFIX, narrow: 'browser' }, view: true },
  { id: 'machines', label: 'Machine tokens', owner: 'machine', rotates: true, manage: '/machines', source: { kind: 'column', column: { table: 'machines', key: 'id', column: 'token_enc', identity: machineTokenIdentity } } },
  { id: 'trigger-incoming', label: 'Trigger webhook secrets', owner: 'trigger', rotates: true, manage: '/triggers', source: { kind: 'column', column: { table: 'triggers', key: 'id', column: 'secret', identity: triggerSecretIdentity } } },
  { id: 'trigger-outgoing', label: 'Trigger signing secrets', owner: 'trigger', rotates: true, manage: '/triggers', source: { kind: 'column', column: { table: 'triggers', key: 'id', column: 'outbound_secret', identity: triggerOutboundSecretIdentity } } },
  { id: 'mcp-oauth-pending', label: 'MCP sign-ins in progress', owner: 'mcp', rotates: true, manage: '/plugins/connectors', source: { kind: 'column', column: { table: 'mcp_oauth_pending', key: 'state_hash', column: 'flow', identity: mcpOAuthPendingIdentity } } },
  // The desktop app's own passwords live in the system keychain, under a key
  // the vault does not hold: listed so nobody believes a rotation covers them.
  { id: 'browser-native', label: 'Browser passwords kept by the system keychain', owner: 'browser', rotates: false, manage: null, source: { kind: 'external' } },
];

/** `plugin_kv` prefixes a rotation must walk: every holder that is not a view of another. */
export function rotatingPluginKvPrefixes(): string[] {
  return HOLDERS.flatMap((h) => (h.rotates && !h.view && h.source.kind === 'plugin-kv' ? [h.source.prefix] : []));
}

/** Sealed columns a rotation must reseal. */
export function rotatingColumns(): SealedColumn[] {
  return HOLDERS.flatMap((h) => (h.rotates && h.source.kind === 'column' ? [h.source.column] : []));
}

function tableExists(table: string): boolean {
  return db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table) !== undefined;
}

const isBrowserRow = (key: string): boolean => key.startsWith(BROWSER_CREDENTIAL_KV_PREFIX);

/** How many values a holder keeps, or null when that cannot be known from the database. Never a value. */
export function holderCount(holder: Holder): number | null {
  const s = holder.source;
  switch (s.kind) {
    case 'secrets': {
      const rows = dbApi.listSecrets();
      return rows.filter((r) => r.name.startsWith('MCP_') === s.mcp).length;
    }
    case 'plugin-kv': {
      const rows = dbApi.pluginKvListSealed(ENVELOPE_PREFIX, s.prefix);
      if (s.narrow === 'browser') return rows.filter((r) => isBrowserRow(r.key)).length;
      if (s.narrow === 'not-browser') return rows.filter((r) => !isBrowserRow(r.key)).length;
      return rows.length;
    }
    case 'column': {
      const c = s.column;
      if (!tableExists(c.table)) return 0;
      const row = db.prepare(
        `SELECT count(*) AS n FROM ${c.table} WHERE substr(${c.column}, 1, ?) = ?`,
      ).get(ENVELOPE_PREFIX.length, ENVELOPE_PREFIX) as { n: number };
      return row.n;
    }
    case 'external':
      return null;
  }
}

export type HolderSummary = {
  id: string;
  label: string;
  owner: HolderOwner;
  rotates: boolean;
  manage: string | null;
  count: number | null;
};

/** The inventory: labels and counters only. */
export function listHolders(): HolderSummary[] {
  return HOLDERS.map((h) => ({
    id: h.id,
    label: h.label,
    owner: h.owner,
    rotates: h.rotates,
    manage: h.manage,
    count: holderCount(h),
  }));
}
