'use client';

/**
 * The Agents page on a phone (under the `md` breakpoint): one bar across the
 * foot of the screen, in the thumb's reach, instead of the floating "?" and
 * "+" buttons and the canvas's own controls. The view selector stays at the
 * top of the page, as on a computer.
 *
 * - On the left, one round button: it opens upward on one menu, the help
 *   first, then what the view on screen adds (the canvas's arrangements, its
 *   folding and its fit).
 * - In the middle, whatever the view on screen puts there: the canvas places
 *   its workspace chip, which takes the room left and opens its workspaces in
 *   a drawer of three steps (`workspace-sheet.tsx`).
 * - On the right, the page's "+" menu, and the agent search floating above
 *   it, on the same vertical axis.
 *
 * The bar and all its buttons are fully round.
 *
 * The view's contributions are portals into the bar's boxes, which the page
 * hands down through `useAgentsMobileBar()`: the bar never knows a view.
 *
 * The bar is `fixed` in the page's box, the viewport or an island; what it
 * opens (the menu, the help) is placed in that same box (`page-frame.tsx`).
 */
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactElement, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { CircleHelp, SlidersHorizontal } from 'lucide-react';
import { MenuActionItem } from '@/components/ui/menu-action-item';
import { NativeViewCover } from '@/lib/native-view-cover';
import { placePopover, type PopoverAlign } from '@/lib/popover-placement';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { AgentsHelp } from './agents-help';
import { useNoticesAbove } from './agents-view-selector';
import { PageFrameProbe, usePageFrame } from './page-frame';

/** The bar's boxes a view may fill, `null` until painted; the whole context is `null` off a phone. */
export type AgentsMobileBar = {
  /** The middle of the bar. */
  center: HTMLElement | null;
  /** A group of the bar's menu, under the help: items are `MenuActionItem`s. */
  menu: HTMLElement | null;
};

export const AgentsMobileBarContext = createContext<AgentsMobileBar | null>(null);

/** The phone's bar of the Agents page, or `null` on a wider screen. */
export function useAgentsMobileBar(): AgentsMobileBar | null {
  return useContext(AgentsMobileBarContext);
}

/** The round buttons of the bar: one shape for their rest, hover, open and focus states. */
const BAR_BUTTON = 'grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors motion-reduce:transition-none hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-accent aria-expanded:text-accent-foreground';

export function AgentsMobileBarView({ active, holdCenter, holdMenu, holdSearch, holdActions }: {
  /** Key of the view on screen: the help speaks of it. */
  active: string;
  /** Callback refs: the page keeps the boxes the view fills and those the search and "+" buttons are painted in. */
  holdCenter: (el: HTMLElement | null) => void;
  holdMenu: (el: HTMLElement | null) => void;
  holdSearch: (el: HTMLElement | null) => void;
  holdActions: (el: HTMLElement | null) => void;
}): ReactElement {
  const bar = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLSpanElement>(null);
  const search = useRef<HTMLDivElement | null>(null);
  // The notice cards stack above the bar, and above the search floating over it.
  useNoticesAbove(bar, true, 'views', Number.POSITIVE_INFINITY);
  useNoticesAbove(search, true, 'views-search', Number.POSITIVE_INFINITY);
  // Stable: a new callback ref at each render would hand the page `null` then the box again, and render it once more.
  const holdSearchBox = useCallback((el: HTMLDivElement | null) => {
    search.current = el;
    holdSearch(el);
  }, [holdSearch]);
  return <div
    ref={bar}
    data-agents-mobile-bar
    className="fixed bottom-0 left-[var(--timon-nav-w,0px)] right-0 z-[7] px-2 pb-[calc(env(safe-area-inset-bottom,0px)+8px)]"
  >
    <PageFrameProbe ref={frame} />
    <div className="flex h-14 items-center gap-1 rounded-full bg-card/95 px-1.5 shadow-elev-2">
      <OptionsMenu active={active} holdMenu={holdMenu} frame={frame} bar={bar} />
      <div ref={holdCenter} data-agents-mobile-bar-center className="flex min-w-0 flex-1" />
      <div className="relative flex shrink-0">
        {/*
          The search floats over the "+", centred on its axis, 12 px above the
          bar: from the middle of the "+" (50%), half the bar's 56 px height
          up to its top edge, then the gap. Kept in the bar's own box, so in
          the page's box, never on the viewport; before the "+" in the
          document, as it stands above it.
        */}
        <div
          ref={holdSearchBox}
          data-agents-mobile-bar-search
          className="absolute bottom-[calc(50%+40px)] left-1/2 flex -translate-x-1/2 empty:hidden"
        />
        <div ref={holdActions} data-agents-mobile-bar-actions className="flex" />
      </div>
    </div>
  </div>;
}

const MENU_ITEM = '[role^="menuitem"]';

/**
 * The mechanics of the bar's menu, built by hand like the page's "+"
 * menu and driven by native listeners: what a view portals into the menu
 * belongs to the view's React tree, so its keys and clicks never reach a React
 * handler of the menu. The panel opens above its button (no room below it at
 * the foot of the screen), placed in the page's box, not the viewport's.
 */
