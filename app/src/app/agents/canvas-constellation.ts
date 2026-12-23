import * as d3 from 'd3';
import type { GraphFace } from '@/lib/graph-face';
import type { AgentLook } from '@/components/mascot/agent-look';
import { appendRoleSvg, resolveRole, roleIconSvg } from '@/lib/roles';
import { leadsItsProject, nodeCaption, nodeInitials, nodeName, truncate } from '@/lib/graph-labels';
import { t as i18n } from '@/lib/i18n';
import { framesOf, layoutForest, type LayoutLink, type LayoutOptions } from '@/lib/graph-layout';
import { mutedColor, type LinkTone } from '@/lib/workspace-halo';
import { elbowBars, elbowDrawing, elbowPoints, type ElbowNode, type ElbowPiece, type Point } from './canvas-elbow-links';
import { CAPTION_CHAR, DESKTOP_DENSITY, nodeGeometry, type CanvasDensity } from './canvas-density';

export type Node = {
  id: string;
  kind: string;
  status: string;
  lastAction: string;
  isMain: boolean;
  spawnedBy: string | null;
  model: string;
  tokIn: number;
  tokOut: number;
  cost: number;
  spawnedAt: number;
  events: number;
  tools: string[];
  log: { t: string; type: string; msg: string }[];
  active: boolean;
  live?: boolean;
  /** The display name the user gave the agent, null when it only has its identifier (`id`). */
  displayName?: string | null;
  project?: string | null;
  /** Color / glyph / workspace derived from the project meta. Pre-mixed
   *  here rather than at render time so we can filter by workspace in O(n)
   *  without touching the project→meta mapping on every tick. */
  projectColor?: string | null;
  projectIcon?: string | null;
  workspace?: string | null;
  /** Agent visual identity. When set, takes priority over the project
   *  values (stroke color + center glyph). */
  agentColor?: string | null;
  agentEmoji?: string | null;
  agentIconUrl?: string | null;
  /** The agent's head, resolved like `AgentAvatar` (picked mode first). Absent on a pole. */
  face?: GraphFace;
  x?: number;
  y?: number;
  fx?: number | null;
  fy?: number | null;
  /** Soft anchor target — where the layoutStar() wants this node.
   *  The forceX/forceY anchor force pulls each node toward (tx,ty),
   *  giving a spring-mass feel: drag a node and its neighbours wobble
   *  via the link force, then everyone settles back. */
  tx?: number;
  ty?: number;
  /** Branch id (= the cluster's lead id, or '_main', or self for an
   *  orphan). Used by the `branchRepel` force to repel ONLY nodes from
   *  different branches → clusters repel one another and don't cross,
   *  without stiffening the inside of a cluster. */
  branch?: string;
  /** Link rest length to its parent, from the seed layout. */
  rest?: number | null;
  /** Explicit manager (config `reports_to`), null when on the default. */
  reportsTo?: string | null;
  /** Slug of the pole this agent leads. */
  hubOf?: string | null;
  /** Set on the grouping node of a pole that has no lead agent. */
  pole?: { slug: string; name: string } | null;
  /** The workspace's own logo, on its grouping node or on the agent that leads it. */
  workspaceLogo?: string | null;
  /** Set on the grouping node of a project that has no lead agent: its agents hang from it. */
  projectGroup?: { slug: string; name: string } | null;
  /** Agents hidden under this node while it is folded (0 when open). */
  hiddenBelow?: number;
  /** Place the layout computed, before any offset the user dragged in. */
  seedX?: number;
  seedY?: number;
};

export type GraphLink = { source: string | Node; target: string | Node };
export const nodeId = (endpoint: string | Node): string => typeof endpoint === 'string' ? endpoint : endpoint.id;

/** Text inside a node: its emoji, or the initials of its caption when it
 *  has no picture — never a word, which overflowed the disc. */
function centreText(d: Node): string {
  // A grouping node with a logo shows it instead of its initials.
  if (nodeIconUrl(d) || d.face?.look || (d.pole && d.workspaceLogo)) return '';
  if (d.pole) return nodeInitials(d);
  if (d.face) return d.face.glyph || nodeInitials(d);
  return d.projectIcon || d.agentEmoji || nodeInitials(d);
}

/** Initials take the agent's or the project's colour; an emoji keeps its own. */
function centreFill(d: Node): string | null {
  if (d.face) return d.face.iconUrl || d.face.look || d.face.glyph ? null : d.agentColor || d.projectColor || null;
  if (nodeIconUrl(d) || d.projectIcon || d.agentEmoji) return null;
  return d.agentColor || d.projectColor || null;
}

/** Icon URL to display at the center of a node, if any: the agent's
 *  icon_url takes priority, otherwise the project icon — ONLY if it's an
 *  http(s) URL. Returns null if the icon is text (emoji/initials) or absent,
 *  in which case the node's center renders text. Avoids showing the raw URL. */
