/**
 * The columns of the Plugins area, said here and nowhere else (guarded by
 * `column.test.ts`): a screen that sets a width of its own makes the tabs and
 * the content jump from one view to the next.
 *
 * The scrollbar's room is kept by the area's one scroll (`AREA_SCROLL`), so a
 * short view and a long one stand at the same place too.
 */

const COLUMN = 'mx-auto w-full px-8 max-[680px]:px-4';

/** Every view of the catalog: homes, types, domains, search, lists, skills, Pro, modules. */
export const CATALOG_COLUMN = `${COLUMN} max-w-[1240px]`;

/** The page of one item, narrower to be read. */
export const READING_COLUMN = `${COLUMN} max-w-[1080px]`;

export const AREA_SCROLL = 'overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]';
