import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentsCanvasScene, CanvasNode, CanvasPoint } from '@/lib/agents-canvas-style';
import {
  ARRANGEMENTS, ORG_COLUMN, ORG_LEVEL, arrangementGroups, circleArrangement, isArrangement, lineArrangement, orgChartArrangement,
} from './canvas-arrangements';

function node(id: string, props: Partial<CanvasNode> = {}): CanvasNode {
  return {
    id, name: id, kind: 'agent', project: null, workspace: null,
    state: 'idle', hidden: false, folded: false, hiddenCount: 0, pinned: false,
    ...props,
  };
}

const FRAME = { x: 0, y: 0, width: 1200, height: 800 };
const MIDDLE = { x: 600, y: 400 };

/**
 * A main agent renamed away from `_main`, two workspaces with a lead, an
 * empty one drawn by its grouping node, a free agent under the main agent,
 * a free agent reporting to nobody, and one hidden under a fold.
 */
function sceneOf(overrides: { main?: Partial<CanvasNode>; workspaces?: AgentsCanvasScene['workspaces'] } = {}): AgentsCanvasScene {
  return {
    nodes: [
      node('nova', { kind: 'main', ...overrides.main }),
      node('sales.lead', { workspace: 'sales' }),
      node('crm.main', { project: 'crm', workspace: 'sales' }),
      node('crm.coder', { project: 'crm' }),
      node('studio.lead', { workspace: 'studio' }),
      node('art.main', { project: 'art', workspace: 'studio' }),
      node('art.deep', { project: 'art', hidden: true }),
      node('workspace:lab', { kind: 'workspace', workspace: 'lab' }),
      node('milo'),
      node('solo'),
    ],
    links: [
      { source: 'nova', target: 'sales.lead' },
      { source: 'nova', target: 'studio.lead' },
      { source: 'nova', target: 'workspace:lab' },
      { source: 'sales.lead', target: 'crm.main' },
      { source: 'crm.main', target: 'crm.coder' },
      { source: 'studio.lead', target: 'art.main' },
      { source: 'art.main', target: 'art.deep' },
      { source: 'nova', target: 'milo' },
    ],
    workspaces: overrides.workspaces ?? [
      { key: 'sales', label: 'Sales', color: null, target: 'sales.lead' },
      { key: 'studio', label: 'Studio', color: null, target: 'studio.lead' },
      { key: 'lab', label: 'Lab', color: null, target: 'workspace:lab' },
    ],
    projects: [
      { key: 'crm', label: 'CRM', icon: null, color: null, workspace: 'sales', target: 'crm.main' },
      { key: 'art', label: 'Art', icon: null, color: null, workspace: 'studio', target: 'art.main' },
    ],
    workspace: null,
  };
}

/** Six workspaces, each a lead with a project of two agents, around a free main agent. */
function sixWorkspaces(): AgentsCanvasScene {
  const keys = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6'];
  return {
    nodes: [
      node('main', { kind: 'main' }),
      ...keys.flatMap((key) => [
        node(`${key}.lead`, { workspace: key }),
        node(`${key}.p`, { project: `${key}p`, workspace: key }),
        node(`${key}.p.coder`, { project: `${key}p` }),
      ]),
    ],
    links: keys.flatMap((key) => [
      { source: 'main', target: `${key}.lead` },
      { source: `${key}.lead`, target: `${key}.p` },
      { source: `${key}.p`, target: `${key}.p.coder` },
    ]),
    workspaces: keys.map((key) => ({ key, label: key, color: null, target: `${key}.lead` })),
    projects: keys.map((key) => ({ key: `${key}p`, label: key, icon: null, color: null, workspace: key, target: `${key}.p` })),
    workspace: null,
  };
}

