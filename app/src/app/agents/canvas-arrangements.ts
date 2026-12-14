/**
 * The canvas's three arrangements: Circle, Line and Org chart. Each one
 * places the workspaces' groups and keeps what is inside a group as the
 * reporting graph has it; none of them reads or writes a hand-placed
 * position or a reporting link. Pure: a scene in, places out.
 *
 * A group is a workspace and the agents the scene gives it (its lead or
 * grouping node, the agents of its projects, those hung under them). The
 * main agent goes with its workspace when it has one. Everything else that
 * belongs to no workspace is the free group: with the main agent when the
 * main agent is free, as the wheel's "No workspace" card otherwise.
 */
import type { AgentsCanvasLayout, AgentsCanvasScene, CanvasBounds, CanvasNode, CanvasPoint } from '@/lib/agents-canvas-style';
import { layoutForest, NODE_CLAIM } from '@/lib/graph-layout';
import { canvasDensity } from './canvas-density';
import { sceneWorkspaceResolver } from './canvas-scene-groups';

/** Keys of the arrangements in `agents.canvas.style`, in the order of their buttons. */
export const ARRANGEMENTS = ['circle', 'line', 'orgchart'] as const;
export type ArrangementKey = (typeof ARRANGEMENTS)[number];

export function isArrangement(key: string | null | undefined): key is ArrangementKey {
  return (ARRANGEMENTS as readonly string[]).includes(key ?? '');
}

/** The factor the canvas spaces its own graph with, for the stage's width (cf. `canvasDensity`). */
export function arrangementScale(width: number): number {
  return canvasDensity(width).spread;
}

export type ArrangementGroup = {
  /** The workspace's key; null for the free group. */
  workspace: string | null;
  /** The node the group gathers round: the workspace's lead or grouping node, else the main agent, else its first root. */
  hub: string;
  /** Visible nodes of the group, hub first. */
  members: string[];
  /** The main agent is in it. */
  main: boolean;
};

/** Space kept between two groups, at full scale. */
const GROUP_GAP = 56;
/** Org chart: distance between two columns and between two levels, in canvas units. */
export const ORG_COLUMN = 112;
export const ORG_LEVEL = 128;

/** The workspace the main agent is in: the one it leads, else its own, else its project's. */
function mainWorkspace(scene: AgentsCanvasScene, main: CanvasNode): string | null {
  const led = scene.workspaces.find((workspace) => workspace.target === main.id);
  if (led) return led.key;
  if (main.workspace && scene.workspaces.some((workspace) => workspace.key === main.workspace)) return main.workspace;
  const project = main.project ? scene.projects.find((candidate) => candidate.key === main.project) : undefined;
  return project?.workspace && scene.workspaces.some((workspace) => workspace.key === project.workspace) ? project.workspace : null;
}

/**
 * The groups of the visible scene: one per workspace, in the order of the
 * scene's workspaces, then the free group. A workspace with nothing on
 * screen (folded away) has no group.
 */
export function arrangementGroups(scene: AgentsCanvasScene): { workspaces: ArrangementGroup[]; free: ArrangementGroup | null } {
  const visible = scene.nodes.filter((node) => !node.hidden);
  const workspaceOf = sceneWorkspaceResolver(scene);
  const main = visible.find((node) => node.kind === 'main') ?? null;
  const known = new Set(scene.workspaces.map((workspace) => workspace.key));
  const members = new Map<string | null, string[]>();
  for (const node of visible) {
    const raw = node === main ? mainWorkspace(scene, main) : workspaceOf(node.id);
    const key = raw && known.has(raw) ? raw : null;
    members.set(key, [...(members.get(key) ?? []), node.id]);
  }
  const roots = (ids: readonly string[]) => {
    const inside = new Set(ids);
    const parented = new Set(scene.links.filter((link) => inside.has(link.source) && inside.has(link.target)).map((link) => link.target));
    return ids.filter((id) => !parented.has(id)).sort();
  };
  const group = (workspace: string | null, ids: string[], preferred: string | null): ArrangementGroup => {
    const hub = preferred && ids.includes(preferred) ? preferred : main && ids.includes(main.id) ? main.id : roots(ids)[0] ?? ids[0]!;
    return { workspace, hub, members: [hub, ...ids.filter((id) => id !== hub)], main: !!main && ids.includes(main.id) };
  };
  const workspaces: ArrangementGroup[] = [];
  for (const workspace of scene.workspaces) {
    const ids = members.get(workspace.key);
    if (ids?.length) workspaces.push(group(workspace.key, ids, workspace.target));
  }
  const loose = members.get(null);
  return { workspaces, free: loose?.length ? group(null, loose, main?.id ?? null) : null };
}

