/**
 * The mark of a read-only mission in its source meta, apart from what such a
 * mission is launched with (`read-only-mission.ts`): `db.ts` reads it to resolve
 * a token, and must not pull the backends in.
 */

/** Key of the mark in a mission's source meta. */
export const READ_ONLY_META_KEY = 'timon_read_only';

/** The raw mark, or `null` when there is none. Malformed JSON carries none. */
export function readOnlyMarkOf(sourceMeta: string | null | undefined): true | object | null {
  if (!sourceMeta) return null;
  try {
    const mark = (JSON.parse(sourceMeta) as Record<string, unknown> | null)?.[READ_ONLY_META_KEY];
    return mark === true || (typeof mark === 'object' && mark !== null) ? mark : null;
  } catch {
    return null;
  }
}

/**
 * Whether a mission's source meta carries the read-only mark, in either form: a scoped
 * mark guards a mission exactly like a plain one.
 */
export function isReadOnlySource(sourceMeta: string | null | undefined): boolean {
  return readOnlyMarkOf(sourceMeta) !== null;
}