function nodeIconUrl(d: { agentIconUrl?: string | null; projectIcon?: string | null; face?: GraphFace }): string | null {
  if (d.face) return d.face.iconUrl;
  const c = d.agentIconUrl || d.projectIcon;
  // http(s) OR a relative path served by TIMON (uploaded icon `/api/uploads/...`).
  return c && (c.startsWith('http://') || c.startsWith('https://') || c.startsWith('/')) ? c : null;
}

/** Radius of a node's disc (`circle.node-core`) in the node's own space, which the density scales. */
function nodeRadius(d: { isMain: boolean }): number {
  return nodeGeometry(d.isMain).core;
}

/** A node's mascot, as the D3 join hands it to React. */
export type GraphMascot = { id: string; el: HTMLElement; look: AgentLook; size: number };

function sameMascots(a: readonly GraphMascot[], b: readonly GraphMascot[]): boolean {
  return a.length === b.length && a.every((m, i) => {
    const o = b[i]!;
    return m.id === o.id && m.el === o.el && m.size === o.size && JSON.stringify(m.look) === JSON.stringify(o.look);
  });
}

const KIND_HUES: Record<string, string> = {
  research: '#9ec7ff',
  coder: '#a8e3a3',
  browser: '#ffd28b',
  filesystem: '#c8b8ff',
  planner: '#ffc18a',
  memory: '#f0a4d4',
  web: '#9fe0d4',
  shell: '#d6d6d6',
  calendar: '#ffd58a',
  mail: '#a3d8ff',
};

/** LEGACY glyph for NON-role kinds (browser/filesystem/web/…) that have
 *  no role equivalent. Real roles (coder/reviewer/…) are now rendered via
 *  the canonical lucide picto from `@/lib/roles` (roleIconSvg) — these role
 *  entries now only serve as a fallback. */
const KIND_GLYPH: Record<string, string> = {
  coder: '⚒',
  code: '⚒',
  research: '🔎',
  planner: '🗺',
  reviewer: '👁',
  review: '👁',
  merger: '⛙',
  merge: '⛙',
  browser: '🌐',
  filesystem: '📁',
  memory: '🧠',
  web: '🌐',
  shell: '$',
  calendar: '📅',
  mail: '✉',
  doc: '📖',
  chore: '🔧',
};

export function colorFor(k: string) {
  return KIND_HUES[k] || '#cccccc';
}

/**
 * Slightly-bowed ray from source to target — quadratic curve
 * whose control point is offset perpendicular to the segment by
 * ~14% of its length. Always bent to the "left" of the
 * source→target vector so every ray bows in the same rotational
 * direction around the hub for visual consistency.
 */
function ray(source: Node, target: Node, density: CanvasDensity, captionOf: (d: Node) => string): string {
  const { a, c, b } = rayCurve(source, target, density, captionOf);
  if (!c) return `M ${a[0]} ${a[1]} L ${b[0]} ${b[1]}`;
  return `M ${a[0]} ${a[1]} Q ${c[0]} ${c[1]} ${b[0]} ${b[1]}`;
}

/** The ray's ends and control point; no control point when the two nodes stand on each other. */
function rayCurve(source: Node, target: Node, density: CanvasDensity, captionOf: (d: Node) => string): { a: Point; c: Point | null; b: Point } {
  const sx = source.x ?? 0;
  const sy = source.y ?? 0;
  const tx = target.x ?? 0;
  const ty = target.y ?? 0;
  const dx = tx - sx;
  const dy = ty - sy;
  const len = Math.hypot(dx, dy);
  if (len < 1) return { a: [sx, sy], c: null, b: [tx, ty] };
  // ⚠ Layout safeguard: the curvature (excursion ≈ offset/2 at the
  // midpoint) must stay < layoutStar()'s sector `pad` margin, otherwise
  // a link can overflow into the neighboring sector and reintroduce
  // crossings. Do not increase this factor without widening `pad`
  // accordingly.
  const offset = len * 0.14;
  const nx = -dy / len;
  const ny = dx / len;
  const cx = (sx + tx) / 2 + nx * offset;
  const cy = (sy + ty) / 2 + ny * offset;
  return {
    a: trimmed(source, sx, sy, cx, cy, density, captionOf(source)),
    c: [cx, cy],
    b: trimmed(target, tx, ty, cx, cy, density, captionOf(target)),
  };
}

/** Steps a ray is cut into when something travels along it: enough for the bend to read as a curve. */
const RAY_SAMPLES = 18;

/** The ray as a polyline, from its source to its target. */
function rayPoints(source: Node, target: Node, density: CanvasDensity, captionOf: (d: Node) => string): Point[] {
  const { a, c, b } = rayCurve(source, target, density, captionOf);
  if (!c) return [a, b];
  const out: Point[] = [];
  for (let i = 0; i <= RAY_SAMPLES; i++) {
    const t = i / RAY_SAMPLES;
    const u = 1 - t;
    out.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]);
  }
  return out;
}

