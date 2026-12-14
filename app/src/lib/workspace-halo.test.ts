import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveHierarchy, type HierarchyAgent } from './hierarchy';
import { planDrop, projectDropId } from './hierarchy-drop';
import {
  amplifiedWorkspace, easeDisc, HALO_MAX_RADIUS, HALO_MIN_RADIUS, HALO_STOPS, haloDisc, linkTone, mutedColor,
  type HaloDisc, type HaloLanding, type HaloPoint,
} from './workspace-halo';

const near = (actual: number, expected: number, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`);
/** `count` points on a circle of `radius` around `centre`. */
const ring = (centre: HaloPoint, radius: number, count: number): HaloPoint[] =>
  Array.from({ length: count }, (_, i) => ({
    x: centre.x + Math.cos((i / count) * 2 * Math.PI) * radius,
    y: centre.y + Math.sin((i / count) * 2 * Math.PI) * radius,
  }));

test('no node, no halo; a lone hub gets the smallest glow around it', () => {
  assert.equal(haloDisc(null, []), null);
  assert.deepEqual(haloDisc({ x: 40, y: -10 }, []), { x: 40, y: -10, r: HALO_MIN_RADIUS });
  assert.deepEqual(haloDisc({ x: 40, y: -10 }, [{ x: 40, y: -10 }]), { x: 40, y: -10, r: HALO_MIN_RADIUS });
});

test('the halo is centred on the hub, wherever the members lean', () => {
  const hub = { x: 100, y: 100 };
  // Every member off to one side: the glow stays on the hub, not on the cloud's middle.
  const members = [hub, { x: 260, y: 100 }, { x: 250, y: 160 }, { x: 420, y: 140 }];
  const disc = haloDisc(hub, members)!;
  assert.equal(disc.x, 100);
  assert.equal(disc.y, 100);
});

test('the halo reaches the hub\'s first ring, not the far edge of the workspace', () => {
  const hub = { x: 0, y: 0 };
  // A wide workspace: four projects at 160, sixteen agents at 320 beyond them.
  const wide = [hub, ...ring(hub, 160, 4), ...ring(hub, 320, 16)];
  const disc = haloDisc(hub, wide)!;
  assert.ok(disc.r < 320 * 0.75, `the halo spreads to ${disc.r}, under the whole cluster`);
  assert.ok(disc.r <= HALO_MAX_RADIUS);
  // A small workspace: one agent close by.
  assert.equal(haloDisc(hub, [hub, { x: 60, y: 0 }])!.r, HALO_MIN_RADIUS);
  // However far and many the members, the halo stops at its bound.
  assert.equal(haloDisc(hub, [hub, ...ring(hub, 900, 300)])!.r, HALO_MAX_RADIUS);
  // In between, the first ring sets it.
  near(haloDisc(hub, [hub, ...ring(hub, 130, 6)])!.r, 130);
});

test('a lone member far from its hub does not stretch the halo toward it', () => {
  const hub = { x: 0, y: 0 };
  // An empty-looking workspace whose only agent hangs under another workspace's lead.
  const lone = haloDisc(hub, [hub, { x: 420, y: 160 }])!;
  assert.ok(lone.r < 130, `the halo spreads to ${lone.r}`);
  // A few more members widen it only a little.
  const few = haloDisc(hub, [hub, ...ring(hub, 400, 4)])!;
  assert.ok(few.r > lone.r && few.r < 140, `four members spread it to ${few.r}`);
});

test('without its hub on screen, the halo sits on the members', () => {
  const disc = haloDisc(null, [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 100, y: 300 }])!;
  near(disc.x, 100);
  near(disc.y, 100);
});

test('the glow fades smoothly to nothing at its rim', () => {
  assert.equal(HALO_STOPS[0]!.at, 0);
  assert.equal(HALO_STOPS.at(-1)!.at, 1);
  assert.equal(HALO_STOPS.at(-1)!.alpha, 0);
  for (let i = 1; i < HALO_STOPS.length; i++) {
    assert.ok(HALO_STOPS[i]!.at > HALO_STOPS[i - 1]!.at);
    assert.ok(HALO_STOPS[i]!.alpha < HALO_STOPS[i - 1]!.alpha, 'the glow never brightens on its way out');
  }
  // Mostly spent by half the radius: a glow on the hub, not a sheet.
  const half = HALO_STOPS.find((stop) => stop.at >= 0.5)!;
  assert.ok(half.alpha < HALO_STOPS[0]!.alpha * 0.45, `${half.alpha} left at half the radius`);
  // No step big enough to read as a ring.
  for (let i = 1; i < HALO_STOPS.length; i++) assert.ok(HALO_STOPS[i - 1]!.alpha - HALO_STOPS[i]!.alpha < 0.15);
});

test('a halo eases toward its hub and settles on it', () => {
  const target: HaloDisc = { x: 100, y: 50, r: 200 };
  assert.equal(easeDisc(null, target, 0.2), target);
  let shown: HaloDisc = { x: 0, y: 0, r: 100 };
  assert.deepEqual(easeDisc(shown, target, 0.2), { x: 20, y: 10, r: 120 });
  for (let i = 0; i < 200; i++) shown = easeDisc(shown, target, 0.2);
  near(shown.x, 100, 0.1);
  near(shown.r, 200, 0.1);
  // Once there, the same object comes back: nothing to write.
  assert.equal(easeDisc(shown, target, 0.2), shown);
});

test('a link inside a workspace takes its colour; a bridge and a free link do not', () => {
  const colors: Record<string, string | null> = { perso: '#3b82f6', lab: null };
  const colorOf = (key: string) => colors[key] ?? null;
  assert.deepEqual(linkTone('perso', 'perso', colorOf), { tone: 'workspace', workspace: 'perso', color: '#3b82f6' });
  // A workspace without a colour keeps the accent its halo has.
  assert.deepEqual(linkTone('lab', 'lab', colorOf), { tone: 'workspace', workspace: 'lab', color: null });
  // Between two workspaces, or into one from outside (the main agent to a pilot): a bridge.
  assert.deepEqual(linkTone('perso', 'lab', colorOf), { tone: 'bridge' });
  assert.deepEqual(linkTone(null, 'perso', colorOf), { tone: 'bridge' });
  assert.deepEqual(linkTone('perso', null, colorOf), { tone: 'bridge' });
  // Outside every workspace: as before workspaces had colours.
  assert.deepEqual(linkTone(null, null, colorOf), { tone: 'free' });
});

const agents: HierarchyAgent[] = [
  { name: 'main', role: 'orchestrator' },
  { name: 'pilot', role: 'orchestrator' },
  { name: 'blog.main', role: 'orchestrator', project: 'blog' },
  { name: 'blog.coder', role: 'coder', project: 'blog' },
  { name: 'shop.main', role: 'orchestrator', project: 'shop' },
  { name: 'free' },
  { name: 'helper', reports_to: 'pilot' },
];
const poles = [
  { slug: 'perso', name: 'Perso', lead_agent: 'pilot', projects: ['blog'] },
  { slug: 'lab', name: 'Lab', lead_agent: null, projects: [] },
];
const hierarchy = resolveHierarchy(agents, poles, 'main');
const landing: HaloLanding = {
  workspaceOfProject: (project) => hierarchy.workspaceOfProject.get(project) ?? null,
  workspaceOf: (id) => ({ pilot: 'perso', 'blog.main': 'perso', 'blog.coder': 'perso', helper: 'perso' } as Record<string, string>)[id] ?? null,
  anchored: (agent) => !!agents.find((a) => a.name === agent)?.project || hierarchy.workspaceOfLead.has(agent),
};
const lit = (source: string, target: string) => amplifiedWorkspace(planDrop(source, target, agents, poles, hierarchy), landing);

test('the halo that lights is the workspace the drop lands the agent in', () => {
  // A project moved onto a workspace, through its grouping node or its lead.
  assert.equal(lit('shop.main', 'workspace:lab'), 'lab');
  assert.equal(lit('shop.main', 'pilot'), 'perso');
  // An agent joining a project of the workspace.
  assert.equal(lit('free', projectDropId('blog')), 'perso');
  assert.equal(lit('free', projectDropId('shop')), null);
  // An agent without a project, handed to someone of the workspace.
  assert.equal(lit('free', 'blog.coder'), 'perso');
  assert.equal(lit('free', 'shop.main'), null);
});

test('a refused drop, or a new manager that does not move the agent, lights no halo', () => {
  assert.deepEqual(planDrop('free', 'workspace:lab', agents, poles, hierarchy), { kind: 'none', reason: 'not-a-project' });
  assert.equal(lit('free', 'workspace:lab'), null);
  assert.equal(lit('blog.coder', 'blog.main'), null);
  // It keeps its project, so its workspace: reporting to the lead of another one moves nothing.
  assert.equal(lit('shop.main', 'blog.coder'), null);
  // A workspace lead stays the lead of its own workspace.
  assert.equal(amplifiedWorkspace({ kind: 'reportsTo', agent: 'pilot', manager: 'blog.coder' }, landing), null);
});

test('a muted colour leans toward the grey of its lightness', () => {
  assert.equal(mutedColor('#808080'), '#808080');
  assert.equal(mutedColor('#ff0000', 0), '#4c4c4c');
  assert.equal(mutedColor('#ff0000', 1), '#ff0000');
  assert.equal(mutedColor('#f00', 1), '#ff0000');
  const muted = mutedColor('#5b8def')!;
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(muted.slice(at, at + 2), 16)) as [number, number, number];
  assert.ok(b > r && b - r < 0xef - 0x5b, `${muted} keeps its hue, with less of it`);
  assert.ok(g > r && g < b);
  for (const other of [null, undefined, '', 'red', 'hsl(var(--primary))', '#12345']) assert.equal(mutedColor(other), null);
});
