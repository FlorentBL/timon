/**
 * The header of a page under its banner: the tile rests on the banner's lower
 * edge, the title and the actions start below it.
 */
import type { ReactElement, ReactNode } from 'react';

export function HeadingBar({ children }: { children: ReactNode }): ReactElement {
  return <header className="relative z-[1] -mt-9 flex flex-wrap items-start gap-x-5 gap-y-3 px-6 max-[680px]:gap-x-3 max-[680px]:px-3">{children}</header>;
}

/** The ring in the page's own colour detaches the tile from the banner. */
export function TileOnCover({ children }: { children: ReactNode }): ReactElement {
  // A flex box: a tile is a span, and an inline one would ignore its own size.
  return <span className="flex shrink-0 rounded-[26%] bg-background shadow-[0_0_0_6px_hsl(var(--background))]">{children}</span>;
}
