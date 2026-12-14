/**
 * The canvas fades out in each corner of the page, where the page's buttons
 * stand: an agent drifting there no longer reads through them. Each fade is an
 * ellipse centred on the corner, filled with a radial gradient that hides the
 * canvas fully at the corner and gives it back towards the middle; it is added
 * to the mask of `canvas-selector-mask.ts`, so the canvas layer itself turns
 * transparent and whatever the page shows behind it shows through, whatever
 * the theme. Its size follows the buttons of its corner, measured by their
 * markers, or a default when the corner holds none.
 *
 * Unlike the wheel's hole, nothing takes the pointer here: an agent under a
 * corner stays clickable wherever no button covers it.
 */

import type { MaskBox } from './canvas-selector-mask';

export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

/** What a corner's fade is built from: its marked buttons, and what it falls back on. */
type CornerSpec = {
  corner: Corner;
  /** Buttons standing in the corner: counted only when their centre lies in its half of the page. */
  selectors: readonly string[];
  /** Run along a whole edge (the phone's bottom bar): counted only up to `reach` px from the corner, wherever it stands. */
  edge?: { selector: string; reach: number };
  /** The extent covered when the corner holds nothing marked. */
  fallback: { x: number; y: number };
  /** How much of the canvas goes at the very corner, from 0 (nothing) to 1 (all of it). */
  strength: number;
};

const BAR = '[data-agents-mobile-bar]';

/** The corners of a desktop page: its buttons, and the top left, which holds none, faded more lightly. */
const DESKTOP: readonly CornerSpec[] = [
  { corner: 'top-left', selectors: ['[data-agents-rail-toggle="left"]'], fallback: { x: 120, y: 40 }, strength: 0.55 },
  { corner: 'top-right', selectors: ['[data-agents-canvas-controls]', '[data-agents-rail-toggle="right"]'], fallback: { x: 180, y: 48 }, strength: 1 },
  { corner: 'bottom-left', selectors: ['[data-agents-bottom-left]'], fallback: { x: 240, y: 56 }, strength: 1 },
  {
    corner: 'bottom-right',
    selectors: ['[data-agents-actions-trigger]', '[data-agents-search-trigger]', '[data-agents-help-trigger]'],
    fallback: { x: 64, y: 156 },
    strength: 1,
  },
];

/** On a phone the bottom corners hold the ends of the bar and what floats above it; the top ones fade lightly. */
const PHONE: readonly CornerSpec[] = [
  { corner: 'top-left', selectors: ['[data-agents-rail-toggle="left"]'], fallback: { x: 72, y: 40 }, strength: 0.4 },
  { corner: 'top-right', selectors: ['[data-agents-canvas-controls]', '[data-agents-rail-toggle="right"]'], fallback: { x: 96, y: 48 }, strength: 0.45 },
  { corner: 'bottom-left', selectors: [], edge: { selector: BAR, reach: 88 }, fallback: { x: 88, y: 72 }, strength: 1 },
  {
    corner: 'bottom-right',
    selectors: ['[data-agents-actions-trigger]', '[data-agents-search-trigger]'],
    edge: { selector: BAR, reach: 88 },
    fallback: { x: 88, y: 72 },
    strength: 1,
  },
];

export function cornerSpecs(phone: boolean): readonly CornerSpec[] {
  return phone ? PHONE : DESKTOP;
}

/** Every marker the corners read, for the observers that rebuild the mask when one of them changes size. */
export function cornerSelectors(phone: boolean): string[] {
  return [...new Set(cornerSpecs(phone).flatMap((spec) => [...spec.selectors, ...(spec.edge ? [spec.edge.selector] : [])]))];
}

type Size = { width: number; height: number };
/** The page's content: what the nav rail and the top bar leave of the frame. */
export type CornerInsets = { left: number; top: number };

/** A fade, in the frame's pixels: the ellipse's centre and radii, and its strength. */
export type CornerFade = { cx: number; cy: number; rx: number; ry: number; strength: number };

/** Room kept around the buttons, then the length over which the canvas comes back. */
const MARGIN = 16;
const FADE = 110;

const right = (corner: Corner) => corner.endsWith('right');
const bottom = (corner: Corner) => corner.startsWith('bottom');

/**
 * The fade of one corner, from the boxes of its buttons (`marked`) and of the
 * edge it shares (`edge`), all in the frame's pixels. Pure, so a test pins it
 * without a layout engine.
 */
export function cornerFade(
  spec: CornerSpec,
  marked: readonly MaskBox[],
  edge: readonly MaskBox[],
  frame: Size,
  insets: CornerInsets,
): CornerFade | null {
  if (frame.width <= 0 || frame.height <= 0) return null;
  const cx = right(spec.corner) ? frame.width : Math.min(insets.left, frame.width);
  const cy = bottom(spec.corner) ? frame.height : Math.min(insets.top, frame.height);
  const midX = (Math.min(insets.left, frame.width) + frame.width) / 2;
  const midY = (Math.min(insets.top, frame.height) + frame.height) / 2;
  // How far into the page a box reaches from the corner, along each axis.
  const reachX = (box: MaskBox) => (right(spec.corner) ? cx - box.left : box.right - cx);
  const reachY = (box: MaskBox) => (bottom(spec.corner) ? cy - box.top : box.bottom - cy);
  let x = 0;
  let y = 0;
  for (const box of marked) {
    if (box.right <= box.left || box.bottom <= box.top) continue;
    const centreX = (box.left + box.right) / 2;
    const centreY = (box.top + box.bottom) / 2;
    if ((centreX >= midX) !== right(spec.corner) || (centreY >= midY) !== bottom(spec.corner)) continue;
    x = Math.max(x, reachX(box));
    y = Math.max(y, reachY(box));
  }
  for (const box of edge) {
    if (box.right <= box.left || box.bottom <= box.top) continue;
    x = Math.max(x, Math.min(reachX(box), spec.edge?.reach ?? 0));
    y = Math.max(y, reachY(box));
  }
  if (x <= 0 || y <= 0) {
    x = spec.fallback.x;
    y = spec.fallback.y;
  }
  // Half the page at most: two corners of a small island do not swallow it.
  const rx = Math.min(x, (frame.width - Math.min(insets.left, frame.width)) / 2) + MARGIN + FADE;
  const ry = Math.min(y, (frame.height - Math.min(insets.top, frame.height)) / 2) + MARGIN + FADE;
  return { cx, cy, rx, ry, strength: spec.strength };
}

const n = (value: number) => Math.round(value * 10) / 10;

/**
 * How much of the canvas goes, along the ellipse's radius: a plateau over the
 * buttons, then a soft return, so the edge of the fade never shows as a line.
 */
const STOPS: readonly (readonly [number, number])[] = [[0, 1], [0.4, 0.94], [0.65, 0.62], [0.85, 0.22], [1, 0]];

/** The fades as SVG for the mask: their gradients (`defs`) and their ellipses (`shapes`), painted black over its white. */
export function cornerFadeSvg(fades: readonly CornerFade[]): { defs: string; shapes: string } {
  let defs = '';
  let shapes = '';
  fades.forEach((fade, i) => {
    const stops = STOPS.map(([offset, alpha]) => `<stop offset="${offset}" stop-opacity="${n(alpha * fade.strength * 100) / 100}"/>`).join('');
    defs += `<radialGradient id="c${i}">${stops}</radialGradient>`;
    shapes += `<ellipse cx="${n(fade.cx)}" cy="${n(fade.cy)}" rx="${n(fade.rx)}" ry="${n(fade.ry)}" fill="url(#c${i})"/>`;
  });
  return { defs, shapes };
}