const at = (positions: ReadonlyMap<string, CanvasPoint>, id: string) => {
  const point = positions.get(id);
  assert.ok(point, `${id} is placed`);
  return point;
};
const near = (a: number, b: number, message?: string) => assert.ok(Math.abs(a - b) < 1e-6, message ?? `${a} ≈ ${b}`);
const distance = (a: CanvasPoint, b: CanvasPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const visibleIds = (scene: AgentsCanvasScene) => scene.nodes.filter((n) => !n.hidden).map((n) => n.id).sort();

test('the three arrangements are the slot keys of their buttons, in their order', () => {
  assert.deepEqual([...ARRANGEMENTS], ['circle', 'line', 'orgchart']);
  assert.equal(isArrangement('line'), true);
  assert.equal(isArrangement('constellation'), false);
  assert.equal(isArrangement(null), false);
});

test('groups follow the workspaces in order; the free main agent heads the free group, whatever its name', () => {
  const { workspaces, free } = arrangementGroups(sceneOf());
  assert.deepEqual(workspaces.map((g) => [g.workspace, g.hub]), [['sales', 'sales.lead'], ['studio', 'studio.lead'], ['lab', 'workspace:lab']]);
  assert.deepEqual(workspaces[0]!.members, ['sales.lead', 'crm.main', 'crm.coder']);
  assert.deepEqual(workspaces[1]!.members, ['studio.lead', 'art.main'], 'a node hidden under a fold is left out');
  assert.deepEqual(workspaces[2]!.members, ['workspace:lab'], 'an empty workspace keeps a group of its own');
  assert.deepEqual(free, { workspace: null, hub: 'nova', members: ['nova', 'milo', 'solo'], main: true });
});

test('a main agent with a workspace stays in its group, as its lead or through its project', () => {
  const leading = sceneOf({ workspaces: [
    { key: 'sales', label: 'Sales', color: null, target: 'nova' },
    { key: 'studio', label: 'Studio', color: null, target: 'studio.lead' },
    { key: 'lab', label: 'Lab', color: null, target: 'workspace:lab' },
  ] });
  const led = arrangementGroups(leading);
  assert.equal(led.workspaces[0]!.hub, 'nova');
  assert.equal(led.workspaces[0]!.main, true);
  assert.deepEqual(led.free?.members, ['milo', 'solo'], 'the free agents keep a group without it');
  assert.equal(led.free?.main, false);

  const member = arrangementGroups(sceneOf({ main: { project: 'art' } }));
  assert.equal(member.workspaces[1]!.hub, 'studio.lead', 'the lead stays the hub');
  assert.ok(member.workspaces[1]!.members.includes('nova'));
  assert.equal(member.free?.hub, 'milo', 'a free group with no main agent gathers round its first root');
});

test('circle: the free main agent in the middle, the workspaces on a ring from the top, clockwise and apart', () => {
  const scene = sceneOf();
  const { positions } = circleArrangement(scene, FRAME);
  assert.deepEqual([...positions.keys()].sort(), visibleIds(scene));
  assert.deepEqual(at(positions, 'nova'), MIDDLE);
  const hubs = ['sales.lead', 'studio.lead', 'workspace:lab'].map((id) => at(positions, id));
  const radius = distance(hubs[0]!, MIDDLE);
  for (const hub of hubs) near(distance(hub, MIDDLE), radius);
  // The first workspace at the top, the next ones a third of a turn further, clockwise on screen.
  near(hubs[0]!.x, MIDDLE.x);
  assert.ok(hubs[0]!.y < MIDDLE.y);
  assert.ok(hubs[1]!.x > MIDDLE.x && hubs[1]!.y > MIDDLE.y);
  assert.ok(hubs[2]!.x < MIDDLE.x && hubs[2]!.y > MIDDLE.y);
  // A group keeps its own graph round its hub: the project hangs off its lead, its agent off the project.
  assert.ok(distance(at(positions, 'crm.main'), hubs[0]!) < radius / 1.5);
  assert.ok(distance(at(positions, 'milo'), MIDDLE) < radius / 1.5, 'the free agents stay by the main agent');
});

test('circle: a main agent with a workspace leaves the middle empty, the free agents close the ring', () => {
  const scene = sceneOf({ main: { project: 'art' } });
  const { positions } = circleArrangement(scene, FRAME);
  assert.deepEqual([...positions.keys()].sort(), visibleIds(scene));
  const ring = ['sales.lead', 'studio.lead', 'workspace:lab', 'milo'].map((id) => at(positions, id));
  const radius = distance(ring[0]!, MIDDLE);
  assert.ok(radius > 0);
  for (const hub of ring) near(distance(hub, MIDDLE), radius);
  near(ring[3]!.x - MIDDLE.x, -radius, 'four groups: the last one stands at nine o\'clock');
  for (const [id, point] of positions) assert.ok(distance(point, MIDDLE) > 1, `${id} is off the middle`);
  assert.ok(distance(at(positions, 'nova'), ring[1]!) < radius, 'the main agent stands with its workspace');
});

test('circle: six workspaces stand on one ring, every neighbour clear of the next', () => {
  const scene = sixWorkspaces();
  const { positions } = circleArrangement(scene, FRAME);
  assert.deepEqual([...positions.keys()].sort(), visibleIds(scene));
  assert.deepEqual(at(positions, 'main'), MIDDLE);
  const hubs = scene.workspaces.map((w) => at(positions, w.target));
  const radius = distance(hubs[0]!, MIDDLE);
  hubs.forEach((hub, i) => {
    near(distance(hub, MIDDLE), radius);
    const angle = Math.atan2(hub.y - MIDDLE.y, hub.x - MIDDLE.x);
    const expected = -Math.PI / 2 + (i * Math.PI) / 3;
    near(Math.cos(angle), Math.cos(expected));
    near(Math.sin(angle), Math.sin(expected));
  });
  // No node of a group comes closer than two claims to a node of another group.
  const groupOf = (id: string) => id.split('.')[0];
  const ids = [...positions.keys()];
  for (const a of ids) for (const b of ids) {
    if (a >= b || groupOf(a) === groupOf(b)) continue;
    assert.ok(distance(at(positions, a), at(positions, b)) > 60, `${a} and ${b} keep apart`);
  }
});

/**
 * Two lead-less workspaces drawn by their grouping node, whose projects
 * report to free managers standing by the main agent: no reporting line
 * stays inside a workspace but the one from a coder to its reviewer.
 */
function crossWorkspaceReports(perWorkspace: number): AgentsCanvasScene {
  const keys = ['w1', 'w2'];
  const projects = keys.flatMap((key) => Array.from({ length: perWorkspace }, (_, i) => ({ key: `${key}p${i}`, workspace: key })));
  return {
    nodes: [
      node('main', { kind: 'main' }),
      ...keys.flatMap((key) => [node(`${key}.boss`), node(`workspace:${key}`, { kind: 'workspace', workspace: key })]),
      ...projects.flatMap((p) => [node(`${p.key}.dev`, { project: p.key }), node(`${p.key}.review`, { project: p.key })]),
    ],
    links: [
      ...keys.map((key) => ({ source: 'main', target: `${key}.boss` })),
      ...projects.flatMap((p) => [
        { source: `${p.workspace}.boss`, target: `${p.key}.dev` },
        { source: `${p.key}.dev`, target: `${p.key}.review` },
      ]),
    ],
    workspaces: keys.map((key) => ({ key, label: key, color: null, target: `workspace:${key}` })),
    projects: projects.map((p) => ({ key: p.key, label: p.key, icon: null, color: null, workspace: p.workspace, target: `${p.key}.dev` })),
    workspace: null,
  };
}

test('circle: agents whose manager is outside their workspace ring its hub instead of being packed beside it', () => {
  const scene = crossWorkspaceReports(8);
  const before = JSON.stringify(scene);
  const { positions } = circleArrangement(scene, FRAME);
  assert.equal(JSON.stringify(scene), before, 'no link is added to the scene');
  assert.deepEqual([...positions.keys()].sort(), visibleIds(scene));
  for (const key of ['w1', 'w2']) {
    const hub = at(positions, `workspace:${key}`);
    const devs = Array.from({ length: 8 }, (_, i) => at(positions, `${key}p${i}.dev`));
    // One ring round the hub, all the way round it: packed as constellations of their own, they stood at uneven distances.
    const radius = distance(devs[0]!, hub);
    for (const dev of devs) near(distance(dev, hub), radius);
    const mean = { x: devs.reduce((sum, p) => sum + p.x, 0) / 8, y: devs.reduce((sum, p) => sum + p.y, 0) / 8 };
    assert.ok(distance(mean, hub) < 1e-6, `the hub of ${key} stands in the middle of its agents`);
    // Each reviewer stays by its coder, on the far side from the hub.
    for (let i = 0; i < 8; i++) {
      const review = at(positions, `${key}p${i}.review`);
      assert.ok(distance(review, devs[i]!) < radius);
      assert.ok(distance(review, hub) > radius);
    }
  }
  // No two nodes on top of each other, in a group or across them.
  const ids = [...positions.keys()];
  for (const a of ids) for (const b of ids) if (a < b) assert.ok(distance(at(positions, a), at(positions, b)) > 60, `${a} and ${b} keep apart`);
});

test('circle: a workspace lead that reports to an agent of its own workspace keeps its tree as it is', () => {
  const scene = sceneOf();
  scene.nodes = [...scene.nodes, node('sales.chief', { project: 'crm' }), node('sales.temp', { project: 'crm' })];
  scene.links = [...scene.links, { source: 'sales.chief', target: 'sales.lead' }];
  const { positions } = circleArrangement(scene, FRAME);
  assert.deepEqual([...positions.keys()].sort(), visibleIds(scene));
  const ids = ['sales.lead', 'sales.chief', 'sales.temp', 'crm.main', 'crm.coder'];
  for (const a of ids) for (const b of ids) if (a < b) assert.ok(distance(at(positions, a), at(positions, b)) > 60, `${a} and ${b} keep apart`);
});

test('line: the hubs on one horizontal axis, in the workspaces\' order, the free main agent first', () => {
  const scene = sceneOf();
  const { positions } = lineArrangement(scene, FRAME);
  assert.deepEqual([...positions.keys()].sort(), visibleIds(scene));
  const hubs = ['nova', 'sales.lead', 'studio.lead', 'workspace:lab'].map((id) => at(positions, id));
  for (const hub of hubs) near(hub.y, MIDDLE.y);
  for (let i = 1; i < hubs.length; i++) assert.ok(hubs[i]!.x > hubs[i - 1]!.x, 'left to right in order');
  // The line is centred on the frame.
  const xs = [...positions.values()].map((p) => p.x);
  assert.ok(Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - MIDDLE.x) < 60);
});

