/**
 * The navigation of a space, said once: its views, one labelled group under
 * them, and its gestures. The sidebar draws it as a column (here), the narrow
 * screen as the head of the content and its two bottom sheets.
 */
import type { ReactElement } from 'react';
import type { LucideIcon } from 'lucide-react';
import { SIDEBAR_ENTRY, SidebarLink } from './sidebar-link';

export type SpaceEntry = {
  id: string;
  href: string;
  current: boolean;
  icon: LucideIcon;
  label: string;
  /** For the narrow screen's row of views, where room is short. */
  short?: string;
  count?: number | null;
  /** The count calls for an action: the updates waiting. */
  hot?: boolean;
};

export type SpaceGesture = {
  id: string;
  icon: LucideIcon;
  label: string;
  current: boolean;
  count?: number | null;
  /** A link, or else `run`. */
  href?: string;
  run?: () => void;
  /** Its line in the narrow screen's "+" sheet. */
  sheet: { icon: LucideIcon; title: string; text: string; rank: number };
};

export type SpaceModel = {
  views: SpaceEntry[];
  sectionLabel: string;
  /** Empty while there is nothing to group. */
  sections: SpaceEntry[];
  gestures: SpaceGesture[];
};

function Entry({ entry }: { entry: SpaceEntry }): ReactElement {
  const Icon = entry.icon;
  return (
    <SidebarLink
      href={entry.href}
      current={entry.current}
      icon={<Icon className="h-4 w-4" aria-hidden />}
      count={entry.count}
      hot={entry.hot}
    >
      {entry.label}
    </SidebarLink>
  );
}

function Gesture({ gesture }: { gesture: SpaceGesture }): ReactElement {
  const Icon = gesture.icon;
  if (gesture.href !== undefined) {
    return (
      <SidebarLink
        href={gesture.href}
        current={gesture.current}
        icon={<Icon className="h-4 w-4" aria-hidden />}
        count={gesture.count}
      >
        {gesture.label}
      </SidebarLink>
    );
  }
  return (
    <button type="button" onClick={gesture.run} className={SIDEBAR_ENTRY}>
      <Icon className="h-4 w-4" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{gesture.label}</span>
    </button>
  );
}

export function SpaceNav({ model }: { model: SpaceModel }): ReactElement {
  const { views, sectionLabel, sections, gestures } = model;
  return (
    <nav className="mt-3 flex min-h-0 flex-1 flex-col gap-px">
      <div className="flex flex-col gap-px">
        {views.map((entry) => <Entry key={entry.id} entry={entry} />)}
      </div>
      {sections.length > 0 && (
        <>
          <p className="m-0 px-2.5 pb-1.5 pt-3.5 text-[12px] text-muted-foreground">{sectionLabel}</p>
          <div className="flex flex-col gap-px">
            {sections.map((entry) => <Entry key={entry.id} entry={entry} />)}
          </div>
        </>
      )}
      <div className="mt-auto flex flex-col gap-px pt-3.5">
        {gestures.map((gesture) => <Gesture key={gesture.id} gesture={gesture} />)}
      </div>
    </nav>
  );
}
