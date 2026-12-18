/**
 * Radix keeps a floating surface inside the viewport with `collisionPadding`,
 * a number of pixels: the stylesheet's `--timon-window-band-h` (the row the
 * traffic lights or the drawn buttons occupy) is a CSS length, so it is read
 * once a menu opens. Without it a menu or a tooltip that flips to the top of
 * its trigger slides under the window's buttons.
 */
export type CollisionPadding = number | Partial<Record<'top' | 'right' | 'bottom' | 'left', number>> | undefined;

const BAND_VARIABLE = '--timon-window-band-h';
const FALLBACK_ROOT_FONT_PX = 16;

/** The band's height in pixels; 0 outside a frameless desktop window, and outside a browser. */
export function windowBandPx(): number {
  if (typeof document === 'undefined') return 0;
  // A test DOM can expose `document` without a window to compute styles with.
  const view = document.defaultView;
  const computed = view && typeof view.getComputedStyle === 'function'
    ? (element: Element) => view.getComputedStyle(element)
    : typeof getComputedStyle === 'function' ? (element: Element) => getComputedStyle(element) : null;
  if (!computed) return 0;
  const root = document.documentElement;
  const raw = computed(root).getPropertyValue(BAND_VARIABLE).trim();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (raw.endsWith('rem')) {
    const font = Number.parseFloat(computed(root).fontSize);
    return value * (Number.isFinite(font) && font > 0 ? font : FALLBACK_ROOT_FONT_PX);
  }
  return value;
}

/**
 * A caller's own padding with the band added on top: the larger of the two wins
 * on the top edge, the other edges stay the caller's.
 */
export function withWindowBand(padding: CollisionPadding, bandPx: number = windowBandPx()): CollisionPadding {
  if (bandPx <= 0) return padding;
  if (padding === undefined) return { top: bandPx };
  if (typeof padding === 'number') return { top: Math.max(padding, bandPx), right: padding, bottom: padding, left: padding };
  return { ...padding, top: Math.max(padding.top ?? 0, bandPx) };
}
