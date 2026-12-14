/**
 * Org chart connectors: reporting lines made of vertical and horizontal
 * segments only. A line leaves its manager straight down, under the caption,
 * runs across on a bar shared by all the manager's reports, and drops onto
 * each report from above. A report standing right under its manager gets a
 * single vertical segment. Turns are slightly rounded, and a stretch shared by
 * several reports is drawn once (`elbowDrawing`). Pure geometry, so it is
 * tested without a DOM.
 */

import { nodeGeometry } from './canvas-density';

/** What the geometry needs of a node on screen: its centre and its size. */
export type ElbowNode = { x?: number; y?: number; isMain: boolean };

/* The functions below take the density's node scale last (1 on a desktop):
 * the discs shrink with it, the captions keep their size. */

/** Room kept between a line and the disc or caption it leaves or reaches. */
const CLEAR = 3;
/** Shortest vertical stub a line keeps above and below its bar. */
const MIN_STUB = 8;
/** Below this horizontal gap, a report counts as standing under its manager. */
const ALIGNED = 2;

/** Bottom of the node's caption, from its centre (the caption sits under the disc). */
function captionBottom(d: ElbowNode, scale: number): number {
  return nodeGeometry(d.isMain, scale).captionBottom + CLEAR;
}

/** Top of the node's disc ring, from its centre. */
function discTop(d: ElbowNode, scale: number): number {
  return nodeGeometry(d.isMain, scale).ring + CLEAR;
}

const discSide = discTop;

/** Where the line leaves the manager and where it reaches the report, when the report stands low enough below. */
function stubs(source: ElbowNode, target: ElbowNode, scale: number): { from: number; to: number } | null {
  const from = (source.y ?? 0) + captionBottom(source, scale);
  const to = (target.y ?? 0) - discTop(target, scale);
  return to - from >= MIN_STUB * 2 ? { from, to } : null;
}

/**
 * Height of each manager's bar: halfway between the bottom of its caption
 * and the top of its highest report below it. Shared by every report of the
 * manager, so siblings hang from one bar even when one of them was dragged
 * lower. Reports that stand beside or above their manager have no say in it.
 */
export function elbowBars<L extends { source: ElbowNode; target: ElbowNode }>(links: Iterable<L>, scale = 1): Map<ElbowNode, number> {
  const highest = new Map<ElbowNode, { from: number; to: number }>();
  for (const { source, target } of links) {
    const span = stubs(source, target, scale);
    if (!span) continue;
    const known = highest.get(source);
    if (!known || span.to < known.to) highest.set(source, span);
  }
  const bars = new Map<ElbowNode, number>();
  for (const [source, span] of highest) bars.set(source, (span.from + span.to) / 2);
  return bars;
}

const n = (value: number) => Math.round(value * 100) / 100;

export type Point = readonly [number, number];

/** Radius of a rounded elbow, before it is bounded by the segments around it. */
export const ELBOW_RADIUS = 6;
/**
 * Half the width of a link's stroke (`.link`, 1.5). A branch that leaves the
 * side of a line starts at that line's edge rather than its centre, so the
 * two strokes never cover the same pixels.
 */
const HALF_STROKE = 0.75;

/**
 * The corners of the connector from a manager to one report. `bar` is the
 * manager's shared bar height (`elbowBars`); without one, or when the report
 * stands beside or above its manager after a drag, the line leaves the
 * manager's side instead and still keeps to right angles. Empty when the two
 * discs overlap.
 */
export function elbowPoints(source: ElbowNode, target: ElbowNode, bar?: number, scale = 1): Point[] {
  const sx = source.x ?? 0;
  const sy = source.y ?? 0;
  const tx = target.x ?? 0;
  const ty = target.y ?? 0;
  const span = stubs(source, target, scale);
  if (span) {
    if (Math.abs(tx - sx) < ALIGNED) return [[sx, span.from], [sx, span.to]];
    // The shared bar, kept clear of both ends when this report sits higher than its siblings' bar allows.
    const y = Math.min(Math.max(bar ?? (span.from + span.to) / 2, span.from + MIN_STUB), span.to - MIN_STUB);
    return [[sx, span.from], [sx, y], [tx, y], [tx, span.to]];
  }
  // Beside or above: out of the manager's side, across, then up or down to the report.
  const dx = tx - sx;
  const reach = discSide(source, scale) + discSide(target, scale);
  if (Math.abs(dx) < reach) {
    // Stacked too close to go round: one vertical segment between the facing edges, if there is room for it.
    const upward = ty < sy;
    const from = upward ? sy - discTop(source, scale) : sy + captionBottom(source, scale);
    const to = upward ? ty + captionBottom(target, scale) : ty - discTop(target, scale);
    return (upward ? from - to : to - from) >= MIN_STUB ? [[sx, from], [sx, to]] : [];
  }
  const side = Math.sign(dx);
  const startX = sx + side * discSide(source, scale);
  if (sy > ty - discTop(target, scale) && sy < ty + captionBottom(target, scale)) {
    // Level with each other (a line across at the manager's height would cut the report or its caption): across, with a step halfway when the centres differ.
    const endX = tx - side * discSide(target, scale);
    const mid = (startX + endX) / 2;
    return Math.abs(ty - sy) < ALIGNED
      ? [[startX, sy], [endX, sy]]
      : [[startX, sy], [mid, sy], [mid, ty], [endX, ty]];
  }
  const endY = ty > sy ? ty - discTop(target, scale) : ty + captionBottom(target, scale);
  return [[startX, sy], [tx, sy], [tx, endY]];
}

