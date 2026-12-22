/**
 * Which islands a popup island paints over. The workspace stacks its popups
 * above the docked islands with a z-index, but Electron paints the native
 * browser view above the whole DOM: an island the browser sits in, under a
 * popup, would show the page over the popup (TIM-0130, again on 18/12/2026
 * with a floating terminal). The browser reads this and takes its modal path
 * — view detached, last capture shown — only while a popup above it reaches
 * it, so a popup elsewhere on the screen leaves it live.
 */
import { createContext, useContext } from 'react';
import type { Rect } from './island-tree';

/**
 * Whether a popup island stacked above this tab's island overlaps it, set by
 * the workspace around each tab. Only what the OS paints above the DOM needs
 * it: the native browser view.
 */
export const IslandUnderPopupContext = createContext(false);
export const useIslandUnderPopup = (): boolean => useContext(IslandUnderPopupContext);

/**
 * How far past its box a popup still counts: its resize handles straddle its
 * border (`FLOAT_RESIZE_HANDLES`, 4 px out at the corners), and the native view
 * would swallow the press on one lying over a neighbouring browser.
 */
export const POPUP_REACH_PX = 6;

function overlaps(a: Rect, b: Rect, reach: number): boolean {
  return a.x - reach < b.x + b.width && b.x < a.x + a.width + reach
    && a.y - reach < b.y + b.height && b.y < a.y + a.height + reach;
}

/**
 * The ids of the islands a popup stacked above them overlaps. `rects` holds
 * every island painted (folded popups are not); `stacking` the z-index of each
 * popup, a docked island being under all of them.
 */
export function islandsUnderPopups(
  rects: Readonly<Record<string, Rect>>,
  stacking: ReadonlyMap<string, number>,
  reach: number = POPUP_REACH_PX,
): Set<string> {
  const under = new Set<string>();
  const popups = [...stacking].filter(([id]) => rects[id]);
  if (!popups.length) return under;
  for (const [id, rect] of Object.entries(rects)) {
    if (rect.width <= 0 || rect.height <= 0) continue;
    const level = stacking.get(id) ?? Number.NEGATIVE_INFINITY;
    for (const [popup, z] of popups) {
      if (popup === id || z <= level) continue;
      const box = rects[popup]!;
      if (box.width > 0 && box.height > 0 && overlaps(box, rect, reach)) { under.add(id); break; }
    }
  }
  return under;
}
