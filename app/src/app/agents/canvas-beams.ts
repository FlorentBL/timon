/**
 * Beams: a thin glint that slides along the canvas's branches while two
 * agents talk — one has delegated a mission or a task to the other, or one
 * has just sent the other a message. It leaves the sender's disc, follows the
 * tree (up to the two agents' common manager, then down), and the stretch it
 * has travelled lights faintly behind it, then fades. When the last glint of
 * a volley arrives, one thin ring opens once around the receiver's disc. Two
 * agents the tree does not join (two roots, a manager off the canvas) get a
 * gentle arc between them, which only the glint and its trace draw while they
 * pass; two agents folded into the same node open that node's ring.
 *
 * Message, delegation and arc share one look, the one of the prototype the
 * design was validated on (`BEAM`). Its sizes and its speed are screen
 * pixels, turned into graph units with the zoom: the glint keeps its length,
 * its width and its pace at every zoom level, so a long route takes longer.
 *
 * One `requestAnimationFrame` loop drives every glint, capped near 60 frames
 * a second, and stops when nothing is in flight, when the tab is hidden and
 * while a finger pans or carries a node (`.gesturing`). For those who ask the
 * system for less motion, nothing travels: the branches between the two
 * agents light faintly for a moment instead.
 */

import { nodeId, type GraphLink } from './canvas-constellation';
import type { Point } from './canvas-elbow-links';

/** What the beams need of the graph's renderer (`constellationRenderer`). */
export type BeamGraph = {
  /** Every link on the canvas now, manager → report. */
  links(): readonly GraphLink[];
  /** The node that stands for an agent on screen (itself, or the folded node hiding it); null when not shown. */
  shownAs(agent: string): string | null;
  /** Centre of a node on screen. */
  centre(id: string): Point | null;
  /** Radius of a node's disc, in graph units. */
  radius(id: string): number;
  /** The canvas's zoom factor now (1 = graph units are pixels). */
  zoom(): number;
  /** Where a link runs on screen, source → target, already clear of both discs. */
  linkPoints(link: GraphLink): Point[];
  /** The link's own path: reduced motion lights it instead of sending a glint. */
  linkElement(link: GraphLink): SVGPathElement | undefined;
  /** A finger is panning, pinching or carrying a node. */
  gesturing(): boolean;
};

/** One leg of a route: a link, walked from report up to manager or the other way. */
export type RouteStep = { link: GraphLink; up: boolean };

/**
 * The way from one node to another along the tree: up from `from` to the
 * first manager the two share, then down to `to`. Null when they stand on
 * different trees, or are the same node.
 */
export function treeRoute(from: string, to: string, links: readonly GraphLink[]): RouteStep[] | null {
  if (from === to) return null;
  const parentLink = new Map<string, GraphLink>();
  for (const link of links) parentLink.set(nodeId(link.target), link);
  const chain = (start: string) => {
    const out = [start];
    const seen = new Set(out);
    for (let at = parentLink.get(start); at; at = parentLink.get(nodeId(at.source))) {
      const up = nodeId(at.source);
      if (seen.has(up)) break;
      seen.add(up);
      out.push(up);
    }
    return out;
  };
  const rising = chain(from);
  const falling = chain(to);
  const fallIndex = new Map(falling.map((id, i) => [id, i]));
  const meet = rising.findIndex((id) => fallIndex.has(id));
  if (meet < 0) return null;
  const steps: RouteStep[] = [];
  for (let i = 0; i < meet; i++) steps.push({ link: parentLink.get(rising[i]!)!, up: true });
  for (let i = fallIndex.get(rising[meet]!)! - 1; i >= 0; i--) steps.push({ link: parentLink.get(falling[i]!)!, up: false });
  return steps;
}

/**
 * How a glint goes from one node to another: along the tree when it joins
 * them, on an arc across when it does not, or nowhere when both agents stand
 * behind the same node (a fold): that node's ring opens instead.
 */
