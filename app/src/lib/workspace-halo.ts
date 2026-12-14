/**
 * Pure side of the workspace halo of the Agents canvas, shown only while a
 * drag would drop an agent in that workspace: the glow it makes around the
 * workspace's hub, how it eases toward it from one tick to the next, which
 * workspace a drag lights, and the colour of the links inside and between
 * workspaces.
 * Canvas units throughout; nothing here touches the DOM.
 */
import type { DropPlan } from './hierarchy-drop';

export type HaloPoint = { x: number; y: number };

/** A round glow centred on a workspace's hub: its pilot, or its own node when nobody leads it. */
export type HaloDisc = { x: number; y: number; r: number };

/** Smallest halo: the hub's disc, its caption, and a glow that fades just past them. */
export const HALO_MIN_RADIUS = 110;
/** Largest halo, however far a workspace spreads: past it the glow turns into a sheet under the whole cluster. */
export const HALO_MAX_RADIUS = 230;
/** Share of the members, nearest first, whose distance sets the reach: the hub's first ring, not the cluster's far edge. */
const RING_SHARE = 0.25;
/** Growth of the halo with each member, on a square root: a crowded workspace glows a little wider, never a lot. */
const GROWTH = 12;

/**
 * The glow of a workspace: centred on its hub, as wide as the hub's first
 * ring of members, within bounds. The reach is also held by the number of
 * members, so a lone agent hung far away (under another workspace's lead)
 * does not stretch the glow toward it. Without a hub on screen (folded
 * away), it sits on the members' centroid. One pass and a sort over the
 * members, cheap enough for every tick.
 */
export function haloDisc(hub: HaloPoint | null, members: readonly HaloPoint[]): HaloDisc | null {
  if (!hub && !members.length) return null;
  let centre = hub;
  if (!centre) {
    let x = 0;
    let y = 0;
    for (const point of members) { x += point.x; y += point.y; }
    centre = { x: x / members.length, y: y / members.length };
  }
  const distances: number[] = [];
  for (const point of members) {
    const distance = Math.hypot(point.x - centre.x, point.y - centre.y);
    // The hub itself is a member: it says nothing about the reach.
    if (distance >= 1) distances.push(distance);
  }
  distances.sort((a, b) => a - b);
  const ring = distances.length ? distances[Math.floor((distances.length - 1) * RING_SHARE)]! : 0;
  const crowd = HALO_MIN_RADIUS + GROWTH * Math.sqrt(distances.length);
  return { x: centre.x, y: centre.y, r: Math.min(HALO_MAX_RADIUS, Math.max(HALO_MIN_RADIUS, Math.min(ring, crowd))) };
}

const SETTLED = 0.05;

/**
 * One step from the halo on screen toward the one its nodes ask for. Returns
 * `from` itself once there, so the caller can skip the write.
 */
export function easeDisc(from: HaloDisc | null, to: HaloDisc, step: number): HaloDisc {
  if (!from) return to;
  const far = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y), Math.abs(to.r - from.r));
  if (far < SETTLED) return from;
  const mix = (a: number, b: number) => a + (b - a) * step;
  return { x: mix(from.x, to.x), y: mix(from.y, to.y), r: mix(from.r, to.r) };
}

const PEAK = 0.55;
const FALLOFF = 3.5;
const bell = (t: number) => (Math.exp(-FALLOFF * t * t) - Math.exp(-FALLOFF)) / (1 - Math.exp(-FALLOFF));

/**
 * The glow, centre to rim: a bell that is mostly spent by half the radius and
 * reaches nothing at the rim, so no edge and no disc ever reads. Nine stops
 * keep the gradient from banding.
 */
export const HALO_STOPS: readonly { at: number; alpha: number }[] = Array.from({ length: 9 }, (_, i) => ({
  at: i / 8,
  alpha: Math.round(PEAK * bell(i / 8) * 1000) / 1000,
}));

/**
 * How a link between two nodes is drawn, from the workspace of each end:
 * - both in the same workspace: its colour (the theme's accent when it has none);
 * - one in a workspace and the other elsewhere or nowhere: a bridge, in a
 *   neutral of the theme, since it belongs to neither side;
 * - neither in a workspace: the theme's accent, as every link was before workspaces had colours.
 */
export type LinkTone =
  | { tone: 'workspace'; workspace: string; color: string | null }
  | { tone: 'bridge' }
  | { tone: 'free' };

export function linkTone(
  source: string | null,
  target: string | null,
  colorOf: (workspace: string) => string | null,
): LinkTone {
  if (!source && !target) return { tone: 'free' };
  if (source && source === target) return { tone: 'workspace', workspace: source, color: colorOf(source) };
  return { tone: 'bridge' };
}

/** What the canvas knows about where an agent stands, for `amplifiedWorkspace`. */
export type HaloLanding = {
  /** Workspace of a project, by its lower-cased key. */
  workspaceOfProject(project: string): string | null;
  /** Workspace a node belongs to on the canvas. */
  workspaceOf(id: string): string | null;
  /** The agent's workspace is its own (its project's, or the one it leads): a new manager does not move it. */
  anchored(agent: string): boolean;
};

/**
 * The workspace whose halo lights while a drag hovers an accepted target: the
 * one the drop would put the agent in. A project moved to a workspace, an
 * agent joining a project of that workspace, or an agent without a project
 * handed to a manager of that workspace. A refused drop, or a new manager for
 * an agent that keeps its own workspace, lights none.
 */
export function amplifiedWorkspace(plan: DropPlan, landing: HaloLanding): string | null {
  switch (plan.kind) {
    case 'moveProject': return plan.pole.slug;
    case 'joinProject': return landing.workspaceOfProject(plan.project.toLowerCase());
    case 'reportsTo': return landing.anchored(plan.agent) ? null : landing.workspaceOf(plan.manager);
    default: return null;
  }
}

/**
 * A hex colour pulled toward the grey of its own lightness, for what must
 * read as "nothing here". Null for anything that is not a hex colour: the
 * caller falls back to a neutral of the theme.
 */
export function mutedColor(color: string | null | undefined, keep = 0.35): string | null {
  const hex = color?.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1];
  if (!hex) return null;
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
  const channels = [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16));
  const grey = 0.299 * channels[0]! + 0.587 * channels[1]! + 0.114 * channels[2]!;
  return `#${channels.map((c) => Math.round(grey + (c - grey) * keep).toString(16).padStart(2, '0')).join('')}`;
}
