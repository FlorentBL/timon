/**
 * Columns, outside `secrets` and `plugin_kv`, that keep values sealed under
 * the vault's master key.
 *
 * A key rotation (`rekeyVault`) must reseal EVERY envelope in the same
 * transaction, and a rotation recovery needs a witness wherever envelopes
 * live: a column it does not know about is a column a rotation strands under a
 * key that no longer exists. Hence a static list read by `store.ts`, rather
 * than a registration made by the owning module at import time: a module that
 * is switched off today (the Machines plugin) still owns rows sealed while it
 * was on, and its rows must rotate with the rest.
 *
 * The owning module creates its table; a table that does not exist yet simply
 * holds nothing.
 */
import { db } from '../db.js';
import { ENVELOPE_PREFIX } from './box.js';
import { rotatingColumns, type SealedColumn } from './holders.js';

// The identities live with the registry (`holders.ts`); callers keep importing them from here.
export {
  machineTokenIdentity,
  mcpOAuthPendingIdentity,
  triggerOutboundSecretIdentity,
  triggerSecretIdentity,
  type SealedColumn,
} from './holders.js';

/** Read from the registry of holders: one list serves the rotation and the inventory. */
export const SEALED_COLUMNS: readonly SealedColumn[] = rotatingColumns();

export type SealedColumnRow = { spec: SealedColumn; key: string; envelope: string };

function tableExists(table: string): boolean {
  return db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table) !== undefined;
}

/** Every sealed value of the listed columns. Identifiers come from the static list, never from input. */
export function sealedColumnRows(): SealedColumnRow[] {
  const rows: SealedColumnRow[] = [];
  for (const spec of SEALED_COLUMNS) {
    if (!tableExists(spec.table)) continue;
    const found = db.prepare(
      `SELECT ${spec.key} AS k, ${spec.column} AS v FROM ${spec.table} WHERE substr(${spec.column}, 1, ?) = ?`,
    ).all(ENVELOPE_PREFIX.length, ENVELOPE_PREFIX) as { k: string; v: string }[];
    for (const row of found) rows.push({ spec, key: row.k, envelope: row.v });
  }
  return rows;
}

/** Writes resealed envelopes back. Called inside the rotation's transaction. */
export function replaceSealedColumnRows(rows: readonly SealedColumnRow[]): number {
  let n = 0;
  for (const row of rows) {
    n += db.prepare(`UPDATE ${row.spec.table} SET ${row.spec.column} = ? WHERE ${row.spec.key} = ?`)
      .run(row.envelope, row.key).changes;
  }
  return n;
}
