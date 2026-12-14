import type * as d3 from 'd3';
import { easeDisc, HALO_STOPS, haloDisc, type HaloDisc, type HaloPoint } from '@/lib/workspace-halo';

/** A workspace and the nodes of it that are on screen. The nodes are read live, at every tick of a drag. */
export type HaloGroup = {
  key: string;
  /** The workspace's colour; null follows the theme's accent. */
  color: string | null;
  /** The workspace's central bubble (its pilot, or its own node), when on screen: the halo is centred on it. */
  hub: HaloNode | null;
  nodes: readonly HaloNode[];
};

type HaloNode = { x?: number; y?: number; tx?: number; ty?: number };

type HaloLayer = d3.Selection<SVGGElement, unknown, null, undefined>;

/** Share of the remaining way a halo covers at each tick: it trails its nodes, it never jumps. */
const EASE = 0.22;
const STOPS = HALO_STOPS.map((stop) => ({ at: `${(stop.at * 100).toFixed(1)}%`, alpha: stop.alpha }));
export const ACCENT = 'hsl(var(--primary))';

// A slug is plain today; the id must stay one whatever a workspace is called tomorrow.
const gradientId = (key: string) => `ws-halo-${[...key].map((c) => (/[a-z0-9-]/i.test(c) ? c : `_${c.codePointAt(0)!.toString(16)}`)).join('')}`;
const fixed = (value: number) => value.toFixed(1);
const placeOf = (node: HaloNode): HaloPoint | null => {
  const x = node.x ?? node.tx;
  const y = node.y ?? node.ty;
  return x != null && y != null ? { x, y } : null;
};

/**
 * The drop halo: a soft glow, centred on the hub of the workspace a dragged
 * agent would land in, under the links and the avatars. Nothing shows at
 * rest. Each workspace keeps a transparent glow ready (a gradient and a
 * circle, no animation), and only the lit one is placed, at the tick of a
 * drag: no work at all between drags, and the cost does not grow with the
 * number of agents.
 */
export function workspaceHaloLayer(layer: HaloLayer) {
  const defs = layer.append('defs');
  let groups = new Map<string, HaloGroup>();
  let items = layer.selectAll<SVGGElement, HaloGroup>('g.ws-halo');
  let amplified: string | null = null;
  let shown: HaloDisc | null = null;

  function update(next: readonly HaloGroup[]) {
    const visible = next.filter((group) => group.nodes.length);
    groups = new Map(visible.map((group) => [group.key, group]));
    defs.selectAll<SVGRadialGradientElement, HaloGroup>('radialGradient')
      .data(visible, (group) => group.key)
      .join((enter) => enter.append('radialGradient').attr('id', (group) => gradientId(group.key)))
      .selectAll<SVGStopElement, { at: string; alpha: number; color: string }>('stop')
      .data((group) => STOPS.map((stop) => ({ ...stop, color: group.color || ACCENT })))
      .join('stop')
      .attr('offset', (stop) => stop.at)
      .attr('stop-opacity', (stop) => stop.alpha)
      // A style, not an attribute: the accent is a variable of the theme.
      .style('stop-color', (stop) => stop.color);
    items = layer.selectAll<SVGGElement, HaloGroup>('g.ws-halo')
      .data(visible, (group) => group.key)
      .join((enter) => {
        const halo = enter.append('g').attr('class', 'ws-halo');
        // A second coat of the same glow: opacity alone tops out too early to read.
        for (const coat of ['ws-halo-glow', 'ws-halo-boost']) {
          halo.append('circle').attr('class', coat).attr('fill', (group) => `url(#${gradientId(group.key)})`);
        }
        return halo;
      });
    if (amplified && !groups.has(amplified)) light(null);
    tick();
  }

  /** Follows the lit halo's workspace; the others are faded out and left where they are. */
  function tick() {
    const group = amplified ? groups.get(amplified) : undefined;
    if (!group) return;
    const points: HaloPoint[] = [];
    for (const node of group.nodes) {
      const place = placeOf(node);
      if (place) points.push(place);
    }
    const target = haloDisc(group.hub ? placeOf(group.hub) : null, points);
    if (!target) return;
    const next = easeDisc(shown, target, EASE);
    if (next === shown) return;
    shown = next;
    const element = items.filter((item) => item.key === group.key).node();
    if (!element) return;
    element.setAttribute('transform', `translate(${fixed(next.x)},${fixed(next.y)})`);
    element.querySelectorAll('circle').forEach((coat) => coat.setAttribute('r', fixed(next.r)));
  }

  function light(key: string | null) {
    amplified = key;
    // A halo lit again starts where its workspace is now, not where it was last seen.
    shown = null;
    tick();
    items.classed('amplified', (group) => group.key === amplified);
  }

  return {
    update,
    tick,
    /** The one halo a drag lights, or none. */
    amplify(key: string | null) {
      if (key !== amplified) light(key);
    },
  };
}

/**
 * The halo never draws an edge: a gradient that fades to nothing. It fades
 * in, growing a little, when a drag reaches a target that would put the agent
 * in its workspace, and out, a little slower, when the drag leaves it, drops
 * or is cancelled. At once for those who ask the system for less motion.
 */
export const WORKSPACE_HALO_CSS = `
  #halos { isolation: isolate; }
  .ws-halo { mix-blend-mode: screen; opacity: 0; transition: opacity .35s ease; }
  .ws-halo.amplified { opacity: 1; transition-duration: .2s; }
  :root:not(.dark) .ws-halo { mix-blend-mode: multiply; }
  .ws-halo-glow, .ws-halo-boost {
    transform-box: fill-box; transform-origin: center; transform: scale(1.1);
    transition: transform .35s cubic-bezier(.2, .8, .2, 1);
  }
  .ws-halo-boost { opacity: .9; }
  .ws-halo.amplified :is(.ws-halo-glow, .ws-halo-boost) { transform: scale(1.3); transition-duration: .25s; }
  @media (prefers-reduced-motion: reduce) {
    .ws-halo, .ws-halo-glow, .ws-halo-boost { transition: none; }
  }
`;

/**
 * The links take the colour `linkTone` gives them. A workspace's colour is
 * the user's pick, any lightness: it is bent into a band that reads on the
 * theme's background (light on dark, deep on light), hue and chroma kept, so
 * a navy workspace still shows on the dark canvas and a yellow one on the
 * light canvas. A bridge between workspaces is a neutral of the theme. Where
 * relative colours are not understood the colour is used as picked: the
 * `var()` inside would otherwise void the whole declaration at computed time.
 */
export const LINK_TONE_CSS = `
  :is(.link, .link-shared)[data-tone='workspace'] { stroke: var(--link-tint); stroke-opacity: .7; }
  :root:not(.dark) :is(.link, .link-shared)[data-tone='workspace'] { stroke-opacity: .78; }
  @supports (color: oklch(from red l c h)) {
    :is(.link, .link-shared)[data-tone='workspace'] { stroke: oklch(from var(--link-tint) clamp(.68, l, .86) c h); }
    :root:not(.dark) :is(.link, .link-shared)[data-tone='workspace'] { stroke: oklch(from var(--link-tint) clamp(.4, l, .56) c h); }
  }
  :is(.link, .link-shared)[data-tone='bridge'] { stroke: hsl(var(--muted-foreground) / .45); }
`;