test('line: the order is the scene\'s workspaces, and free agents without the main agent close the line', () => {
  const reordered = sceneOf({ main: { project: 'art' }, workspaces: [
    { key: 'lab', label: 'Lab', color: null, target: 'workspace:lab' },
    { key: 'studio', label: 'Studio', color: null, target: 'studio.lead' },
    { key: 'sales', label: 'Sales', color: null, target: 'sales.lead' },
  ] });
  const { positions } = lineArrangement(reordered, FRAME);
  const xs = ['workspace:lab', 'studio.lead', 'sales.lead', 'milo'].map((id) => at(positions, id).x);
  assert.deepEqual([...xs].sort((a, b) => a - b), xs);
  near(at(positions, 'milo').y, MIDDLE.y);
});

test('line: six workspaces in a row, groups never overlapping', () => {
  const scene = sixWorkspaces();
  const { positions } = lineArrangement(scene, FRAME);
  const span = (key: string) => {
    const xs = [...positions].filter(([id]) => id.startsWith(`${key}.`)).map(([, p]) => p.x);
    return [Math.min(...xs), Math.max(...xs)] as const;
  };
  for (let i = 1; i < 6; i++) {
    assert.ok(span(`w${i + 1}`)[0] > span(`w${i}`)[1], `w${i} ends before w${i + 1} starts`);
    near(at(positions, `w${i}.lead`).y, MIDDLE.y);
  }
});