/** A group laid out on its own, round its hub at the origin, with the room it takes on each side. */
type Placed = { group: ArrangementGroup; local: Map<string, CanvasPoint>; left: number; right: number; top: number; bottom: number; radius: number };

function linksWithin(scene: AgentsCanvasScene, ids: readonly string[]) {
  const inside = new Set(ids);
  return scene.links.filter((link) => inside.has(link.source) && inside.has(link.target));
}

/**
 * The links a group is laid out with: its own, plus one from the hub to every
 * member of a workspace whose manager is outside it. Reporting lines need not
 * follow the workspaces (a lead-less workspace whose projects report to agents
 * of no workspace): left as roots, those members were packed side by side as
 * so many constellations, a honeycomb beside the hub that swelled the ring.
 * Placement only: no link is added to the scene. The free group keeps its
 * roots apart, whoever reports to nobody there is nobody's.
 */
function placementLinks(scene: AgentsCanvasScene, group: ArrangementGroup) {
  const links = linksWithin(scene, group.members);
  if (group.workspace === null) return links;
  const parentOf = new Map<string, string>();
  for (const link of links) if (link.source !== link.target && !parentOf.has(link.target)) parentOf.set(link.target, link.source);
  // The hub's own root stays one: hanging it under the hub would close a loop.
  const above = new Set([group.hub]);
  for (let id = parentOf.get(group.hub); id != null && !above.has(id); id = parentOf.get(id)) above.add(id);
  const adopted = group.members.filter((id) => !parentOf.has(id) && !above.has(id)).map((id) => ({ source: group.hub, target: id }));
  return adopted.length ? [...links, ...adopted] : links;
}

/** The reporting graph of one group, as the constellation draws it: rings round the hub, fans round a project. */
function radialGroup(scene: AgentsCanvasScene, group: ArrangementGroup, scale: number): Placed {
  const placed = layoutForest(group.members, placementLinks(scene, group), { scale, cx: 0, cy: 0, preferCenter: group.hub });
  const origin = placed.get(group.hub) ?? { x: 0, y: 0 };
  const local = new Map<string, CanvasPoint>();
  for (const id of group.members) {
    const p = placed.get(id);
    local.set(id, p ? { x: p.x - origin.x, y: p.y - origin.y } : { x: 0, y: 0 });
  }
  const claim = NODE_CLAIM * scale;
  const points = [...local.values()];
  return {
    group, local,
    left: claim - Math.min(...points.map((p) => p.x)),
    right: claim + Math.max(...points.map((p) => p.x)),
    top: claim - Math.min(...points.map((p) => p.y)),
    bottom: claim + Math.max(...points.map((p) => p.y)),
    radius: claim + Math.max(...points.map((p) => Math.hypot(p.x, p.y))),
  };
}

