import type { ReactElement, ReactNode } from 'react';

const SHOWN_FACES = 4;

/**
 * Who holds something, as faces side by side, then "+N". Never overlapped:
 * their backgrounds are tints, and one letter showed through another.
 */
export function FaceRow({ faces }: { faces: readonly ReactNode[] }): ReactElement {
  const more = faces.length - SHOWN_FACES;
  return (
    <span aria-hidden className="flex shrink-0 items-center gap-1">
      {faces.slice(0, SHOWN_FACES)}
      {more > 0 && (
        <span className="grid h-6 min-w-6 place-items-center rounded-full bg-foreground/[0.08] px-1 text-[10px] font-semibold tabular-nums text-muted-foreground">
          +{more}
        </span>
      )}
    </span>
  );
}