test('org chart: the free main agent on top, each group\'s tree below it, one level per rank', () => {
  const scene = sceneOf();
  const { positions } = orgChartArrangement(scene, FRAME);
  assert.deepEqual([...positions.keys()].sort(), visibleIds(scene));
  const y = (id: string) => at(positions, id).y;
  const x = (id: string) => at(positions, id).x;
  const level0 = y('nova');
  for (const id of ['sales.lead', 'studio.lead', 'workspace:lab', 'milo', 'solo']) near(y(id), level0 + ORG_LEVEL, `${id} on the second level`);
  assert.equal([...positions.values()].filter((p) => Math.abs(p.y - level0) < 1e-6).length, 1, 'the main agent alone on the first level');
  near(y('crm.main'), level0 + 2 * ORG_LEVEL);
  near(y('crm.coder'), level0 + 3 * ORG_LEVEL);
  // The workspaces in order, then the free agents; the main agent above the middle of them all.
  const order = ['sales.lead', 'studio.lead', 'workspace:lab', 'milo', 'solo'].map(x);
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  near(x('nova'), (Math.min(...[...positions.values()].map((p) => p.x)) + Math.max(...[...positions.values()].map((p) => p.x))) / 2);
  // A parent above its only report; two groups half a column further apart than two cousins.
  near(x('sales.lead'), x('crm.main'));
  near(x('studio.lead') - x('sales.lead'), 1.5 * ORG_COLUMN);
  // The chart is centred on the frame.
  near((y('nova') + y('crm.coder')) / 2, MIDDLE.y);
});