export type BeamRoute =
  | { kind: 'tree'; steps: RouteStep[] }
  | { kind: 'direct' }
  | { kind: 'here' };

export function beamRoute(from: string, to: string, links: readonly GraphLink[]): BeamRoute {
  if (from === to) return { kind: 'here' };
  const steps = treeRoute(from, to, links);
  return steps?.length ? { kind: 'tree', steps } : { kind: 'direct' };
}

/**
 * The node on screen that stands for an agent named by a message or a
 * mission: the agent itself, or the fold hiding it. Names are matched
 * exactly first, then without regard to case (an agent addressed as
 * `timon.coder` while it is listed as `TIMON.coder`); the `_main` literal
 * some senders still use is the main agent, whatever it was renamed to.
 */
export function resolveShownNode(
  agent: string,
  shown: { has(id: string): boolean; keys(): Iterable<string> },
  hiddenOwner: ReadonlyMap<string, string>,
  mainName: string | null,
): string | null {
  const at = (name: string) => {
    const id = hiddenOwner.get(name) ?? name;
    return shown.has(id) ? id : null;
  };
  const exact = at(agent);
  if (exact) return exact;
  if (agent === '_main' && mainName) return at(mainName);
  const lower = agent.toLowerCase();
  for (const names of [shown.keys(), hiddenOwner.keys()]) {
    for (const name of names) if (name.toLowerCase() === lower) return at(name);
  }
  return null;
}

/**
 * The look, in screen pixels and milliseconds: the values of the validated
 * prototype, ported as they are.
 */
export const BEAM = {
  /** Pace of a glint on screen, whatever the length of its way. */
  speed: 260,
  /** Length and width of the glint. */
  glint: 34,
  glintWidth: 2,
  /** Its soft light, on a dark page only (a canvas `shadowBlur`). */
  shadowBlur: 6,
  /** The stretch already travelled: its width, its opacity, and how long it takes to fade once the glint has arrived. */
  traceWidth: 1.5,
  traceAlpha: 0.16,
  traceFadeMs: 800,
  /** How far from a disc's edge a way starts and ends. */
  rimGap: 3,
  /** The receiver's ring opens from this far out of the disc to that far, over this long. */
  ringFrom: 3,
  ringTo: 12,
  ringMs: 700,
  /** A message sends this many glints, this far apart; a delegation under way, one glint at this pace. */
  messageGlints: 2,
  volleyGapMs: 160,
  delegationGapMs: 2400,
} as const;

/** Graph units per screen pixel at a zoom factor (1 = graph units are pixels). */
export function screenUnit(zoom: number): number {
  return Number.isFinite(zoom) && zoom > 0 ? 1 / zoom : 1;
}

/** The glint's sizes and pace, in graph units at a zoom factor: the same on screen at every zoom. */
export function glintMetrics(zoom: number) {
  const unit = screenUnit(zoom);
  return {
    unit,
    length: BEAM.glint * unit,
    width: BEAM.glintWidth * unit,
    /** Graph units a second. */
    speed: BEAM.speed * unit,
    traceWidth: BEAM.traceWidth * unit,
    rimGap: BEAM.rimGap * unit,
    shadow: BEAM.shadowBlur * unit,
  };
}

/** The glints a message, or one beat of a delegation, sends: when each one leaves, and which one opens the receiver's ring. */
export function volley(kind: 'message' | 'delegation'): { delayMs: number; last: boolean }[] {
  const count = kind === 'message' ? BEAM.messageGlints : 1;
  return Array.from({ length: count }, (_, i) => ({ delayMs: i * BEAM.volleyGapMs, last: i === count - 1 }));
}

/** Opacity of the trace `sinceArrivalMs` after its glint reached the end (negative while it is still on its way). */
export function traceAlpha(sinceArrivalMs: number, dark: boolean): number {
  const faded = Math.max(0, sinceArrivalMs) / BEAM.traceFadeMs;
  return Math.max(0, BEAM.traceAlpha * (dark ? 1 : 0.8) * (1 - faded));
}

