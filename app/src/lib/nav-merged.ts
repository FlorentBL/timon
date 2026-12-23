/**
 * Capabilities and Plugins are one entry now. A menu row written while they
 * were two is read through here, and marked on the first write so that a
 * person hiding the merged entry afterwards stays obeyed. The daemon reads the
 * row the same way (`plugins-bundled/settings/nav-model.ts`).
 */

export const NAV_MERGED_MARK = 'areaMerged';
const OLD = '/capabilities';
const MERGED = '/plugins';

/**
 * The row as the merged menu reads it, every other field kept.
 *
 * - The entry keeps the place Plugins had; it takes that of Capabilities when
 *   the row placed only that one, or had hidden Plugins but not Capabilities.
 * - It stays hidden only if both were: whoever still saw one of the two keeps a
 *   way in.
 */
export function mergedNavRow(row: unknown): Record<string, unknown> {
  const base = row && typeof row === 'object' ? { ...(row as Record<string, unknown>) } : {};
  if (base[NAV_MERGED_MARK] === 1) return base;
  base[NAV_MERGED_MARK] = 1;

  const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const hidden = listOf(base.hidden);
  const oldShown = !hidden.includes(OLD);
  const mergedShown = !hidden.includes(MERGED);
  const placed = [...listOf(base.order), ...listOf(base.footer)];
  const takeOld = placed.includes(OLD) && (!placed.includes(MERGED) || (!mergedShown && oldShown));

  for (const key of ['order', 'footer'] as const) {
    if (!Array.isArray(base[key])) continue;
    const tokens = listOf(base[key]);
    base[key] = takeOld
      ? tokens.filter((t) => t !== MERGED).map((t) => (t === OLD ? MERGED : t))
      : tokens.filter((t) => t !== OLD);
  }

  const nextHidden = hidden.filter((p) => p !== OLD && p !== MERGED);
  if (!oldShown && !mergedShown) nextHidden.push(MERGED);
  if (nextHidden.length) base.hidden = nextHidden;
  else delete base.hidden;
  return base;
}