test('org chart: a main agent with a workspace heads nothing; it stands at the top of its own group', () => {
  const leading = sceneOf({ workspaces: [
    { key: 'sales', label: 'Sales', color: null, target: 'nova' },
    { key: 'studio', label: 'Studio', color: null, target: 'studio.lead' },
    { key: 'lab', label: 'Lab', color: null, target: 'workspace:lab' },
  ] });
  const { positions } = orgChartArrangement(leading, FRAME);
  const y = (id: string) => at(positions, id).y;
  const x = (id: string) => at(positions, id).x;
  // Its rank is its own: first level, beside the agent that reports to nobody either.
  near(y('nova'), y('solo'));
  assert.ok(x('nova') < x('studio.lead'), 'its group keeps the first place');
  assert.ok(x('nova') < x('crm.main') + ORG_COLUMN, 'it stands over its own group, not over the whole chart');
  // What reports to it hangs a level below, in its own group or not.
  near(y('studio.lead'), y('nova') + ORG_LEVEL);
  near(y('milo'), y('nova') + ORG_LEVEL);
});

test('org chart: a parent stands above the middle of its reports, six workspaces wide', () => {
  const scene = sixWorkspaces();
  scene.nodes = [...scene.nodes, node('w3.p.reviewer', { project: 'w3p' })];
  scene.links = [...scene.links, { source: 'w3.p', target: 'w3.p.reviewer' }];
  const { positions } = orgChartArrangement(scene, FRAME);
  const x = (id: string) => at(positions, id).x;
  near(x('w3.p'), (x('w3.p.coder') + x('w3.p.reviewer')) / 2);
  near(x('w3.p.reviewer') - x('w3.p.coder'), ORG_COLUMN);
  const leads = scene.workspaces.map((w) => x(w.target));
  assert.deepEqual([...leads].sort((a, b) => a - b), leads);
  near(x('main'), (leads[0]! + leads.at(-1)!) / 2);
});

test('an arrangement only reads the scene: no hand-placed position, link or workspace is touched', () => {
  const scene = sceneOf();
  scene.nodes = scene.nodes.map((n) => (n.id === 'milo' ? { ...n, pinned: true } : n));
  const before = JSON.stringify(scene);
  const pinned = circleArrangement(scene, FRAME).positions;
  const unpinned = circleArrangement({ ...scene, nodes: scene.nodes.map((n) => ({ ...n, pinned: false })) }, FRAME).positions;
  assert.equal(JSON.stringify(scene), before);
  assert.deepEqual(pinned, unpinned, 'a pin of another style does not move a node of the arrangement');
  for (const arrange of [lineArrangement, orgChartArrangement]) {
    arrange(scene, FRAME);
    assert.equal(JSON.stringify(scene), before);
  }
});

