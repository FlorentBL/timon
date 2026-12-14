'use client';

/**
 * The box the Agents page lives in, for what it floats over itself from
 * `document.body` on a phone: the help card, the workspace drawer, the bar's
 * menu. Alone the page has the viewport; split, an island holds it, and the
 * island's content box is the containing block of the page's `fixed`
 * elements (`contain: layout paint`, `island-workspace.tsx`). A portal escapes
 * that box, so its surfaces are placed from a measure, never from the
 * viewport: sized on the viewport, they ran past a half-screen island and
 * their foot was cut (TODO #637, `page-island-height.test.ts`).
 *
 * The measure is a probe: an empty `fixed inset-0` element rendered in the
 * page's own tree, which therefore covers exactly that containing block. The
 * page's offsets (`--timon-nav-w`, `--timon-topbar-h`) are read on it: the
 * real ones alone, 0 inside an island.
 */

import { forwardRef, useLayoutEffect, useRef, type RefObject } from 'react';

/** A box in the viewport's pixels (`getBoundingClientRect`). */
export type FrameBox = { left: number; top: number; width: number; height: number };

export type PageFrame = {
  /** The containing block of the page's `fixed` elements: the viewport, or the island. */
  box: FrameBox;
  /** The same, less the nav rail and the top bar that stand over it. */
  content: FrameBox;
};

/** Painted in the page's tree, it covers the page's box and shows nothing. */
export const PageFrameProbe = forwardRef<HTMLSpanElement>(function PageFrameProbe(_, ref) {
  return <span ref={ref} aria-hidden data-page-frame-probe className="pointer-events-none invisible fixed inset-0" />;
});

export function readPageFrame(probe: HTMLElement): PageFrame {
  const rect = probe.getBoundingClientRect();
  const style = window.getComputedStyle(probe);
  const px = (name: string, limit: number) => {
    const value = parseFloat(style.getPropertyValue(name));
    return Number.isFinite(value) && value > 0 ? Math.min(value, limit) : 0;
  };
  const nav = px('--timon-nav-w', rect.width);
  const top = px('--timon-topbar-h', rect.height);
  return {
    box: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    content: { left: rect.left + nav, top: rect.top + top, width: rect.width - nav, height: rect.height - top },
  };
}

/**
 * Calls `place` with the page's frame while `active`, then again whenever the
 * window or the page's box changes size (an island resized, the phone
 * turned).
 */
export function usePageFrame(probe: RefObject<HTMLElement | null>, active: boolean, place: (frame: PageFrame) => void): void {
  const placeRef = useRef(place);
  placeRef.current = place;
  useLayoutEffect(() => {
    const el = probe.current;
    if (!active || !el) return;
    const run = () => placeRef.current(readPageFrame(el));
    run();
    window.addEventListener('resize', run);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(run) : null;
    observer?.observe(el);
    return () => {
      window.removeEventListener('resize', run);
      observer?.disconnect();
    };
  }, [active, probe]);
}

/** What a surface standing above an anchor gets: a CSS `left`, `width`, `bottom` and height ceiling. */
export type AbovePlacement = { left: number; width: number; bottom: number; maxHeight: number };

/**
 * A card across the page's content, above `anchorTop` (the bar's top edge),
 * centred and at most `maxWidth` wide, its ceiling the room left under the
 * content's top. Pure, so a test pins it without a layout engine.
 */
export function placeAbove(
  content: FrameBox,
  anchorTop: number,
  viewportHeight: number,
  { maxWidth, edge, gap, top }: { maxWidth: number; edge: number; gap: number; top: number },
): AbovePlacement {
  const width = Math.max(0, Math.min(maxWidth, content.width - 2 * edge));
  const left = content.left + Math.max(edge, (content.width - width) / 2);
  const foot = Math.min(anchorTop - gap, content.top + content.height - edge);
  return {
    left,
    width,
    bottom: viewportHeight - foot,
    maxHeight: Math.max(0, foot - (content.top + top)),
  };
}