// A link stops at its node's disc, or past the caption when it arrives
// through it: nothing ever runs across a caption, so the text needs no
// rim — a rim in the page colour showed on a wallpaper.
function trimmed(d: Node, px: number, py: number, cx: number, cy: number, density: CanvasDensity, caption: string): Point {
  const vx = cx - px;
  const vy = cy - py;
  const vl = Math.hypot(vx, vy) || 1;
  const ux = vx / vl;
  const uy = vy / vl;
  const size = nodeGeometry(d.isMain, density.node);
  let t = size.ring + 3;
  // Also when zoomed out: the caption comes back on hover.
  if (caption && uy > 0) {
    // Caption box, below the disc (width estimated per character).
    const top = size.captionTop;
    const bottom = size.captionBottom + 3;
    const half = ([...caption].length * (d.isMain ? CAPTION_CHAR.main : CAPTION_CHAR.sub)) / 2 + 4;
    if (Math.abs((ux * top) / uy) < half) t = Math.max(t, Math.min(bottom / uy, half / Math.abs(ux || 1e-9)));
  }
  t = Math.min(t, vl);
  return [px + ux * t, py + uy * t];
}

export function constellationLayout(nodes: readonly Node[], links: readonly LayoutLink[], options: LayoutOptions) {
  const placed = layoutForest(nodes.map((n) => n.id), links, options);
  return { placed, frames: framesOf(placed) };
}

const SPHERE_R = 20;
/** One quarter turn of a meridian, in seconds: slow enough to read as idling. */
const SPHERE_QUARTER_S = 4;
/** Where each meridian stands on the globe, in degrees: apart, so the still globe shows three. */
const SPHERE_MERIDIANS = [15, 75, 135];

/**
 * The globe an empty workspace wears instead of a disc: a shaded ball, two
 * parallels and three meridians that turn. A meridian seen from the side is an
 * ellipse as wide as the cosine of its angle, so turning it is animating that
 * width (`sphere-spin`); still, each keeps the width of its own angle.
 */
function appendSphere(sphere: d3.Selection<SVGGElement, Node, SVGGElement, Node>) {
  const body = sphere.append('g').attr('class', 'sphere-body');
  body.append('circle').attr('class', 'sphere-fill').attr('r', SPHERE_R);
  body.append('circle').attr('r', SPHERE_R).attr('fill', 'url(#g-sphere-shade)');
  const grid = body.append('g').attr('transform', 'rotate(-18)');
  for (const y of [-10, 0, 10]) {
    const half = Math.sqrt(SPHERE_R * SPHERE_R - y * y);
    grid.append('ellipse').attr('class', 'sphere-line').attr('cy', y).attr('rx', half).attr('ry', half * 0.16);
  }
  for (const angle of SPHERE_MERIDIANS) {
    grid.append('ellipse')
      .attr('class', 'sphere-line sphere-meridian')
      .attr('rx', Math.abs(Math.cos((angle * Math.PI) / 180)) * SPHERE_R)
      .attr('ry', SPHERE_R)
      .style('animation-delay', `${(-(angle / 90) * SPHERE_QUARTER_S).toFixed(2)}s`);
  }
  body.append('circle').attr('r', SPHERE_R).attr('fill', 'url(#g-sphere-light)');
}

/**
 * An empty workspace reads as empty at a glance: no disc, no initials, a
 * greyed globe that turns and breathes. The core stays, transparent, as the
 * place to drop a project on. Still for those who ask the system for less motion.
 */
export const EMPTY_SPHERE_CSS = `
  g.node[data-empty] :is(.halo, .ring, .node-label) { display: none; }
  g.node[data-empty] .node-core { fill: transparent !important; }
  g.node[data-empty]:not(.lifted):not(:focus-visible) .node-core { stroke: none !important; }
  .empty-sphere .sphere-fill { fill: var(--sphere, hsl(var(--muted-foreground))); opacity: .8; }
  .empty-sphere .sphere-line { fill: none; stroke: hsl(0 0% 100% / .46); stroke-width: .9; }
  .empty-sphere .sphere-body { transform-box: fill-box; transform-origin: center; animation: sphere-breath 5s ease-in-out infinite; }
  .empty-sphere .sphere-meridian { animation: sphere-spin ${SPHERE_QUARTER_S}s cubic-bezier(.12, 0, .39, 0) infinite alternate; }
  @keyframes sphere-spin { from { rx: ${SPHERE_R}px; } to { rx: 0px; } }
  @keyframes sphere-breath { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.07); } }
  @media (prefers-reduced-motion: reduce) {
    .empty-sphere .sphere-body, .empty-sphere .sphere-meridian { animation: none; }
  }
`;

type GraphLayer = d3.Selection<SVGGElement, unknown, null, undefined>;
type SharedPiece = ElbowPiece<GraphLink>;

