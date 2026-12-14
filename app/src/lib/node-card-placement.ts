/**
 * Where the card of a canvas node goes (`agents.node.card`): at the top
 * right of the node, never over it, moved to the left or below near an edge
 * of the page or of a widget rail. Pure, in client pixels, so the host can
 * call it on every frame while the canvas zooms or pans under the card.
 */

export type CardRect = { left: number; top: number; right: number; bottom: number };
export type CardSize = { width: number; height: number };
export type CardSide = 'top-right' | 'bottom-right' | 'top-left' | 'bottom-left' | 'above' | 'below';
export type CardPlacement = { left: number; top: number; side: CardSide };

/** Room left between the node's disc and the card. */
export const CARD_GAP = 10;

const area = (r: CardRect): number => Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top);

function overlap(a: CardRect, b: CardRect): number {
  return area({
    left: Math.max(a.left, b.left),
    top: Math.max(a.top, b.top),
    right: Math.min(a.right, b.right),
    bottom: Math.min(a.bottom, b.bottom),
  });
}

/** Keeps `start` so that `[start, start + size]` stays in `[min, max]` when it can; the low edge wins otherwise. */
function clamp(start: number, size: number, min: number, max: number): number {
  return Math.max(min, Math.min(start, max - size));
}

/**
 * The card's place. Tried in order: beside the node on the right, then on the
 * left, each sliding up or down to stay on screen; then centred above, then
 * below, sliding sideways. A side slides only along the axis that cannot
 * bring it over the node, so whichever wins, the node stays visible. The
 * first that fits the bounds and touches no obstacle wins; when none does, the
 * one that spills the least.
 */
export function placeNodeCard({ node, card, bounds, obstacles = [], gap = CARD_GAP }: {
  /** The node's disc, as the screen draws it. */
  node: CardRect;
  card: CardSize;
  /** What the card may cover: the page, under its top bar. */
  bounds: CardRect;
  /** What it must not cover: the widget rails, the page's own buttons. */
  obstacles?: readonly CardRect[];
  gap?: number;
}): CardPlacement {
  const { width, height } = card;
  const cx = (node.left + node.right) / 2;
  const cy = (node.top + node.bottom) / 2;
  // Beside the node, its bottom at the node's centre: the card rises from it.
  const besideTop = clamp(cy - height, height, bounds.top, bounds.bottom);
  const centredLeft = clamp(cx - width / 2, width, bounds.left, bounds.right);
  const verticalSide = (top: number, right: boolean): CardSide =>
    (top + height / 2 <= cy ? (right ? 'top-right' : 'top-left') : (right ? 'bottom-right' : 'bottom-left'));
  const candidates: CardPlacement[] = [
    { left: node.right + gap, top: besideTop, side: verticalSide(besideTop, true) },
    { left: node.left - gap - width, top: besideTop, side: verticalSide(besideTop, false) },
    { left: centredLeft, top: node.top - gap - height, side: 'above' },
    { left: centredLeft, top: node.bottom + gap, side: 'below' },
  ];
  let best: CardPlacement = candidates[0]!;
  let bestPenalty = Infinity;
  for (const candidate of candidates) {
    const rect = { left: candidate.left, top: candidate.top, right: candidate.left + width, bottom: candidate.top + height };
    const outside = area(rect) - overlap(rect, bounds);
    const covered = obstacles.reduce((sum, obstacle) => sum + overlap(rect, obstacle), 0);
    const penalty = outside + covered;
    if (penalty === 0) return candidate;
    if (penalty < bestPenalty) {
      best = candidate;
      bestPenalty = penalty;
    }
  }
  return best;
}

/** How far outside the node and the card the pointer may stray on its way from one to the other. */
export const BRIDGE_SLACK = 8;

type Point = { x: number; y: number };

const cross = (o: Point, a: Point, b: Point): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** The convex hull of a few points, counter-clockwise in screen axes (monotone chain). */
function hull(points: Point[]): Point[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (list: Point[]): Point[] => {
    const out: Point[] = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2]!, out[out.length - 1]!, p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

/**
 * Whether the pointer is on its way between a node and its card: inside the
 * smallest convex shape that holds both, a little widened. A card opened by
 * hover stays open over this whole shape, so a hand crossing the gap slowly,
 * or along a slant to a card that sits above, beside or below the node, does
 * not lose it; leaving the shape is leaving both.
 */
export function inCardBridge(point: Point, node: CardRect, card: CardRect, slack = BRIDGE_SLACK): boolean {
  const corners = (r: CardRect): Point[] => [
    { x: r.left - slack, y: r.top - slack },
    { x: r.right + slack, y: r.top - slack },
    { x: r.right + slack, y: r.bottom + slack },
    { x: r.left - slack, y: r.bottom + slack },
  ];
  const shape = hull([...corners(node), ...corners(card)]);
  if (shape.length < 3) return false;
  for (let i = 0; i < shape.length; i += 1) {
    if (cross(shape[i]!, shape[(i + 1) % shape.length]!, point) < 0) return false;
  }
  return true;
}