/**
 * The receiver's ring at `k` of its opening (0 → 1): how far out of the disc
 * it stands and how wide it is, in screen pixels, and its opacity. It eases
 * out as it opens and thins as it fades. Null once it is over.
 */
export function ringAt(k: number, dark: boolean): { gap: number; width: number; alpha: number } | null {
  if (!(k <= 1)) return null;
  const t = Math.max(0, k);
  const eased = 1 - (1 - t) ** 3;
  return {
    gap: BEAM.ringFrom + eased * (BEAM.ringTo - BEAM.ringFrom),
    width: 1.5 * (1 - t) + 0.5,
    alpha: (dark ? 0.7 : 0.8) * (1 - t),
  };
}

/** The arc's control point between two centres: off their middle, square to their way, by 18 % of their distance. */
export function arcControl(a: Point, b: Point): Point | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.hypot(dx, dy);
  if (length === 0) return null;
  const bend = length * 0.18;
  return [(a[0] + b[0]) / 2 - (dy / length) * bend, (a[1] + b[1]) / 2 + (dx / length) * bend];
}

/** How far along the segment from `inside` (within the circle) to `outside` it crosses the circle, 0 → 1. */
function crossing(inside: Point, outside: Point, centre: Point, r: number): number {
  const dx = outside[0] - inside[0];
  const dy = outside[1] - inside[1];
  const fx = inside[0] - centre[0];
  const fy = inside[1] - centre[1];
  const a = dx * dx + dy * dy;
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - r * r;
  const disc = b * b - 4 * a * c;
  return a > 0 && disc >= 0 ? Math.min(1, Math.max(0, (-b + Math.sqrt(disc)) / (2 * a))) : 1;
}

const lerp = (p: Point, q: Point, t: number): Point => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];

/**
 * A polyline cut where it leaves the circle of radius `ra` around `a` and
 * where it enters the one of radius `rb` around `b`: a way starts and ends at
 * the discs' edge, never under them. Empty when nothing is left between.
 */
export function trimLine(pts: readonly Point[], a: Point, ra: number, b: Point, rb: number): Point[] {
  const out = (p: Point, c: Point, r: number) => Math.hypot(p[0] - c[0], p[1] - c[1]) > r;
  let first = 0;
  while (first < pts.length && !out(pts[first]!, a, ra)) first++;
  let last = pts.length - 1;
  while (last >= 0 && !out(pts[last]!, b, rb)) last--;
  if (first >= pts.length || last < 0) return [];
  // Where the way leaves the first disc and enters the second: a segment index plus how far along it.
  const leave = first > 0 ? first - 1 + crossing(pts[first - 1]!, pts[first]!, a, ra) : 0;
  const enter = last < pts.length - 1 ? last + 1 - crossing(pts[last + 1]!, pts[last]!, b, rb) : pts.length - 1;
  if (enter - leave < 1e-9) return [];
  const at = (k: number): Point => {
    const i = Math.min(Math.floor(k), pts.length - 2);
    return lerp(pts[i]!, pts[i + 1]!, k - i);
  };
  const kept: Point[] = [at(leave)];
  for (let i = Math.floor(leave) + 1; i < enter; i++) kept.push(pts[i]!);
  kept.push(at(enter));
  return kept;
}

/** Points the arc is drawn through. */
const ARC_SAMPLES = 60;

/**
 * The way between two discs no branch joins: a gentle quadratic arc between
 * their centres, cut `startGap` and `endGap` from them. It always bends to the
 * same side of its way, so the two directions of a pair do not overlap.
 */
export function directArc(a: Point, b: Point, startGap: number, endGap: number): Point[] {
  const c = arcControl(a, b);
  if (!c) return [];
  const pts: Point[] = [];
  for (let i = 0; i <= ARC_SAMPLES; i++) {
    const t = i / ARC_SAMPLES;
    const u = 1 - t;
    pts.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]);
  }
  return trimLine(pts, a, startGap, b, endGap);
}