function useBarMenu(frame: RefObject<HTMLElement | null>, align: PopoverAlign, width: number) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  // The panel exists from the first paint, hidden: a view's portal into it is in place before the menu opens.
  useEffect(() => setMounted(true), []);

  const items = () => Array.from(panel.current?.querySelectorAll<HTMLElement>(MENU_ITEM) ?? [])
    .filter((item) => !item.matches(':disabled, [aria-disabled="true"]') && item.getClientRects().length > 0);

  const close = (restore: boolean) => {
    setOpen(false);
    if (restore) button.current?.focus({ preventScroll: true });
  };
  const closeRef = useRef(close);
  closeRef.current = close;

  usePageFrame(frame, open, ({ content }) => {
    const el = panel.current;
    const rect = button.current?.getBoundingClientRect();
    if (!el || !rect) return;
    const pos = placePopover(rect, content, { align, width, maxHeight: 420 });
    // `placePopover` answers in the area's own coordinates; the panel is `fixed` on the viewport.
    el.style.left = `${content.left + pos.left}px`;
    el.style.top = pos.top === undefined ? '' : `${content.top + pos.top}px`;
    el.style.bottom = pos.bottom === undefined ? '' : `${window.innerHeight - (content.top + content.height) + pos.bottom}px`;
    el.style.width = `${pos.width}px`;
    el.style.maxHeight = `${pos.maxHeight}px`;
  });

  useLayoutEffect(() => {
    const el = panel.current;
    if (!open || !el) return;
    (items()[0] ?? el).focus({ preventScroll: true });
    const onOutside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || el.contains(event.target) || button.current?.contains(event.target)) return;
      closeRef.current(false);
    };
    document.addEventListener('pointerdown', onOutside);
    return () => document.removeEventListener('pointerdown', onOutside);
  }, [open]);

  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape' || event.key === 'Tab') {
        if (event.key === 'Escape') event.preventDefault();
        closeRef.current(true);
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const choices = items();
      if (!choices.length) return;
      event.preventDefault();
      const current = choices.indexOf(document.activeElement as HTMLElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? choices.length - 1
        : event.key === 'ArrowDown' ? (current + 1) % choices.length
        : (current <= 0 ? choices.length : current) - 1;
      choices[next]?.focus();
    };
    // Runs before the item's own click: the menu is closed and the focus back on its button before the item opens anything that takes it.
    const onClick = (event: globalThis.MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest(MENU_ITEM) : null;
      if (target && el.contains(target)) closeRef.current(true);
    };
    // The mouse moves the focus, as in the "+" menu: one highlighted entry, not the focused one and the hovered one.
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>(MENU_ITEM) : null;
      if (target && el.contains(target) && document.activeElement !== target) target.focus({ preventScroll: true });
    };
    el.addEventListener('keydown', onKey);
    el.addEventListener('click', onClick);
    el.addEventListener('pointermove', onMove);
    return () => {
      el.removeEventListener('keydown', onKey);
      el.removeEventListener('click', onClick);
      el.removeEventListener('pointermove', onMove);
    };
  }, [mounted]);

  /** The props every trigger of the bar shares. */
  const trigger = {
    ref: button,
    type: 'button' as const,
    'aria-haspopup': 'menu' as const,
    'aria-expanded': open,
    'aria-controls': mounted ? id : undefined,
    onClick: () => (open ? close(true) : setOpen(true)),
  };
  /** The props every panel of the bar shares. */
  const surface = {
    ref: panel,
    id,
    role: 'menu',
    hidden: !open,
    tabIndex: -1,
    'data-agents-context-local': '',
    onContextMenu: (event: MouseEvent) => event.preventDefault(),
    className: 'fixed z-[60] space-y-1.5 overflow-y-auto overscroll-contain rounded-xl bg-popover p-1.5 text-popover-foreground shadow-elev-3 outline-none',
  };
  return { button, open, mounted, trigger, surface };
}

/**
 * The bar's one menu, behind a round button: the help, then the entries the
 * view on screen portals in (`holdMenu`), each part a group set apart by
 * spacing alone. The views themselves are chosen at the top of the page.
 */
function OptionsMenu({ active, holdMenu, frame, bar }: {
  active: string;
  holdMenu: (el: HTMLElement | null) => void;
  /** The page's frame probe, and the bar the help card stands above. */
  frame: RefObject<HTMLElement | null>;
  bar: RefObject<HTMLElement | null>;
}): ReactElement {
  const menu = useBarMenu(frame, 'start', 248);
  const [helpOpen, setHelpOpen] = useState(false);
  const label = t('agentsMobile.menu');
  return <>
    <button
      {...menu.trigger}
      data-agents-options-trigger
      aria-label={label}
      title={label}
      className={cn(BAR_BUTTON, 'text-primary')}
    >
      <SlidersHorizontal aria-hidden className="size-5 shrink-0" />
    </button>
    {menu.mounted && createPortal(
      <div
        {...menu.surface}
        aria-label={label}
        data-agents-options-menu
        // Every entry is a thumb's 44 px; the groups stand apart by spacing, never a line.
        className={cn(menu.surface.className, 'space-y-3 [&_[role^="menuitem"]]:min-h-11')}
      >
        {menu.open && <NativeViewCover />}
        <div role="group">
          <MenuActionItem data-agents-help-item icon={<CircleHelp />} aria-haspopup="dialog" onClick={() => setHelpOpen(true)}>
            {t('agentsMobile.help')}
          </MenuActionItem>
        </div>
        <div
          ref={holdMenu}
          role="group"
          data-agents-more-view
          // What a view puts in may hold groups of its own (the canvas's arrangements): spacing sets them apart from the entries beside them.
          className="empty:hidden [&>[role=group]:not(:first-child)]:mt-3 [&>[role=group]:not(:last-child)]:mb-3"
        />
      </div>,
      document.body,
    )}
    <AgentsHelp
      view={active}
      control={{
        open: helpOpen,
        frame,
        anchor: bar,
        close: (restore) => {
          setHelpOpen(false);
          if (restore) menu.button.current?.focus({ preventScroll: true });
        },
      }}
    />
  </>;
}