/** The colour itself is the stylesheet's (`.link[data-tone]`): it bends a workspace's colour to the theme, and follows a switch of theme alone. */
function paintTone(el: SVGElement, tone: LinkTone) {
  if (el.getAttribute('data-tone') !== tone.tone) el.setAttribute('data-tone', tone.tone);
  if (tone.tone === 'workspace') el.style.setProperty('--link-tint', tone.color || 'hsl(var(--primary))');
  else el.style.removeProperty('--link-tint');
}

/**
 * The tone of a stretch several links run along: theirs when they all agree,
 * otherwise the neutral bridge, since it belongs to none of them alone. It
 * does not depend on the order of the links.
 */
export function sharedTone(tones: readonly LinkTone[]): LinkTone {
  const [first] = tones;
  if (!first) return { tone: 'free' };
  const same = tones.every((tone) => tone.tone === first.tone
    && (tone.tone !== 'workspace' || first.tone !== 'workspace' || (tone.workspace === first.workspace && tone.color === first.color)));
  return same ? first : { tone: 'bridge' };
}
export type NodeSelection = d3.Selection<SVGGElement, Node, SVGGElement, unknown>;

/** The SVG joins own the paint, while the canvas binds its shared interactions. */
export function constellationRenderer({ gLinks, gFlows, gNodes, bindNodes, updateMascots, toggleNodeFold, density = () => DESKTOP_DENSITY }: {
  gLinks: GraphLayer;
  gFlows: GraphLayer;
  gNodes: GraphLayer;
  bindNodes: (nodes: NodeSelection) => void;
  updateMascots: (update: (previous: GraphMascot[]) => GraphMascot[]) => void;
  toggleNodeFold: (id: string) => void;
  /** Sizes for the stage's room, read at every draw and every frame. */
  density?: () => CanvasDensity;
}) {
  let tickLinks = gLinks.selectAll<SVGPathElement, GraphLink>('path.link');
  let tickNodes = gNodes.selectAll<SVGGElement, Node>('g.node');
  let flowOf = new Map<GraphLink, SVGPathElement>();
  let linkOf = new Map<GraphLink, SVGPathElement>();
  let toneOfLink = new Map<GraphLink, LinkTone>();
  let elbows = false;
  /** The org chart's bar per manager, worked out once per frame for whatever travels along the links. */
  let bars: Map<ElbowNode, number> | null = null;
  /** The caption each node shows, from the last draw: a link stops past the text actually drawn. */
  let captions = new Map<string, string>();
  const captionOf = (d: Node) => captions.get(d.id) ?? nodeCaption(d);
  /** How opaque each link stands under the workspace focus; a shared stretch takes the most opaque of its links. */
  let focusOf: ((link: GraphLink) => number) | null = null;
  const pieceOpacity = (piece: SharedPiece) => (focusOf ? Math.max(...piece.links.map(focusOf)) : 1);

  function drawGraph(
    viewNodes: Node[],
    viewLinks: GraphLink[],
    foldParents: ReadonlySet<string>,
    /** Characters a caption may show: one limit for all, or one per node. */
    captionLimit?: number | ((node: Node) => number | undefined),
    /** Slugs of the workspaces nobody is in: their grouping node is drawn as a globe. */
    emptyWorkspaces: ReadonlySet<string> = new Set(),
    /** How each link is coloured, from the workspaces of its ends. */
    toneOf: (link: GraphLink) => LinkTone = () => ({ tone: 'free' }),
    /** Right-angle connectors, as an org chart draws them, instead of bowed rays. */
    elbowLinks = false,
  ) {
    elbows = elbowLinks;
    bars = null;
    const dense = density();
    const limitOf = typeof captionLimit === 'function' ? captionLimit : () => captionLimit;
    captions = new Map(viewNodes.map((node) => [node.id, truncate(nodeCaption(node), node.isMain ? undefined : limitOf(node))]));
    const caption = (node: Node) => captions.get(node.id) ?? nodeCaption(node);
    const lk = gLinks
      .selectAll<SVGPathElement, GraphLink>('path.link')
      .data(
        viewLinks,
        (d) => nodeId(d.source) + '→' + nodeId(d.target),
      );
    lk.enter()
      .append('path')
      .attr('class', 'link')
      .attr('stroke-linecap', 'round')
      .attr('stroke-linejoin', 'round')
      .attr('fill', 'none');
    lk.exit().remove();
    toneOfLink = new Map();
    gLinks
      .selectAll<SVGPathElement, GraphLink>('path.link')
      .each(function (d) {
        const tone = toneOf(d);
        toneOfLink.set(d, tone);
        paintTone(this, tone);
      });

    const fl = gFlows
      .selectAll<SVGPathElement, GraphLink>('path.link-flow')
      .data(
        viewLinks,
        (d) => nodeId(d.source) + '→' + nodeId(d.target),
      );
    fl.enter().append('path').attr('class', 'link-flow').attr('fill', 'none');
    fl.exit().remove();

    const nd = gNodes.selectAll<SVGGElement, Node>('g.node').data(viewNodes, (d) => d.id);
    const ent = nd
      .enter()
      .append('g')
      .attr('class', (d) => 'node ' + (d.isMain ? 'main' : d.pole || d.projectGroup ? 'sub pole' : 'sub'))
      .attr('data-id', (d) => d.id)
      .style('cursor', 'pointer');
    bindNodes(ent);

    ent.append('circle').attr('class', 'pulse-ring');
    ent
      .append('circle')
      .attr('class', 'halo')
      .attr('r', (d) => (d.isMain ? 50 : 32))
      .attr('fill', (d) => (d.isMain ? 'url(#g-halo-salmon)' : 'url(#g-halo)'))
      .attr('opacity', (d) => (d.isMain ? 0.8 : 0.35));
    ent
      .append('circle')
      .attr('class', 'needs-action-halo')
      .attr('r', (d) => (d.isMain ? 50 : 32))
      .attr('fill', 'url(#g-halo-amber)')
      .attr('opacity', 0);
    ent
      .append('circle')
      .attr('class', 'ring')
      .attr('r', (d) => (d.isMain ? 34 : 22))
      .attr('fill', 'none')
      .attr('stroke', (d) => (d.isMain ? 'hsl(var(--primary) / 0.55)' : 'rgba(255,255,255,.08)'))
      .attr('stroke-width', (d) => (d.isMain ? 1.2 : 1));
    ent
      .filter((d) => d.isMain)
      .append('circle')
      .attr('class', 'ring2')
      .attr('r', 38)
      .attr('fill', 'none')
      .attr('stroke', 'hsl(var(--primary) / 0.22)')
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', '3 4');
    ent
      .append('circle')
      .attr('class', 'node-core')
      .attr('r', (d) => (d.isMain ? 30 : 20))
      .attr('fill', (d) => (d.isMain ? 'url(#g-main)' : 'url(#g-sub)'))
      // If a project color is set, it takes priority over the default
      // gray/salmon stroke → this is our main visual signal for "which
      // project does this node belong to".
      .attr('stroke', (d) => d.agentColor || d.projectColor || (d.isMain || d.pole ? 'hsl(var(--primary))' : '#2a2a2a'))
      .attr('stroke-width', (d) => ((d.agentColor || d.projectColor) ? 2 : (d.isMain ? 1.4 : 1)));
    ent
      .append('circle')
      .attr('class', 'liveness-dot')
      .attr('r', 4.5)
      .attr('cx', (d) => (d.isMain ? 22 : 15))
      .attr('cy', (d) => (d.isMain ? -22 : -15))
      .append('title');
    ent
      .append('text')
      .attr('class', (d) => 'node-label' + (d.isMain ? ' main' : ''))
      .attr('text-anchor', 'middle')
      .attr('dy', '0.36em')
      // Node center = project logo/emoji, else the caption's initials.
      // A URL icon is drawn by the clipped <image> added right after.
      .text(centreText)
      .style('fill', centreFill);

    // Image icon (project logo or agent icon_url when it's a URL):
    // <image> clipped to a circle, above the node-core, under the badges.
    // Fixes the display bug where an icon URL was shown as text instead
    // of the image. preserveAspectRatio "slice" → the image covers the
    // disc (cropped), pointer-events none so it doesn't interfere with
    // dragging.
    ent
      .filter((d) => !!nodeIconUrl(d))
      .append('image')
      .attr('href', (d) => nodeIconUrl(d) as string)
      .attr('x', (d) => (d.isMain ? -30 : -20))
      .attr('y', (d) => (d.isMain ? -30 : -20))
      .attr('width', (d) => (d.isMain ? 60 : 40))
      .attr('height', (d) => (d.isMain ? 60 : 40))
      .attr('preserveAspectRatio', 'xMidYMid slice')
      .attr('clip-path', (d) => (d.isMain ? 'url(#clip-node-main)' : 'url(#clip-node-sub)'))
      .attr('pointer-events', 'none');

    // Bottom-right role badge: small circle with the business glyph
    // (coder ⚒, planner 🗺, etc.). Shown for any sub-agent whose kind has
    // a defined glyph. Badge color = kind color (KIND_HUES) to stay
    // legible even when the node is colored by the project.
    ent
      // Orchestrators go without: every folded node is one, the badge told
      // nothing apart. Roles keep it next to their full name.
      .filter((d) => !d.isMain && !leadsItsProject(d) && (!!resolveRole(d.kind) || !!KIND_GLYPH[d.kind]))
      .append('g')
      .attr('class', 'role-badge')
      .attr('transform', 'translate(15, 15)')
      .call((g) => {
        g.append('circle')
          .attr('r', 8)
          // Canonical role colour (lib/roles) when the kind is a real role;
          // legacy KIND_HUES for non-role kinds (browser/fs/…).
          .attr('fill', (d) => resolveRole(d.kind)?.color ?? colorFor(d.kind))
          .attr('stroke', 'hsl(var(--background))')
          .attr('stroke-width', 1.5);
        // Role kinds → the exact lucide picto from the single source of truth.
        g.filter((d) => !!resolveRole(d.kind))
          .append('g')
          .attr('transform', 'translate(-5.5, -5.5) scale(0.46)')
          .attr('fill', 'none')
          .attr('stroke', '#fff')
          .attr('stroke-width', 2.5)
          .attr('stroke-linecap', 'round')
          .attr('stroke-linejoin', 'round')
          .each(function (d) { appendRoleSvg(this, roleIconSvg(d.kind)); });
        // Non-role kinds → keep the legacy glyph (no lucide equivalent).
        g.filter((d) => !resolveRole(d.kind))
          .append('text')
          .attr('text-anchor', 'middle')
          .attr('dy', '0.34em')
          .attr('font-size', 8)
          .attr('fill', '#111')
          .text((d) => KIND_GLYPH[d.kind] ?? '');
      });
    // ⚠ top-left badge — only visible in needs_action state via CSS.
    ent
      .append('text')
      .attr('class', 'needs-action-badge')
      .attr('x', (d) => (d.isMain ? -26 : -17))
      .attr('y', (d) => (d.isMain ? -26 : -17))
      .attr('text-anchor', 'middle')
      .attr('font-size', (d) => (d.isMain ? 14 : 11))
      .text('⚠');

    // One caption per node; the full name and the project are in the tooltip.
    ent
      .append('text')
      .attr('class', (d) => 'node-sub' + (d.isMain ? ' main' : ''))
      .attr('text-anchor', 'middle')
      .text(caption);

    nd.exit().remove();
    // Nodes already on screen follow a reload too (a pole renamed, an
    // agent that became a pole lead or stopped being one).
    nd.attr('class', (d) => 'node ' + (d.isMain ? 'main' : d.pole || d.projectGroup ? 'sub pole' : 'sub'));
    nd.select<SVGCircleElement>('circle.node-core')
      .attr('stroke', (d) => d.agentColor || d.projectColor || (d.isMain || d.pole ? 'hsl(var(--primary))' : '#2a2a2a'))
      .attr('stroke-width', (d) => ((d.agentColor || d.projectColor) ? 2 : (d.isMain ? 1.4 : 1)));
    nd.select<SVGTextElement>('text.node-sub').text(caption);
    // The node's drawing is scaled by the density (cf. tick); its caption is
    // scaled back, so the text keeps its size and stands under the smaller disc.
    gNodes.selectAll<SVGGElement, Node>('g.node').select<SVGTextElement>('text.node-sub')
      .attr('transform', dense.node === 1 ? null : `scale(${1 / dense.node})`)
      .attr('dy', (d) => nodeGeometry(d.isMain, dense.node).captionBaseline);
    nd.select<SVGTextElement>('text.node-label').text(centreText).style('fill', centreFill);
    // The name a screen reader says follows too: the host only names a node when it enters.
    nd.attr('aria-label', (d) => nodeName(d));
    // The mascot of a node whose head is one: a box over the disc, under the
    // badges, that React fills through a portal (the graph is D3, the
    // mascot is a component, and a plugin may replace it).
    gNodes
      .selectAll<SVGGElement, Node>('g.node')
      .selectAll<SVGForeignObjectElement, Node>('foreignObject.node-mascot')
      .data((d) => (d.face?.look ? [d] : []), (d) => d.id)
      .join((enter) => {
        const fo = enter.insert('foreignObject', 'text.node-label').attr('class', 'node-mascot').attr('pointer-events', 'none');
        fo.append('xhtml:div').attr('style', 'width:100%;height:100%;display:grid;place-items:center');
        return fo;
      })
      .attr('x', (d) => -nodeRadius(d))
      .attr('y', (d) => -nodeRadius(d))
      .attr('width', (d) => nodeRadius(d) * 2)
      .attr('height', (d) => nodeRadius(d) * 2);
    // A mascot's node drops its disc, halo and static rings (see the
    // `data-head` rules below); the core stays, transparent, as the hit area.
    gNodes.selectAll<SVGGElement, Node>('g.node').attr('data-head', (d) => (d.face?.look ? 'mascot' : null));
    const mascots: GraphMascot[] = [];
    gNodes.selectAll<SVGForeignObjectElement, Node>('foreignObject.node-mascot').each(function (d) {
      const el = this.firstElementChild;
      if (el instanceof HTMLElement && d.face?.look) mascots.push({ id: d.id, el, look: d.face.look, size: nodeRadius(d) * 2 });
    });
    updateMascots((prev) => (sameMascots(prev, mascots) ? prev : mascots));
    // A workspace's logo: the whole disc of its grouping node, a badge at the
    // bottom left of its lead's, whose own face stays.
    gNodes
      .selectAll<SVGGElement, Node>('g.node')
      .selectAll<SVGImageElement, Node>('image.workspace-logo')
      .data((d) => (d.workspaceLogo ? [d] : []), (d) => d.id)
      .join((enter) => enter
        // Under the liveness dot when it fills the disc, over the head when it is a badge.
        .insert('image', function (d) {
          return d.pole ? (this as unknown as Element).querySelector('circle.liveness-dot') : null;
        })
        .attr('class', 'workspace-logo')
        .attr('preserveAspectRatio', 'xMidYMid slice')
        .attr('pointer-events', 'none')
        .style('clip-path', 'circle(50%)'))
      .attr('href', (d) => d.workspaceLogo as string)
      .each(function (d) {
        const radius = d.pole ? nodeRadius(d) : d.isMain ? 11 : 8;
        const corner = d.pole ? 0 : nodeRadius(d) * 0.75;
        this.setAttribute('x', String(-corner - radius));
        this.setAttribute('y', String(corner - radius));
        this.setAttribute('width', String(radius * 2));
        this.setAttribute('height', String(radius * 2));
      });
    const isEmpty = (d: Node) => !!d.pole && !d.workspaceLogo && emptyWorkspaces.has(d.pole.slug);
    gNodes
      .selectAll<SVGGElement, Node>('g.node')
      .attr('data-empty', (d) => (isEmpty(d) ? '' : null))
      // The workspace's colour with most of it taken out; a workspace without one is a neutral of the theme.
      .style('--sphere', (d) => (isEmpty(d) ? mutedColor(d.projectColor) : null))
      .selectAll<SVGGElement, Node>('g.empty-sphere')
      .data((d) => (isEmpty(d) ? [d] : []), (d) => d.id)
      .join((enter) => enter.insert('g', 'text.node-label').attr('class', 'empty-sphere').attr('pointer-events', 'none').call(appendSphere));
    // Fold badge on every node with sub-agents: folded it counts the agents
    // it hides, open it folds them back; a click flips it either way.
    // It swallows the mousedown so a click on it never starts a drag.
    const badgeLabel = (d: Node) => (d.hiddenBelow ? '+' + d.hiddenBelow : '−');
    const badgeWidth = (d: Node) => 12 + 6 * badgeLabel(d).length;
    const badge = gNodes
      .selectAll<SVGGElement, Node>('g.node')
      .selectAll<SVGGElement, Node>('g.fold-badge')
      .data((d) => (foldParents.has(d.id) ? [d] : []), (d) => d.id)
      .join((enter) => {
        const g = enter.append('g').attr('class', 'fold-badge');
        g.append('title');
        g.append('rect').attr('rx', 8).attr('height', 16).attr('y', -8);
        g.append('text').attr('text-anchor', 'middle').attr('dy', '0.35em');
        g.on('mousedown', (e) => e.stopPropagation())
          .on('click', (e, d) => {
            e.stopPropagation();
            toggleNodeFold(d.id);
          });
        return g;
      });
    const badgeScale = dense.badge / dense.node;
    badge.attr('transform', (d) => {
      const corner = nodeGeometry(d.isMain).core;
      return `translate(${corner}, ${-corner})` + (badgeScale === 1 ? '' : ` scale(${badgeScale})`);
    });
    badge.classed('open', (d) => !d.hiddenBelow);
    badge.select('title').text((d) =>
      d.hiddenBelow ? i18n('agentsPage.foldBadge', { count: d.hiddenBelow }) : i18n('agentsPage.foldBadgeCollapse'),
    );
    badge.select('text').text(badgeLabel);
    badge.select('rect')
      .attr('width', badgeWidth)
      .attr('x', (d) => -badgeWidth(d) / 2);
    // The tick reuses these instead of querying the DOM on every frame.
    tickLinks = gLinks.selectAll<SVGPathElement, GraphLink>('path.link');
    tickNodes = gNodes.selectAll<SVGGElement, Node>('g.node');
    // Butt ends on right angles: where two stretches meet, a round cap would paint over the other one.
    tickLinks.attr('stroke-linecap', elbows ? 'butt' : 'round');
    linkOf = new Map();
    tickLinks.each(function (d: GraphLink) { linkOf.set(d, this); });
    flowOf = new Map();
    gFlows.selectAll<SVGPathElement, GraphLink>('path.link-flow').each(function (d: GraphLink) { flowOf.set(d, this); });
    if (!elbows) drawShared([]);
  }

  function tick() {
    bars = null;
    // The org chart is drawn stretch by stretch, across all the links, so a stretch shared by siblings is painted once.
    const dense = density();
    const drawing = elbows ? elbowDrawing(tickLinks.data() as (GraphLink & { source: Node; target: Node })[], (node) => node.id, dense.node) : null;
    // One path per link, shared by the link and its flow overlay.
    tickLinks.each(function (d: GraphLink) {
      const path = drawing ? drawing.own.get(d as GraphLink & { source: Node; target: Node }) ?? '' : ray(d.source as Node, d.target as Node, dense, captionOf);
      this.setAttribute('d', path);
      flowOf.get(d)?.setAttribute('d', path);
    });
    if (drawing) drawShared(drawing.shared);
    const scale = dense.node === 1 ? '' : ` scale(${dense.node})`;
    tickNodes.attr('transform', (d) => `translate(${d.x},${d.y})${scale}`);
  }

  /** The stretches several links run along, each with its flow overlay, joined by key so they persist across frames. */
  function drawShared(pieces: SharedPiece[]) {
    if (!pieces.length && gLinks.select('path.link-shared').empty() && gFlows.select('path.link-flow-shared').empty()) return;
    gLinks
      .selectAll<SVGPathElement, SharedPiece>('path.link-shared')
      .data(pieces, (p) => p.key)
      .join((enter) => enter.append('path')
        .attr('class', 'link-shared')
        .attr('fill', 'none')
        .attr('stroke-linecap', 'butt')
        .attr('stroke-linejoin', 'round')
        .style('opacity', (p) => pieceOpacity(p)))
      .attr('d', (p) => p.d)
      .each(function (p) { paintTone(this, sharedTone(p.links.map((link) => toneOfLink.get(link) ?? { tone: 'free' }))); });
    gFlows
      .selectAll<SVGPathElement, SharedPiece>('path.link-flow-shared')
      .data(pieces, (p) => p.key)
      .join((enter) => enter.append('path').attr('class', 'link-flow-shared').attr('fill', 'none'))
      .attr('d', (p) => p.d);
    mirrorStates();
  }

  /**
   * A shared stretch is lit when any link along it is: `.active` on the
   * link, `.on` on its flow overlay. Read from the links' own elements, so
   * whatever lights a link lights the stretches it runs along.
   */
  function mirrorStates() {
    gLinks.selectAll<SVGPathElement, SharedPiece>('path.link-shared').each(function (p) {
      const active = p.links.some((link) => linkOf.get(link)?.classList.contains('active'));
      if (this.classList.contains('active') !== active) this.classList.toggle('active', active);
    });
    gFlows.selectAll<SVGPathElement, SharedPiece>('path.link-flow-shared').each(function (p) {
      const on = p.links.some((link) => flowOf.get(link)?.classList.contains('on'));
      if (this.classList.contains('on') !== on) this.classList.toggle('on', on);
    });
  }

  const watchStates = typeof MutationObserver === 'undefined' ? null : new MutationObserver((records) => {
    if (records.some((r) => r.target instanceof Element && (r.target.classList.contains('link') || r.target.classList.contains('link-flow')))) mirrorStates();
  });
  for (const layer of [gLinks.node(), gFlows.node()]) if (layer) watchStates?.observe(layer, { subtree: true, attributes: true, attributeFilter: ['class'] });

  /**
   * Follows the workspace focus on the shared stretches. The canvas dims the
   * links themselves; a stretch stays as opaque as the most opaque link along
   * it, so a trunk stays readable while one of its branches is in focus.
   */
  function focusLinks(opacityOf: ((link: GraphLink) => number) | null, duration = 0) {
    focusOf = opacityOf;
    gLinks
      .selectAll<SVGPathElement, SharedPiece>('path.link-shared')
      .transition()
      .duration(duration)
      .style('opacity', (p) => pieceOpacity(p));
  }

  function dispose() {
    watchStates?.disconnect();
  }

  /**
   * Where a link runs on screen, from its source to its target, as a polyline:
   * the bowed ray, or the org chart's connector whole (not cut into the
   * stretches it shares). What travels along the links follows it.
   */
  function linkPoints(link: GraphLink): Point[] {
    const source = link.source as Node;
    const target = link.target as Node;
    if (typeof source !== 'object' || typeof target !== 'object') return [];
    const dense = density();
    if (!elbows) return rayPoints(source, target, dense, captionOf);
    bars ??= elbowBars(tickLinks.data() as (GraphLink & { source: Node; target: Node })[], dense.node);
    return elbowPoints(source, target, bars.get(source), dense.node);
  }

  /** The colour a link is painted in: its workspace's, or the theme's primary. */
  function linkTint(link: GraphLink): string {
    const tone = toneOfLink.get(link);
    return tone?.tone === 'workspace' && tone.color ? tone.color : 'hsl(var(--primary))';
  }

  /** The link's own path on screen, absent when the style draws no link. */
  function linkElement(link: GraphLink): SVGPathElement | undefined {
    return linkOf.get(link);
  }

  // Not `render`: the static menu scan (`menu-opens-dialog.test.ts`) follows a
  // method by its name, and `render` would tie every three.js `renderer.render()`
  // to the d3 `select()` calls above, then to the Settings dialog's `select`.
  return { drawGraph, tick, focusLinks, dispose, linkPoints, linkTint, linkElement };
}