function centreOf(frame: CanvasBounds): CanvasPoint {
  return { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
}

function put(positions: Map<string, CanvasPoint>, placed: Placed, at: CanvasPoint) {
  for (const [id, p] of placed.local) positions.set(id, { x: at.x + p.x, y: at.y + p.y });
}

/** The ring the Circle lays its groups on, in canvas coordinates. */
export type CircleRing = { x: number; y: number; r: number };

// Product-only: the canvas draws the ring from the layout it got, and the
// plugin contract keeps its shape.
const rings = new WeakMap<AgentsCanvasLayout, CircleRing>();

/** The ring of a layout the Circle made; null for any other layout or a ring of no size. */
export function circleRingOf(layout: AgentsCanvasLayout | null | undefined): CircleRing | null {
  return (layout && rings.get(layout)) ?? null;
}

/**
 * Circle: the workspaces' groups on a ring, in order, the first at the top
 * and on clockwise. The main agent, with what belongs to no workspace, stands
 * in the middle when it is in no workspace; otherwise the middle stays empty
 * and the free agents take the ring's last place. The ring grows until no
 * two groups overlap, so unfolding an agent widens it.
 */
export function circleArrangement(scene: AgentsCanvasScene, frame: CanvasBounds): AgentsCanvasLayout {
  const scale = arrangementScale(frame.width);
  const { workspaces, free } = arrangementGroups(scene);
  const centre = free?.main ? radialGroup(scene, free, scale) : null;
  const ring = [...workspaces, ...(free && !free.main ? [free] : [])].map((group) => radialGroup(scene, group, scale));
  const gap = GROUP_GAP * scale;
  const middle = centreOf(frame);
  const positions = new Map<string, CanvasPoint>();
  if (centre) put(positions, centre, middle);
  const n = ring.length;
  let radius = 0;
  // Any two groups stand a chord apart, wide enough for both and the gap:
  // neighbours alone would let two big groups across a small one meet.
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const chord = 2 * Math.sin((Math.PI * (j - i)) / n);
      radius = Math.max(radius, (ring[i]!.radius + ring[j]!.radius + gap) / chord);
    }
  }
  if (centre && n) radius = Math.max(radius, centre.radius + Math.max(...ring.map((placed) => placed.radius)) + gap);
  ring.forEach((placed, i) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, n);
    put(positions, placed, { x: middle.x + Math.cos(angle) * radius, y: middle.y + Math.sin(angle) * radius });
  });
  const layout: AgentsCanvasLayout = { positions };
  if (radius > 0) rings.set(layout, { x: middle.x, y: middle.y, r: radius });
  return layout;
}

/**
 * Line: the groups side by side on one horizontal axis through their hubs,
 * in the workspaces' order. The main agent's free group opens the line; free
 * agents without it close it, as the "No workspace" card does on the wheel.
 */
export function lineArrangement(scene: AgentsCanvasScene, frame: CanvasBounds): AgentsCanvasLayout {
  const scale = arrangementScale(frame.width);
  const { workspaces, free } = arrangementGroups(scene);
  const row = [
    ...(free?.main ? [free] : []),
    ...workspaces,
    ...(free && !free.main ? [free] : []),
  ].map((group) => radialGroup(scene, group, scale));
  const gap = GROUP_GAP * scale;
  const hubs: number[] = [];
  let x = 0;
  row.forEach((placed, i) => {
    if (i > 0) x += row[i - 1]!.right + gap + placed.left;
    hubs.push(x);
  });
  const middle = centreOf(frame);
  const start = row.length ? -row[0]!.left : 0;
  const end = row.length ? x + row.at(-1)!.right : 0;
  const shift = middle.x - (start + end) / 2;
  const positions = new Map<string, CanvasPoint>();
  row.forEach((placed, i) => put(positions, placed, { x: hubs[i]! + shift, y: middle.y }));
  return { positions };
}

type OrgTree = { id: string; kids: OrgTree[] };

/** The reporting trees of a set of nodes, hub first: a node whose manager is outside the set is a root. */
function orgForest(scene: AgentsCanvasScene, ids: readonly string[], first: string | null): OrgTree[] {
  const childrenOf = new Map<string, string[]>();
  const parented = new Set<string>();
  for (const link of linksWithin(scene, ids)) {
    // One manager per node, the first link that names one: as the reporting graph reads it.
    if (link.source === link.target || parented.has(link.target)) continue;
    parented.add(link.target);
    childrenOf.set(link.source, [...(childrenOf.get(link.source) ?? []), link.target]);
  }
  const seen = new Set<string>();
  const build = (id: string): OrgTree => {
    seen.add(id);
    const kids = (childrenOf.get(id) ?? []).filter((kid) => !seen.has(kid)).sort();
    kids.forEach((kid) => seen.add(kid));
    return { id, kids: kids.map(build) };
  };
  const order = (a: string, b: string) => (a === first ? -1 : b === first ? 1 : a < b ? -1 : a > b ? 1 : 0);
  const forest = ids.filter((id) => !parented.has(id)).sort(order).map(build);
  // A reporting cycle has no root: its first member stands for one.
  for (const id of [...ids].sort(order)) if (!seen.has(id)) forest.push(build(id));
  return forest;
}