test('a workspace focus changes nothing in the places: the canvas only reframes', () => {
  const scene = sceneOf();
  for (const arrange of [circleArrangement, lineArrangement, orgChartArrangement]) {
    assert.deepEqual(arrange({ ...scene, workspace: 'studio' }, FRAME).positions, arrange(scene, FRAME).positions);
  }
});

test('a canvas with the main agent alone still gets a place for it', () => {
  const scene: AgentsCanvasScene = { nodes: [node('nova', { kind: 'main' })], links: [], workspaces: [], projects: [], workspace: null };
  for (const arrange of [circleArrangement, lineArrangement, orgChartArrangement]) {
    assert.deepEqual(arrange(scene, FRAME).positions, new Map([['nova', MIDDLE]]));
  }
  const empty: AgentsCanvasScene = { ...scene, nodes: [] };
  for (const arrange of [circleArrangement, lineArrangement, orgChartArrangement]) assert.equal(arrange(empty, FRAME).positions.size, 0);
});

test('org chart: workspaces that report to nobody start below a free main agent, never beside it', () => {
  // As a fresh install has them: no lead reports to the main agent, only free agents do.
  const scene = sceneOf();
  scene.links = scene.links.filter((link) => link.source !== 'nova' || link.target === 'milo');
  const { positions } = orgChartArrangement(scene, FRAME);
  const y = (id: string) => at(positions, id).y;
  const top = y('nova');
  for (const id of ['sales.lead', 'studio.lead', 'workspace:lab', 'milo', 'solo']) near(y(id), top + ORG_LEVEL, id);
  near(y('crm.main'), top + 2 * ORG_LEVEL);
  for (const [id, p] of positions) if (id !== 'nova') assert.ok(distance(p, at(positions, 'nova')) >= ORG_LEVEL - 1e-6, `${id} clear of the main agent`);
});

/** The crm project loses its lead: a node of its own groups its two agents under the sales lead. */
function leadlessProject(): AgentsCanvasScene {
  const scene = sceneOf();
  return {
    ...scene,
    nodes: [
      ...scene.nodes.filter((n) => n.id !== 'crm.main' && n.id !== 'crm.coder'),
      node('project:crm', { kind: 'project', project: 'crm', workspace: 'sales' }),
      node('crm.coder', { project: 'crm' }),
      node('crm.analyst', { project: 'crm' }),
    ],
    links: [
      ...scene.links.filter((l) => l.target !== 'crm.main' && l.source !== 'crm.main'),
      { source: 'sales.lead', target: 'project:crm' },
      { source: 'project:crm', target: 'crm.coder' },
      { source: 'project:crm', target: 'crm.analyst' },
    ],
    projects: scene.projects.map((p) => (p.key === 'crm' ? { ...p, target: 'project:crm' } : p)),
  };
}

test('a project node and its agents belong to the workspace of the project, in its group', () => {
  const { workspaces } = arrangementGroups(leadlessProject());
  assert.deepEqual(workspaces[0]!.members, ['sales.lead', 'project:crm', 'crm.coder', 'crm.analyst']);
});

test('circle and line: the project node and its agents get a place, none on another', () => {
  const scene = leadlessProject();
  for (const arrange of [circleArrangement, lineArrangement]) {
    const { positions } = arrange(scene, FRAME);
    for (const id of ['project:crm', 'crm.coder', 'crm.analyst']) assert.ok(positions.has(id), `${id} placed`);
    const points = [...positions.values()];
    assert.equal(new Set(points.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`)).size, points.length, 'no two nodes on one spot');
  }
});

test('org chart: the project node sits one level under its pole\'s lead, its agents one under it', () => {
  const { positions } = orgChartArrangement(leadlessProject(), FRAME);
  const y = (id: string) => at(positions, id).y;
  const x = (id: string) => at(positions, id).x;
  near(y('project:crm'), y('sales.lead') + ORG_LEVEL);
  near(y('crm.coder'), y('project:crm') + ORG_LEVEL);
  near(y('crm.analyst'), y('project:crm') + ORG_LEVEL);
  near(x('project:crm'), (x('crm.coder') + x('crm.analyst')) / 2);
});
