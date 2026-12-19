/** Derivation for the "Elsewhere in Timon" screen, kept out of the component so it tests without a DOM. */

export type Holder = {
  id: string;
  owner: string;
  rotates: boolean;
  manage: string | null;
  count: number | null;
};

export type SourceFile = { exists: boolean; keys: string[]; missing: string[] };

export type OwnerRow = {
  owner: string;
  count: number;
  /** A holder of this owner is not reached by the key rotation. */
  outsideRotation: boolean;
  manage: string | null;
};

/** One row per owner of the values kept outside the vault list; owners with nothing to show are left out. */
export function ownerRows(holders: readonly Holder[]): OwnerRow[] {
  const rows = new Map<string, OwnerRow & { uncounted: boolean }>();
  for (const h of holders) {
    if (h.owner === 'vault') continue;
    const row = rows.get(h.owner) ?? { owner: h.owner, count: 0, outsideRotation: false, manage: null, uncounted: false };
    row.count += h.count ?? 0;
    if (h.count === null) row.uncounted = true;
    if (!h.rotates) row.outsideRotation = true;
    row.manage ??= h.manage;
    rows.set(h.owner, row);
  }
  return [...rows.values()].filter((r) => r.count > 0 || r.uncounted);
}

/** The number the link announces: every counted value outside the vault list. */
export function elsewhereTotal(rows: readonly OwnerRow[]): number {
  return rows.reduce((sum, r) => sum + r.count, 0);
}
