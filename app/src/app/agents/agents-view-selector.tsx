'use client';

/**
 * The view selector of `/agents`: one button per view of the `agents.view`
 * slot, a picto and a name each, at the top of the page, in the middle of
 * the canvas's width, on a computer and on a phone. Every view holds it in
 * the same place, so it does not move when the view changes: it floats over
 * the canvas, and the other views leave a band for it at their top
 * (`AGENTS_SWITCH_HEIGHT_VAR`).
 *
 * It lists what the slot holds and nothing else: a view a plugin registers
 * gets its button here without the page knowing it, and a single view leaves
 * no choice to offer, so nothing is painted.
 */

import { useLayoutEffect, type MouseEvent, type ReactElement } from 'react';
import { Shapes } from 'lucide-react';
import { Picto } from '@/components/picto';
import { agentsViewHref, type AgentsViewEntry } from '@/lib/agents-views';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';

/**
 * Set on the page while the selector is painted: the room it takes under the
 * top bar, its gap included. A view whose content starts at the top leaves
 * that much more, and the canvas keeps its fitted nodes below it.
 */
export const AGENTS_SWITCH_HEIGHT_VAR = '--timon-agents-switch-h';
/** 36 px of selector and 8 px of gap: added to the 16 px the views keep under the top bar, 12 px clear below it. */
export const AGENTS_SWITCH_HEIGHT = 44;

/** Read by `NoticesHost`: how far from the bottom of the window the notice cards start. */
export const NOTICES_BOTTOM_VAR = '--timon-notices-bottom';
/** Room kept between the selector and the first notice card above it. */
const NOTICES_GAP = 10;
/** The notice cards hold the bottom-left corner: 380 px from the menu, and the selector counts as "under them" this close to the bottom. */
const NOTICES_REACH = { right: 460, bottom: 160 };

/** How high each surface of the page asks the notice cards to start; the highest wins. */
const lifts = new Map<string, number>();

function liftNotices(source: string, bottom: number | null): void {
  if (bottom === null) lifts.delete(source);
  else lifts.set(source, bottom);
  const root = document.documentElement;
  if (lifts.size) root.style.setProperty(NOTICES_BOTTOM_VAR, `${Math.max(...lifts.values())}px`);
  else root.style.removeProperty(NOTICES_BOTTOM_VAR);
}

/**
 * Lifts the notice cards above `ref` while it sits in their corner of the
 * window. Measured, not assumed: in a split workspace the page's `fixed`
 * surfaces are confined to its island, which may be nowhere near that corner.
 * `source` names the surface: the view selector and the workspace selector
 * both stand there, and the cards clear the taller of the two. `revision`
 * asks for a new measure when the surface moved without changing size.
 */
export function useNoticesAbove(
  ref: { current: HTMLElement | null },
  painted: boolean,
  source = 'views',
  reach: number = NOTICES_REACH.right,
  revision: unknown = null,
): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!painted || !el) return;
    const root = document.documentElement;
    const place = () => {
      const rect = el.getBoundingClientRect();
      const menu = Number.parseFloat(window.getComputedStyle(root).getPropertyValue('--timon-nav-w')) || 0;
      const under = rect.width > 0 && rect.height > 0 && rect.left < menu + reach && window.innerHeight - rect.bottom < NOTICES_REACH.bottom;
      liftNotices(source, under ? Math.round(window.innerHeight - rect.top + NOTICES_GAP) : null);
    };
    place();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    observer?.observe(el);
    window.addEventListener('resize', place);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', place);
      liftNotices(source, null);
    };
  }, [ref, painted, source, reach, revision]);
}

function ViewPicto({ view }: { view: AgentsViewEntry }): ReactElement {
  if (view.Icon) return <view.Icon className="size-3.5 shrink-0" />;
  if (view.icon) return <Picto icon={view.icon} className="size-3.5" />;
  return <Shapes className="size-3.5 shrink-0" />;
}

export function AgentsViewSelector({ views, active, onSelect }: {
  views: readonly AgentsViewEntry[];
  active: string;
  onSelect: (key: string) => void;
}): ReactElement | null {
  if (views.length < 2) return null;
  const follow = (event: MouseEvent<HTMLAnchorElement>, key: string) => {
    // A modified click keeps its meaning (new tab, new window): the entries are real links.
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (key !== active) onSelect(key);
  };
  // Centred on the canvas, the menu rail left out, as the workspace wheel is; clear of the rail buttons in the top corners of a phone.
  return <nav
    aria-label={t('agentsViews.selector')}
    data-agents-view-selector
    className="fixed left-[calc(var(--timon-nav-w)+(100%-var(--timon-nav-w))/2)] top-[calc(var(--timon-topbar-h)+12px)] z-[5] flex max-w-[calc(100%-var(--timon-nav-w)-6rem)] -translate-x-1/2 items-center gap-0.5 overflow-x-auto rounded-xl bg-card/90 p-1 shadow-elev-2 backdrop-blur scrollbar-none"
  >
    {views.map((view) => {
      const on = view.key === active;
      return <a
        key={view.key}
        href={agentsViewHref(views, view.key)}
        onClick={(event) => follow(event, view.key)}
        aria-current={on ? 'page' : undefined}
        data-agents-view={view.key}
        title={view.label}
        className={cn(
          'flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[11.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          on ? 'bg-primary text-primary-foreground shadow-elev-1' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
        )}
      >
        <ViewPicto view={view} />
        {/* Between the two widget rails of a narrow computer the canvas's top-right buttons come near: the pictos alone, named by their title. */}
        <span className="max-w-[9rem] truncate lg:max-xl:sr-only">{view.label}</span>
      </a>;
    })}
  </nav>;
}