/** Rank of each node in the visible reporting graph, and the root it hangs from: rank 0 for whoever reports to nobody on screen. */
function ranks(scene: AgentsCanvasScene, ids: readonly string[]): (id: string) => { rank: number; root: string } {
  const parentOf = new Map<string, string>();
  for (const link of linksWithin(scene, ids)) if (link.source !== link.target && !parentOf.has(link.target)) parentOf.set(link.target, link.source);
  const known = new Map<string, { rank: number; root: string }>();
  const rank = (id: string, trail: Set<string>): { rank: number; root: string } => {
    const cached = known.get(id);
    if (cached) return cached;
    const parent = parentOf.get(id);
    // A reporting cycle stops where it comes back round.
    const above = parent && !trail.has(parent) ? rank(parent, trail.add(id)) : null;
    const value = above ? { rank: above.rank + 1, root: above.root } : { rank: 0, root: id };
    known.set(id, value);
    return value;
  };
  return (id) => rank(id, new Set());
}

/**
 * Org chart: the reporting trees from top to bottom, one level per rank, as
 * the reports say. A free main agent stands alone on the first level, above
 * the middle of the chart; whoever reports to nobody else starts on the
 * second, beside the main agent's own reports, and no link is drawn to it:
 * the links stay the reporting graph's. Without a free main agent, whoever
 * reports to nobody starts on the first level. Across, each workspace's group
 * in order, then the free agents; a parent stands above the middle of its
 * reports, and two groups keep a gap between them.
 */
export function orgChartArrangement(scene: AgentsCanvasScene, frame: CanvasBounds): AgentsCanvasLayout {
  const { workspaces, free } = arrangementGroups(scene);
  const apex = free?.main ? free.hub : null;
  const segments: { ids: string[]; first: string | null }[] = workspaces.map((group) => ({ ids: group.members, first: group.hub }));
  const rest = free ? free.members.filter((id) => id !== apex) : [];
  if (rest.length) segments.push({ ids: rest, first: null });

  const rankOf = ranks(scene, [...workspaces, ...(free ? [free] : [])].flatMap((group) => group.members));
  // Under a free main agent, a tree that does not hang from it starts one level down: the first level is the main agent's alone.
  const levelOf = (id: string) => {
    const { rank, root } = rankOf(id);
    return apex && root !== apex ? rank + 1 : rank;
  };
  const local = new Map<string, { column: number; level: number }>();
  let column = 0;
  const place = (tree: OrgTree): number => {
    const level = levelOf(tree.id);
    if (!tree.kids.length) {
      local.set(tree.id, { column, level });
      column += 1;
      return column - 1;
    }
    const spots = tree.kids.map(place);
    const at = (spots[0]! + spots.at(-1)!) / 2;
    local.set(tree.id, { column: at, level });
    return at;
  };
  segments.forEach((segment, i) => {
    // Half a column more between two groups than between two cousins.
    if (i > 0) column += 0.5;
    for (const tree of orgForest(scene, segment.ids, segment.first)) place(tree);
  });
  const width = Math.max(0, column - 1);
  if (apex) local.set(apex, { column: width / 2, level: 0 });

  const levels = Math.max(0, ...[...local.values()].map((spot) => spot.level));
  const middle = centreOf(frame);
  const positions = new Map<string, CanvasPoint>();
  const spread = arrangementScale(frame.width);
  for (const [id, spot] of local) {
    positions.set(id, {
      x: middle.x + (spot.column - width / 2) * ORG_COLUMN * spread,
      y: middle.y + (spot.level - levels / 2) * ORG_LEVEL * spread,
    });
  }
  return { positions };
}