/** The connector from a manager to one report, drawn alone (`elbowPoints`, rounded). */
export function elbowPath(source: ElbowNode, target: ElbowNode, bar?: number, scale = 1): string {
  return roundedPath(elbowPoints(source, target, bar, scale));
}

/**
 * A polyline with each turn rounded by a quarter circle. The radius is
 * bounded by half of each segment around the turn, so two turns never
 * overlap and a short segment keeps a straight middle. A point where the line
 * goes on straight is no turn and gets no arc.
 */
export function roundedPath(points: readonly Point[], radius = ELBOW_RADIUS): string {
  const pts: Point[] = [];
  for (const point of points) {
    const last = pts.at(-1);
    if (last && Math.hypot(point[0] - last[0], point[1] - last[1]) < 0.01) continue;
    const before = pts.at(-2);
    if (last && before && Math.abs(cross(before, last, point)) < 0.01 && dot(before, last, point) > 0) pts.pop();
    pts.push(point);
  }
  if (pts.length < 2) return '';
  const [x0, y0] = pts[0]!;
  let d = `M ${n(x0)} ${n(y0)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1]!;
    const [cx, cy] = pts[i]!;
    const [nx, ny] = pts[i + 1]!;
    const into = Math.hypot(cx - px, cy - py);
    const out = Math.hypot(nx - cx, ny - cy);
    const r = Math.min(radius, into / 2, out / 2);
    const ax = cx - ((cx - px) / into) * r;
    const ay = cy - ((cy - py) / into) * r;
    const bx = cx + ((nx - cx) / out) * r;
    const by = cy + ((ny - cy) / out) * r;
    // Sweep 1 turns clockwise on screen (y grows downward).
    const sweep = cross(pts[i - 1]!, pts[i]!, pts[i + 1]!) > 0 ? 1 : 0;
    d += ` L ${n(ax)} ${n(ay)} A ${n(r)} ${n(r)} 0 0 ${sweep} ${n(bx)} ${n(by)}`;
  }
  const [lx, ly] = pts.at(-1)!;
  return d + ` L ${n(lx)} ${n(ly)}`;
}

function cross(a: Point, b: Point, c: Point): number {
  return (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
}

function dot(a: Point, b: Point, c: Point): number {
  return (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]);
}

/** A stretch of line that serves several reports of one manager, drawn once for all of them. */
export type ElbowPiece<L> = {
  /** Stable from one frame to the next while the chart keeps its shape: the manager, the side the lines leave from, and the turns taken. */
  key: string;
  /** The reporting lines that run along this stretch. */
  links: L[];
  d: string;
};

type Direction = 'up' | 'down' | 'left' | 'right';
const STEP: Record<Direction, Point> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
/** Below this, two lengths or two points are the same (the routes are rounded to the hundredth). */
const SAME = 0.01;
/**
 * Routes that turn less than a stroke's width apart turn together: two
 * parallel lines that close would run over each other. The later one's rest
 * moves back by that much, which no one sees.
 */
const SNAP = 2 * HALF_STROKE;

/** A route as straight moves, collinear corners merged and empty moves dropped. */
function movesOf(points: readonly Point[]): { dir: Direction; len: number }[] {
  const moves: { dir: Direction; len: number }[] = [];
  for (let i = 1; i < points.length; i++) {
    const dx = points[i]![0] - points[i - 1]![0];
    const dy = points[i]![1] - points[i - 1]![1];
    const len = Math.abs(dx) + Math.abs(dy);
    if (len < SAME) continue;
    const dir: Direction = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : dy < 0 ? 'up' : 'down';
    const last = moves.at(-1);
    if (last?.dir === dir) last.len += len;
    else moves.push({ dir, len });
  }
  return moves;
}

/** One stretch of the tree of a manager's lines: the lines along it, and where they go next. */
type Stretch<L> = { dir: Direction; from: Point; to: Point; links: L[]; ends: L[]; next: Stretch<L>[]; path: string };

/**
 * Grows the tree of routes that leave from one point: routes that set off
 * the same way share a stretch as long as the shortest of them, then part
 * where one turns or ends (`SNAP`).
 */
function grow<L>(routes: { link: L; moves: { dir: Direction; len: number }[] }[], at: Point, path: string): Stretch<L>[] {
  const byDir = new Map<Direction, typeof routes>();
  for (const route of routes) {
    const first = route.moves[0];
    if (first) byDir.set(first.dir, [...(byDir.get(first.dir) ?? []), route]);
  }
  const out: Stretch<L>[] = [];
  for (const [dir, group] of byDir) {
    const len = Math.min(...group.map((route) => route.moves[0]!.len));
    const to: Point = [at[0] + STEP[dir][0] * len, at[1] + STEP[dir][1] * len];
    const rest = group.map((route) => {
      const [first, ...others] = route.moves;
      return { link: route.link, moves: first!.len - len < SNAP ? others : [{ dir, len: first!.len - len }, ...others] };
    });
    const key = path ? `${path}.${dir}` : dir;
    out.push({
      dir, from: at, to, path: key,
      links: group.map((route) => route.link),
      ends: rest.filter((route) => !route.moves.length).map((route) => route.link),
      next: grow(rest.filter((route) => route.moves.length > 0), to, key),
    });
  }
  return out;
}

/** The side of the manager a route leaves from, which names the tree its stretches belong to. */
function sideOf(source: ElbowNode, start: Point): string {
  const dx = start[0] - (source.x ?? 0);
  const dy = start[1] - (source.y ?? 0);
  return Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : dy < 0 ? 'top' : 'bottom';
}

/**
 * Every reporting line of the chart, cut so that no stretch is painted twice.
 * The lines a manager sends out from the same point form a tree: under the
 * caption, the trunk, the bar each way and the drops onto the reports; from
 * its side or its top, the lines to reports dragged beside or above it. A
 * stretch that serves one report belongs to that report's own path (`own`);
 * one that serves several is a shared piece, drawn once (`shared`).
 * Consecutive stretches that serve the same reports form one path, so their
 * turn is rounded inside it.
 *
 * Where lines meet, they abut and never overlap: a branch off the side of a
 * line that goes on starts at its edge, and a line that splits with nothing
 * going on straight stops at the edge of the branches. A translucent stroke
 * then keeps one shade everywhere.
 */
export function elbowDrawing<L extends { source: ElbowNode; target: ElbowNode }>(
  links: readonly L[],
  keyOf: (node: L['source']) => string,
  scale = 1,
): { own: Map<L, string>; shared: ElbowPiece<L>[] } {
  const own = new Map<L, string>();
  const shared: ElbowPiece<L>[] = [];
  const bars = elbowBars(links, scale);
  const roots = new Map<L['source'], Map<string, { at: Point; routes: { link: L; moves: { dir: Direction; len: number }[] }[] }>>();
  for (const link of links) {
    const points = elbowPoints(link.source, link.target, bars.get(link.source), scale);
    const moves = movesOf(points);
    if (!moves.length) continue;
    const bySide = roots.get(link.source) ?? new Map();
    roots.set(link.source, bySide);
    const side = sideOf(link.source, points[0]!);
    const root = bySide.get(side) ?? { at: points[0]!, routes: [] };
    bySide.set(side, root);
    root.routes.push({ link, moves });
  }
  for (const [source, bySide] of roots) {
    const manager = keyOf(source);
    for (const [side, root] of bySide) {
      for (const stretch of grow(root.routes, root.at, '')) paint(stretch, root.at, `${manager}:${side}`);
    }
  }
  for (const link of links) if (!own.has(link)) own.set(link, '');
  return { own, shared };

  /** Draws a stretch, and the stretches that serve the same lines after it, as one path; then what branches off its end. */
  function paint(first: Stretch<L>, start: Point, prefix: string) {
    const points: Point[] = [start];
    let last = first;
    while (last.next.length === 1 && !last.ends.length) {
      points.push(last.to);
      last = last.next[0]!;
    }
    const straight = last.next.some((next) => next.dir === last.dir);
    const splits = last.next.length > 0;
    // Nothing goes on straight where the line parts: it stops at the edge of the branches leaving both ways.
    const [ux, uy] = STEP[last.dir];
    const trim = splits && !straight ? Math.min(HALF_STROKE, Math.hypot(last.to[0] - points.at(-1)![0], last.to[1] - points.at(-1)![1])) : 0;
    points.push([last.to[0] - ux * trim, last.to[1] - uy * trim]);
    const d = roundedPath(points);
    if (first.links.length === 1) own.set(first.links[0]!, d);
    else shared.push({ key: `${prefix}:${first.path}`, links: first.links, d });
    for (const next of last.next) {
      // A branch off the side of a line that goes on leaves from that line's edge.
      const [vx, vy] = STEP[next.dir];
      const offset = straight && next.dir !== last.dir ? Math.min(HALF_STROKE, Math.hypot(next.to[0] - next.from[0], next.to[1] - next.from[1])) : 0;
      paint(next, [next.from[0] + vx * offset, next.from[1] + vy * offset], prefix);
    }
  }
}
