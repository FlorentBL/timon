/**
 * How big the Agents canvas draws a node and how far apart it lays nodes out,
 * for the room its stage has. The one source of every size that follows a
 * node's disc: the disc and what is painted with it, where a link stops, the
 * caption under it, the room a drag or the forces keep round it, the margin
 * of the auto-fit. Pure, so it is tested without a DOM.
 *
 * On a phone the discs shrink while the layout keeps the desktop's lengths:
 * the graph spreads past the screen and the canvas pans, rather than packing
 * everything into one screen where the names run into each other. Captions
 * keep their font size at every density: they are what must stay readable.
 */

/** Below this stage width the canvas is laid out for a phone: the mobile bar's breakpoint. */
export const PHONE_CANVAS_WIDTH = 768;

export type CanvasDensity = {
  /** A node's drawing (disc, rings, halos, badges), against the desktop's. */
  node: number;
  /** The fold badge ("+N"): smaller with its disc, never down to an unreadable count. */
  badge: number;
  /** Lengths of the layout (links, rings, gaps between groups), against the desktop's. */
  spread: number;
  /** Smallest zoom the auto-fit settles on: past it the graph overflows and the canvas pans. */
  minFit: number;
  /** Margin the auto-fit keeps round a graph without regions, in screen pixels. */
  fitPad: number;
  /** Captions are cut to the room between neighbours. */
  fitCaptions: boolean;
};

export const DESKTOP_DENSITY: CanvasDensity = { node: 1, badge: 1, spread: 1, minFit: 0.12, fitPad: 72, fitCaptions: false };
// The zoom floor stays above the one under which captions hide (0.6).
export const PHONE_DENSITY: CanvasDensity = { node: 0.72, badge: 0.86, spread: 1, minFit: 0.75, fitPad: 24, fitCaptions: true };

export function canvasDensity(width: number): CanvasDensity {
  return width > 0 && width < PHONE_CANVAS_WIDTH ? PHONE_DENSITY : DESKTOP_DENSITY;
}

/** Desktop sizes of a node's drawing, in canvas units, scaled by `CanvasDensity.node`. */
const DRAWN = {
  main: { core: 30, ring: 34 },
  sub: { core: 20, ring: 22 },
} as const;

/**
 * What stands round the outer ring, in canvas units at every density: the
 * caption (top, baseline, bottom), the room a drag keeps for disc and
 * caption, the auto-fit's margin.
 */
const AROUND = {
  main: { captionTop: 6, captionBaseline: 18, captionBottom: 22, footprint: 12, fit: 22 },
  sub: { captionTop: 4, captionBaseline: 14, captionBottom: 18, footprint: 12, fit: 16 },
} as const;

/** Average advance of one caption character, in canvas units (10.5 px and 12 px bold). */
export const CAPTION_CHAR = { main: 7.4, sub: 6.4 } as const;

export type NodeGeometry = {
  /** Factor the node's drawing is scaled by. */
  scale: number;
  /** Radius of the disc. */
  core: number;
  /** Radius of the outer ring, where a link stops. */
  ring: number;
  captionTop: number;
  captionBaseline: number;
  captionBottom: number;
  /** Radius a drag pushes others out of: the disc and its caption below. */
  footprint: number;
  /** Margin the auto-fit keeps round the node's centre. */
  fit: number;
};

/** Sizes of a node from its centre, in canvas units, for a density's `node` scale. */
export function nodeGeometry(isMain: boolean, scale = 1): NodeGeometry {
  const drawn = isMain ? DRAWN.main : DRAWN.sub;
  const around = isMain ? AROUND.main : AROUND.sub;
  const ring = drawn.ring * scale;
  return {
    scale,
    core: drawn.core * scale,
    ring,
    captionTop: ring + around.captionTop,
    captionBaseline: ring + around.captionBaseline,
    captionBottom: ring + around.captionBottom,
    footprint: ring + around.footprint,
    fit: ring + around.fit,
  };
}

/** Two captions whose centres are closer than this vertically share a row. */
const CAPTION_ROW = 16;
/** Room kept between two captions of one row. */
const CAPTION_GAP = 8;
/** Below this many characters a cut caption says nothing: it overlaps instead. */
const CAPTION_MIN_CHARS = 6;

export type CaptionSpot = { id: string; x: number; y: number; isMain: boolean };

/**
 * How many characters each caption may show so that two neighbours on one
 * row never cover each other: each gets half the gap between their centres.
 * A node with no neighbour on its row is absent from the result.
 */
export function captionRoom(spots: readonly CaptionSpot[], density: CanvasDensity): Map<string, number> {
  const room = new Map<string, number>();
  for (const a of spots) {
    const ay = a.y + nodeGeometry(a.isMain, density.node).captionBaseline;
    let nearest = Infinity;
    for (const b of spots) {
      if (b === a) continue;
      if (Math.abs(b.y + nodeGeometry(b.isMain, density.node).captionBaseline - ay) >= CAPTION_ROW) continue;
      nearest = Math.min(nearest, Math.abs(b.x - a.x));
    }
    if (!Number.isFinite(nearest)) continue;
    const chars = Math.floor((nearest - CAPTION_GAP) / (a.isMain ? CAPTION_CHAR.main : CAPTION_CHAR.sub));
    room.set(a.id, Math.max(CAPTION_MIN_CHARS, chars));
  }
  return room;
}
