/**
 * "What fits on screen first, the rest after" for a list a page polls (the
 * rule the chat's mission rail follows): the first read of a list asks for a
 * screenful and shows it, then the whole page follows and REPLACES it (never
 * added to it, so no row is counted twice); a list once read whole is read
 * whole again, so a poll never cuts it back. While it fills, counts and empty
 * states say "loading", never "none".
 */

/** Rows of a first read: more than a tall window shows. */
export const LIST_FIRST_BATCH = 40;

/**
 * Whether a short read left rows out, so the whole read must follow. The
 * daemon says so with `has_more`; a route (or an older daemon) that does not
 * is taken as complete only when fewer rows than asked came back.
 */
export function firstBatchLeftRowsOut(body: { has_more?: unknown }, rows: number, asked: number): boolean {
  if (typeof body.has_more === 'boolean') return body.has_more;
  return rows >= asked;
}
