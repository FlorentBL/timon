/**
 * The shape of a space's navigation: its views, one labelled group under them,
 * and the gestures at the foot. Under 900 px the foot follows the views.
 */
import type { ReactElement, ReactNode } from 'react';

const BAND = 'max-[900px]:flex-row max-[900px]:overflow-x-auto max-[900px]:[scrollbar-width:none]';

export function SpaceNav({ views, sectionLabel, sections, footer }: {
  views: ReactNode;
  sectionLabel: string;
  /** Nothing while there is nothing to group. */
  sections: ReactNode | false;
  footer: ReactNode;
}): ReactElement {
  return (
    <nav className="mt-3 flex min-h-0 flex-1 flex-col gap-px max-[900px]:mt-1.5 max-[900px]:gap-1.5">
      <div className={`flex flex-col gap-px ${BAND}`}>
        {views}
        <div className="contents min-[901px]:hidden">{footer}</div>
      </div>
      {sections && (
        <>
          <p className="m-0 px-2.5 pb-1.5 pt-3.5 text-[12px] text-muted-foreground max-[900px]:sr-only">{sectionLabel}</p>
          <div className={`flex flex-col gap-px ${BAND}`}>{sections}</div>
        </>
      )}
      <div className="mt-auto flex flex-col gap-px pt-3.5 max-[900px]:hidden">{footer}</div>
    </nav>
  );
}