/** What a row of `GET /api/ui/missions` tells about a delegation. */
export type DelegatedMission = {
  id?: string | null;
  agent_name?: string | null;
  status?: string | null;
  /** The agent whose mission spawned this one, or created the Kanban task it runs. */
  parent_agent?: string | null;
  /** The mission that launched this one: its agent stands in for `parent_agent` when a daemon does not send it. */
  parent_mission_id?: string | null;
  turn_active?: boolean | null;
  liveness?: string | null;
};

/**
 * Delegations under way, launcher → executor: a mission another agent spawned,
 * or the mission of a task another agent's mission created, while it works.
 * A live process between two turns is not an exchange.
 */
export function delegationsUnderWay(missions: readonly DelegatedMission[]): { from: string; to: string }[] {
  const agentOf = new Map<string, string>();
  for (const m of missions) if (m.id && m.agent_name) agentOf.set(m.id, m.agent_name);
  const out = new Map<string, { from: string; to: string }>();
  for (const m of missions) {
    const from = m.parent_agent || (m.parent_mission_id ? agentOf.get(m.parent_mission_id) : undefined);
    const to = m.agent_name;
    if (m.status !== 'running' || !from || !to || from === to) continue;
    if (!m.turn_active && m.liveness !== 'working') continue;
    out.set(`${from}\u2192${to}`, { from, to });
  }
  return [...out.values()];
}

const routeKey = (steps: readonly RouteStep[]) =>
  steps.map((s) => `${nodeId(s.link.source)}>${nodeId(s.link.target)}${s.up ? '^' : 'v'}`).join('|');

/** A way laid out on screen: its points and their distance from the start. */
type Line = { pts: Point[]; dist: number[]; length: number };

