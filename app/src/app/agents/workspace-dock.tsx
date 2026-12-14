'use client';

/**
 * Where the canvas's workspace selector is painted: a box at the bottom of
 * the canvas, in the middle, between the canvas's style buttons and the
 * page's buttons, clear of the widget rails. The canvas owns the place; what fills
 * it is the occupant of `agents.workspace.selector`, the product's wheel of
 * cards by default.
 */
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { useWidgetHost } from '@/components/widget-host/widget-host';
import { AGENTS_WORKSPACE_SELECTOR_SLOT, AgentsWorkspaceSelectorContext, type AgentsWorkspaceSelector } from '@/lib/agents-workspace-selector';
import { SlotSingle } from '@/lib/plugin-host/render';
import { dockPlacement, type DockPlacement } from '@/lib/workspace-dock';
import { useNoticesAbove } from './agents-view-selector';
import { AGENTS_LEFT_ZONE, AGENTS_RIGHT_ZONE } from './agents-widget-rails';

/** A rail's box is this wide at most; wider, it is the disclosure that covers a narrow page. */
const RAIL_MAX_WIDTH = 320;
/** The notice cards are this wide from the menu: a selector that starts further right is not under them. */
const NOTICES_WIDTH = 400;
const same = (a: DockPlacement | null, b: DockPlacement) =>
  !!a && a.left === b.left && a.width === b.width && a.bottom === b.bottom && a.raised === b.raised;

export function WorkspaceDock({ selector }: { selector: AgentsWorkspaceSelector }) {
  const probe = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<DockPlacement | null>(null);
  const { widgetsOf, editing } = useWidgetHost();
  const leftRail = editing || widgetsOf(AGENTS_LEFT_ZONE).length > 0;
  const rightRail = editing || widgetsOf(AGENTS_RIGHT_ZONE).length > 0;

  useLayoutEffect(() => {
    const el = probe.current;
    if (!el) return;
    const scope: ParentNode = el.closest('[data-agents-page]') ?? document;
    const railBox = (zone: string, held: boolean) => {
      const rect = held ? document.getElementById(`rail-${zone}`)?.getBoundingClientRect() : null;
      return rect && rect.width > 0 && rect.width <= RAIL_MAX_WIDTH ? rect : null;
    };
    const watched = new Set<Element>();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measure());
    const watch = (target: Element | null) => {
      if (!target || watched.has(target)) return;
      watched.add(target);
      observer?.observe(target);
    };
    function measure() {
      // `fixed` resolves against the page's island in a split workspace: the probe is that box's bottom edge.
      const box = el!.getBoundingClientRect();
      // The canvas's style buttons, at its bottom left.
      const corner = scope.querySelector('[data-agents-bottom-left]');
      const actions = scope.querySelector('[data-agents-actions-trigger]');
      watch(corner);
      const cornerBox = corner?.getBoundingClientRect();
      const actionsBox = actions?.getBoundingClientRect();
      const around = {
        width: box.width,
        navEnd: Number.parseFloat(window.getComputedStyle(el!).getPropertyValue('--timon-nav-w')) || 0,
        corner: cornerBox && cornerBox.width > 0 ? { right: cornerBox.right - box.left, rise: box.bottom - cornerBox.top } : null,
        actionsStart: actionsBox && actionsBox.width > 0 ? actionsBox.left - box.left : null,
        railEnd: (() => { const rail = railBox(AGENTS_LEFT_ZONE, leftRail); return rail ? rail.right - box.left : null; })(),
        railStart: (() => { const rail = railBox(AGENTS_RIGHT_ZONE, rightRail); return rail ? rail.left - box.left : null; })(),
      };
      const next = dockPlacement(around);
      setPlace((previous) => (same(previous, next) ? previous : next));
    }
    measure();
    watch(el);
    // The style buttons are painted once the canvas's styles are in.
    const mutations = typeof MutationObserver === 'undefined' || !(scope instanceof Element) ? null : new MutationObserver(() => measure());
    if (scope instanceof Element) mutations?.observe(scope, { childList: true });
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      mutations?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [leftRail, rightRail]);

  useNoticesAbove(dock, place !== null, 'workspaces', NOTICES_WIDTH, place);

  return <>
    <div ref={probe} aria-hidden className="pointer-events-none fixed inset-x-0 bottom-0 h-0" />
    <div
      ref={dock}
      data-agents-workspace-dock
      data-raised={place?.raised ? '' : undefined}
      className="pointer-events-none fixed z-[5] flex flex-col items-center justify-end"
      style={place
        // On the bottom row the canvas's foot is just below: a selector may run its lowered cards on to it. Raised, the row is in the way.
        ? { left: place.left, width: place.width, bottom: place.bottom, ...(place.raised ? {} : { '--workspace-dock-floor': `${place.bottom}px` }) } as CSSProperties
        : { left: 0, width: 0, bottom: 0, visibility: 'hidden' }}
    >
      {place && place.width > 0 && <AgentsWorkspaceSelectorContext.Provider value={selector}>
        <SlotSingle name={AGENTS_WORKSPACE_SELECTOR_SLOT} />
      </AgentsWorkspaceSelectorContext.Provider>}
    </div>
  </>;
}