function measured(pts: Point[]): Line | null {
  if (pts.length < 2) return null;
  const dist = [0];
  for (let i = 1; i < pts.length; i++) dist.push(dist[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
  const length = dist.at(-1)!;
  return length > 1 ? { pts, dist, length } : null;
}

/** The tree way, leg after leg, cut at the edge of the two end discs. The nodes in between are crossed under their discs. */
function layTree(steps: readonly RouteStep[], from: string, to: string, gap: number, graph: BeamGraph): Line | null {
  const pts: Point[] = [];
  for (const step of steps) {
    let own = graph.linkPoints(step.link);
    if (own.length < 2) {
      const a = graph.centre(nodeId(step.link.source));
      const b = graph.centre(nodeId(step.link.target));
      own = a && b ? [a, b] : [];
    }
    if (step.up) own = [...own].reverse();
    for (const p of own) {
      const prev = pts.at(-1);
      if (!prev || prev[0] !== p[0] || prev[1] !== p[1]) pts.push(p);
    }
  }
  const a = graph.centre(from);
  const b = graph.centre(to);
  return measured(a && b ? trimLine(pts, a, graph.radius(from) + gap, b, graph.radius(to) + gap) : pts);
}

/** The point at `s` along the line. */
function pointAt(line: Line, s: number): Point {
  const at = Math.min(Math.max(s, 0), line.length);
  let lo = 0;
  let hi = line.dist.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (line.dist[mid]! <= at) lo = mid;
    else hi = mid;
  }
  const span = line.dist[hi]! - line.dist[lo]!;
  const t = span > 0 ? (at - line.dist[lo]!) / span : 0;
  const a = line.pts[lo]!;
  const b = line.pts[hi]!;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** The stretch of the line between two distances, its turns included. */
function stretch(line: Line, from: number, to: number): Point[] {
  const out = [pointAt(line, from)];
  for (let i = 0; i < line.pts.length; i++) if (line.dist[i]! > from && line.dist[i]! < to) out.push(line.pts[i]!);
  out.push(pointAt(line, to));
  return out;
}

const fmt = (n: number) => Math.round(n * 100) / 100;
/** Widths and opacities, which a far zoom makes small. */
const fine = (n: number) => Math.round(n * 1000) / 1000;
const pathOf = (pts: readonly Point[]) => `M ${pts.map((p) => `${fmt(p[0])} ${fmt(p[1])}`).join(' L ')}`;

/** Glints in flight at once on one pair, and on the whole canvas. */
const PER_PAIR = 8;
const MAX_GLINTS = 40;
/** How long, for those who ask for less motion, a message keeps its branches lit. */
const MESSAGE_HOLD_MS = 3200;
const FRAME_MS = 1000 / 62;
const SVG = 'http://www.w3.org/2000/svg';

type Glint = {
  /** Milliseconds before it leaves (the second glint of a message). */
  wait: number;
  /** Graph units travelled. */
  s: number;
  /** The last glint of its volley opens the receiver's ring. */
  last: boolean;
  arrivedAt: number | null;
  trace: SVGPathElement;
  glint: SVGPathElement;
  gradient: SVGLinearGradientElement;
};

type Pair = {
  from: string;
  to: string;
  /** The nodes on screen that stand for the two agents, when both are shown. */
  fromNode: string | null;
  toNode: string | null;
  route: BeamRoute | null;
  key: string;
  glints: Glint[];
  delegated: boolean;
  /** Reduced motion: until when a message keeps the branches lit. */
  messageUntil: number;
  /** When a delegation sends its next glint. */
  nextAt: number;
};

type Ring = { node: string; born: number; el: SVGCircleElement };

export function beamLayer(layer: SVGGElement, graph: BeamGraph) {
  const doc = layer.ownerDocument;
  const make = <K extends keyof SVGElementTagNameMap>(tag: K, parent: Element, cls?: string): SVGElementTagNameMap[K] => {
    const el = doc.createElementNS(SVG, tag) as SVGElementTagNameMap[K];
    if (cls) el.setAttribute('class', cls);
    parent.appendChild(el);
    return el;
  };
  const uid = `beam-${Math.random().toString(36).slice(2, 8)}`;
  const defs = make('defs', layer);
  // Traces under the glints, rings above both.
  const traces = make('g', layer, 'beam-traces');
  const glints = make('g', layer, 'beam-glints');
  const ringGroup = make('g', layer, 'beam-rings');

  const pairs = new Map<string, Pair>();
  const rings: Ring[] = [];
  const lit = new Set<SVGPathElement>();
  let glintCount = 0;
  let serial = 0;
  let raf = 0;
  let last = 0;
  let lastPaint = 0;
  let shadow = '';
  let staticTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const motion = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const still = () => !!motion?.matches;
  const dark = () => !!layer.closest('.dark');

  function dropGlint(g: Glint) {
    g.trace.remove();
    g.glint.remove();
    g.gradient.remove();
    glintCount -= 1;
  }

  function routePair(pair: Pair) {
    const from = graph.shownAs(pair.from);
    const to = graph.shownAs(pair.to);
    const route = from && to ? beamRoute(from, to, graph.links()) : null;
    const key = !route ? '' : route.kind === 'tree' ? routeKey(route.steps) : `${route.kind}:${from}>${to}`;
    if (key !== pair.key) {
      // The tree changed under the glints: they would jump, so they go.
      for (const g of pair.glints) dropGlint(g);
      pair.glints = [];
    }
    pair.fromNode = from;
    pair.toNode = to;
    pair.route = route;
    pair.key = key;
  }

  function pairOf(from: string, to: string): Pair {
    const key = `${from}→${to}`;
    let pair = pairs.get(key);
    if (!pair) {
      pair = { from, to, fromNode: null, toNode: null, route: null, key: '', glints: [], delegated: false, messageUntil: 0, nextAt: 0 };
      routePair(pair);
      pairs.set(key, pair);
    }
    return pair;
  }

  function send(pair: Pair, kind: 'message' | 'delegation') {
    for (const { delayMs, last: lastOne } of volley(kind)) {
      if (pair.glints.length >= PER_PAIR || glintCount >= MAX_GLINTS) return;
      const gradient = make('linearGradient', defs);
      gradient.id = `${uid}-${serial++}`;
      gradient.setAttribute('gradientUnits', 'userSpaceOnUse');
      for (const [offset, cls] of [['0', 'beam-stop-tail'], ['0.7', 'beam-stop-mid'], ['1', 'beam-stop-front']] as const) {
        make('stop', gradient, cls).setAttribute('offset', offset);
      }
      const trace = make('path', traces, 'beam-trace');
      const glint = make('path', glints, 'beam-glint');
      glint.setAttribute('stroke', `url(#${gradient.id})`);
      pair.glints.push({ wait: delayMs, s: 0, last: lastOne, arrivedAt: null, trace, glint, gradient });
      glintCount += 1;
    }
  }

  function ring(node: string, now: number) {
    rings.push({ node, born: now, el: make('circle', ringGroup, 'beam-ring') });
  }

  function layPair(pair: Pair, gap: number): Line | null {
    const route = pair.route;
    if (!route || route.kind === 'here' || !pair.fromNode || !pair.toNode) return null;
    if (route.kind === 'tree') return layTree(route.steps, pair.fromNode, pair.toNode, gap, graph);
    const a = graph.centre(pair.fromNode);
    const b = graph.centre(pair.toNode);
    return a && b ? measured(directArc(a, b, graph.radius(pair.fromNode) + gap, graph.radius(pair.toNode) + gap)) : null;
  }

  type Metrics = ReturnType<typeof glintMetrics>;

  /** Moves one glint by `dt` seconds and draws it with its trace; false once it has faded. */
  function paintGlint(g: Glint, pair: Pair, line: Line | null, now: number, dt: number, m: Metrics, isDark: boolean): boolean {
    if (!line) { dropGlint(g); return false; }
    let run = dt;
    if (g.wait > 0) {
      const wait = g.wait / 1000;
      if (wait >= dt) { g.wait -= dt * 1000; return true; }
      run = dt - wait;
      g.wait = 0;
    }
    g.s += m.speed * run;
    const total = line.length;
    if (g.s >= total && g.arrivedAt === null) {
      g.arrivedAt = now;
      if (g.last && pair.toNode) ring(pair.toNode, now);
    }
    const since = g.arrivedAt === null ? -1 : now - g.arrivedAt;
    if (since >= BEAM.traceFadeMs) { dropGlint(g); return false; }
    const head = Math.min(total, g.s);
    g.trace.setAttribute('d', head > 0 ? pathOf(stretch(line, 0, head)) : '');
    g.trace.setAttribute('stroke-width', String(fine(m.traceWidth)));
    g.trace.setAttribute('stroke-opacity', String(fine(traceAlpha(since, isDark))));
    const tail = Math.max(0, g.s - m.length);
    // Past the end the glint runs into the disc's edge and shrinks to nothing, as in the prototype.
    if (g.s < total + m.length && head - tail > 0.05 * m.unit) {
      const back = pointAt(line, tail);
      const front = pointAt(line, head);
      g.gradient.setAttribute('x1', String(fmt(back[0])));
      g.gradient.setAttribute('y1', String(fmt(back[1])));
      g.gradient.setAttribute('x2', String(fmt(front[0])));
      g.gradient.setAttribute('y2', String(fmt(front[1])));
      g.glint.setAttribute('d', pathOf(stretch(line, tail, head)));
      g.glint.setAttribute('stroke-width', String(fine(m.width)));
    } else {
      g.glint.setAttribute('d', '');
    }
    return true;
  }

  function paintRing(r: Ring, now: number, m: Metrics, isDark: boolean): boolean {
    const look = ringAt((now - r.born) / BEAM.ringMs, isDark);
    const centre = look ? graph.centre(r.node) : null;
    if (!look || !centre) { r.el.remove(); return false; }
    r.el.setAttribute('cx', String(fmt(centre[0])));
    r.el.setAttribute('cy', String(fmt(centre[1])));
    r.el.setAttribute('r', String(fmt(graph.radius(r.node) + look.gap * m.unit)));
    r.el.setAttribute('stroke-width', String(fine(look.width * m.unit)));
    r.el.setAttribute('stroke-opacity', String(fine(look.alpha)));
    return true;
  }

  function setLit(next: Set<SVGPathElement>) {
    for (const el of lit) if (!next.has(el)) el.classList.remove('beam-lit');
    for (const el of next) if (!lit.has(el)) el.classList.add('beam-lit');
    lit.clear();
    for (const el of next) lit.add(el);
  }

  function step(now: number) {
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
    last = now;
    const m = glintMetrics(graph.zoom());
    const isDark = dark();
    const blur = `${fine(m.shadow)}px`;
    if (blur !== shadow) { shadow = blur; layer.style.setProperty('--beam-shadow', blur); }
    for (const [key, pair] of pairs) {
      if (pair.route?.kind === 'here') {
        // Both agents behind one node: no way to travel, its ring opens at the delegation's pace.
        if (pair.delegated && now >= pair.nextAt && pair.toNode) {
          ring(pair.toNode, now);
          pair.nextAt = now + BEAM.delegationGapMs;
        }
        if (!pair.delegated) pairs.delete(key);
        continue;
      }
      const line = layPair(pair, m.rimGap);
      if (line && pair.delegated && now >= pair.nextAt) {
        send(pair, 'delegation');
        pair.nextAt = now + BEAM.delegationGapMs;
      }
      pair.glints = pair.glints.filter((g) => paintGlint(g, pair, line, now, dt, m, isDark));
      if (!pair.glints.length && !pair.delegated) pairs.delete(key);
    }
    for (let i = rings.length - 1; i >= 0; i--) if (!paintRing(rings[i]!, now, m, isDark)) rings.splice(i, 1);
  }

  /** Something moves or fades: a delegation whose agents are off the canvas waits without a loop. */
  const busy = () => rings.length > 0
    || [...pairs.values()].some((pair) => pair.glints.length > 0 || (pair.delegated && pair.route !== null));

  function frame(now: number) {
    raf = 0;
    if (disposed || still() || doc.hidden || graph.gesturing() || !busy()) return;
    if (now - lastPaint >= FRAME_MS - 1) {
      lastPaint = now;
      step(now);
    }
    if (busy()) raf = requestAnimationFrame(frame);
  }

  function wake() {
    if (disposed) return;
    if (still()) { paintStill(); return; }
    if (raf || doc.hidden || graph.gesturing() || !busy()) return;
    // A pause (hidden tab, gesture) is not time the glints travelled.
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }

  /** Reduced motion: the branches between agents that talk light faintly, and nothing travels. */
  function paintStill() {
    if (staticTimer) { clearTimeout(staticTimer); staticTimer = null; }
    for (const pair of pairs.values()) for (const g of pair.glints) dropGlint(g);
    for (const r of rings) r.el.remove();
    rings.length = 0;
    const now = performance.now();
    const next = new Set<SVGPathElement>();
    let wakeAt = Infinity;
    for (const [key, pair] of pairs) {
      pair.glints = [];
      if (!pair.route || !(pair.delegated || now < pair.messageUntil)) { pairs.delete(key); continue; }
      if (!pair.delegated) wakeAt = Math.min(wakeAt, pair.messageUntil);
      if (pair.route.kind !== 'tree') continue;
      for (const s of pair.route.steps) {
        const el = graph.linkElement(s.link);
        if (el) next.add(el);
      }
    }
    setLit(next);
    if (wakeAt < Infinity) staticTimer = setTimeout(paintStill, Math.max(50, wakeAt - now + 20));
  }

  /** The delegations under way, sender → receiver; any pair not listed stops once its glints land. */
  function setDelegations(list: readonly { from: string; to: string }[]) {
    const now = performance.now();
    const wanted = new Set<string>();
    for (const { from, to } of list) {
      if (!from || !to || from === to) continue;
      const pair = pairOf(from, to);
      wanted.add(`${from}→${to}`);
      if (!pair.delegated) { pair.delegated = true; pair.nextAt = now; }
    }
    for (const [key, pair] of pairs) if (!wanted.has(key)) pair.delegated = false;
    wake();
  }

  /** A message just went from one agent to another: its two glints leave at once. */
  function message(from: string, to: string) {
    if (!from || !to || from === to) return;
    const now = performance.now();
    const pair = pairOf(from, to);
    // The pair may have been laid out before the agents were on the canvas.
    if (!pair.route) routePair(pair);
    // An agent off the canvas (a system sender, another account's agent): nothing to draw, nothing kept.
    if (!pair.route) {
      if (!pair.delegated) pairs.delete(`${from}→${to}`);
      return;
    }
    pair.messageUntil = Math.max(pair.messageUntil, now + MESSAGE_HOLD_MS);
    if (!still()) {
      if (pair.route.kind === 'here') { if (pair.toNode) ring(pair.toNode, now); }
      else send(pair, 'message');
    }
    wake();
  }

  /** The graph was redrawn (fold, reload, style): routes are worked out again. */
  function refresh() {
    for (const pair of pairs.values()) routePair(pair);
    // A redraw rebuilt the link elements: whatever was lit is lit again on the new ones.
    for (const el of lit) el.classList.remove('beam-lit');
    lit.clear();
    if (still()) paintStill();
    else wake();
  }

  const onVisible = () => wake();
  doc.addEventListener('visibilitychange', onVisible);
  const onMotion = () => { if (still()) paintStill(); else { setLit(new Set()); wake(); } };
  motion?.addEventListener?.('change', onMotion);
  const host = layer.ownerSVGElement;
  const watchGesture = host && typeof MutationObserver !== 'undefined'
    ? new MutationObserver(() => { if (!graph.gesturing()) wake(); })
    : null;
  if (host) watchGesture?.observe(host, { attributes: true, attributeFilter: ['class'] });

  function dispose() {
    disposed = true;
    if (raf) cancelAnimationFrame(raf);
    if (staticTimer) clearTimeout(staticTimer);
    doc.removeEventListener('visibilitychange', onVisible);
    motion?.removeEventListener?.('change', onMotion);
    watchGesture?.disconnect();
    setLit(new Set());
    layer.replaceChildren();
  }

  return { setDelegations, message, refresh, dispose };
}

/**
 * The look, in the theme's primary colour. The glint runs from transparent,
 * through the colour, to its front: a warm near-white on a dark page, where it
 * also casts a soft light (`--beam-shadow`, the prototype's 6 px blur turned
 * into graph units), the full colour on a light page, where white would vanish.
 * Reduced motion lights the links themselves, at the branches' width and a
 * little stronger than they rest.
 */
export const BEAM_CSS = `
  #beams { pointer-events: none; }
  .beam-trace { fill: none; stroke: hsl(var(--primary)); }
  .beam-glint { fill: none; stroke-linecap: round; }
  .dark .beam-glint { filter: drop-shadow(0 0 var(--beam-shadow, 6px) hsl(var(--primary) / .6)); }
  .beam-ring { fill: none; stroke: hsl(var(--primary)); }
  .beam-stop-tail { stop-color: hsl(var(--primary)); stop-opacity: 0; }
  .beam-stop-mid { stop-color: hsl(var(--primary)); stop-opacity: .85; }
  .beam-stop-front { stop-color: hsl(var(--primary)); stop-opacity: 1; }
  .dark .beam-stop-mid { stop-opacity: .75; }
  .dark .beam-stop-front { stop-color: rgb(255 236 220); stop-opacity: .95; }
  :is(.link, .link-shared).beam-lit { stroke-width: 1.5; }
  :is(.link, .link-shared).beam-lit:not([data-tone='workspace']) { stroke: hsl(var(--primary) / .58); }
  /* As specific as the light theme's workspace tone, and written after it: it wins in both themes. */
  :root :is(.link, .link-shared)[data-tone='workspace'].beam-lit { stroke-opacity: .92; }
`;
