import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentsCanvasScene, CanvasNode } from '@/lib/agents-canvas-style';
import { ELBOW_RADIUS, elbowBars, elbowDrawing, elbowPath, elbowPoints, roundedPath, type ElbowNode } from './canvas-elbow-links';
import { ORG_COLUMN, ORG_LEVEL, orgChartArrangement } from './canvas-arrangements';

type Point = readonly [number, number];

/** Every segment is vertical or horizontal. */
function assertRightAngles(points: readonly Point[]): Point[] {
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1]!;
    const [bx, by] = points[i]!;
    assert.ok(ax === bx || ay === by, `segment ${i} of ${JSON.stringify(points)} is slanted`);
  }
  return [...points];
}

const at = (x: number, y: number, isMain = false): ElbowNode => ({ x, y, isMain });

test('a report one level down: down under the caption, across on the bar, down onto the report', () => {
  const boss = at(100, 0);
  const report = at(212, 128);
  const points = assertRightAngles(elbowPoints(boss, report, 70));
  assert.deepEqual(points, [[100, 43], [100, 70], [212, 70], [212, 103]]);
});

test('a report right under its manager is joined by one vertical segment', () => {
  const points = assertRightAngles(elbowPoints(at(100, 0), at(100.5, 128)));
  assert.deepEqual(points, [[100, 43], [100, 103]]);
});

test('the line leaves the main agent under its larger caption', () => {
  const [start] = assertRightAngles(elbowPoints(at(0, 0, true), at(0, 128)));
  assert.deepEqual(start, [0, 59]);
});

test('siblings hang from one bar, set by the highest of them', () => {
  const boss = at(0, 0);
  const left = at(-112, 128);
  const right = at(112, 128);
  const dragged = at(0, 300);
  const bars = elbowBars([{ source: boss, target: left }, { source: boss, target: right }, { source: boss, target: dragged }]);
  assert.equal(bars.get(boss), (43 + 103) / 2);
  const bar = bars.get(boss)!;
  for (const report of [left, right, dragged]) {
    const points = assertRightAngles(elbowPoints(boss, report, bar));
    if (points.length > 2) assert.equal(points[1]![1], bar, 'every elbow turns on the shared bar');
  }
});

test('a report dragged beside or above its manager still gets right angles, clear of both discs', () => {
  const boss = at(0, 0);
  for (const report of [at(200, 0), at(200, 10), at(200, -150), at(200, 60), at(-200, -10), at(10, -200)]) {
    const points = assertRightAngles(elbowPoints(boss, report));
    assert.ok(points.length >= 2, `a link to ${report.x},${report.y}`);
    // Neither end starts inside a disc.
    for (const [node, point] of [[boss, points[0]!], [report, points.at(-1)!]] as const) {
      assert.ok(Math.hypot(point[0] - node.x!, point[1] - node.y!) >= 25, `${JSON.stringify(points)} starts or ends inside a disc`);
    }
  }
});

test('two discs on top of each other get no line', () => {
  assert.deepEqual(elbowPoints(at(0, 0), at(4, 6)), []);
  assert.equal(elbowPath(at(0, 0), at(4, 6)), '');
});

test('managers without a report below them have no bar', () => {
  const boss = at(0, 0);
  assert.equal(elbowBars([{ source: boss, target: at(300, 0) }]).has(boss), false);
});

function node(id: string, props: Partial<CanvasNode> = {}): CanvasNode {
  return { id, name: id, kind: 'agent', project: null, workspace: null, state: 'idle', hidden: false, folded: false, hiddenCount: 0, pinned: false, ...props };
}

test('on the org chart, every reporting line is a right-angle connector and siblings share a bar', () => {
  const scene: AgentsCanvasScene = {
    nodes: [
      node('chief', { kind: 'main' }),
      node('north.lead', { workspace: 'north' }),
      node('north.one', { workspace: 'north' }),
      node('north.two', { workspace: 'north' }),
      node('north.deep', { workspace: 'north' }),
      node('solo'),
    ],
    links: [
      { source: 'chief', target: 'solo' },
      { source: 'north.lead', target: 'north.one' },
      { source: 'north.lead', target: 'north.two' },
      { source: 'north.one', target: 'north.deep' },
    ],
    workspaces: [{ key: 'north', label: 'North', color: null, target: 'north.lead' }],
    projects: [],
    workspace: null,
  };
  const { positions } = orgChartArrangement(scene, { x: 0, y: 0, width: 1200, height: 800 });
  const nodes = new Map(scene.nodes.map((n) => [n.id, { ...positions.get(n.id)!, isMain: n.kind === 'main' }]));
  const links = scene.links.map((link) => ({ source: nodes.get(link.source)!, target: nodes.get(link.target)! }));
  const bars = elbowBars(links);
  const paths = links.map((link) => assertRightAngles(elbowPoints(link.source, link.target, bars.get(link.source))));
  // The chart's own spacing: a report one level and an exact number of half columns away.
  assert.equal(nodes.get('north.one')!.y - nodes.get('north.lead')!.y, ORG_LEVEL);
  assert.equal(Math.abs(nodes.get('north.one')!.x - nodes.get('north.lead')!.x), ORG_COLUMN / 2);
  // A lone report stands under its manager: one vertical segment.
  assert.equal(paths[3]!.length, 2);
  // The main agent stands above the middle of the chart, away from its free report: an elbow.
  assert.equal(paths[0]!.length, 4);
  // The two siblings turn on the same bar, halfway between the levels.
  const [one, two] = [paths[1]!, paths[2]!];
  assert.equal(one[1]![1], two[1]![1]);
  assert.equal(one[0]![0], two[0]![0], 'both leave the manager at the same point');
});

// ---- Rounded turns ----

type Drawn = { lines: [Point, Point][]; arcs: { from: Point; to: Point; r: number; sweep: number }[] };

/** The straight stretches and the arcs of a path made of M, L and A commands; fails on anything else. */
function parse(d: string): Drawn {
  const tokens = d.trim().split(/\s+/);
  const drawn: Drawn = { lines: [], arcs: [] };
  let at: Point | null = null;
  for (let i = 0; i < tokens.length;) {
    const command = tokens[i];
    if (command === 'M' || command === 'L') {
      const point: Point = [Number(tokens[i + 1]), Number(tokens[i + 2])];
      assert.ok(command === 'M' ? at === null : at !== null, `M first, once, in ${d}`);
      if (command === 'L') drawn.lines.push([at!, point]);
      at = point;
      i += 3;
    } else if (command === 'A') {
      const r = Number(tokens[i + 1]);
      assert.equal(tokens[i + 2], tokens[i + 1], 'a circular arc');
      const to: Point = [Number(tokens[i + 6]), Number(tokens[i + 7])];
      drawn.arcs.push({ from: at!, to, r, sweep: Number(tokens[i + 5]) });
      at = to;
      i += 8;
    } else assert.fail(`unexpected command ${command} in ${d}`);
  }
  return drawn;
}

/** Stroke width of `.link`: what each piece covers on either side of its line. */
const HALF = 0.75;
type Box = { x0: number; x1: number; y0: number; y1: number };

/**
 * What a path paints, as boxes: each straight stretch with butt ends, each
 * arc the box between its two ends (a quarter circle stays inside it),
 * widened by half the stroke.
 */
function boxes(d: string, arcsToo = true): Box[] {
  const { lines, arcs } = parse(d);
  const out: Box[] = [];
  for (const [a, b] of lines) {
    assert.ok(a[0] === b[0] || a[1] === b[1], `straight stretches are vertical or horizontal in ${d}`);
    const vertical = a[0] === b[0];
    out.push({
      x0: Math.min(a[0], b[0]) - (vertical ? HALF : 0), x1: Math.max(a[0], b[0]) + (vertical ? HALF : 0),
      y0: Math.min(a[1], b[1]) - (vertical ? 0 : HALF), y1: Math.max(a[1], b[1]) + (vertical ? 0 : HALF),
    });
  }
  for (const { from, to } of arcsToo ? arcs : []) {
    out.push({ x0: Math.min(from[0], to[0]) - HALF, x1: Math.max(from[0], to[0]) + HALF, y0: Math.min(from[1], to[1]) - HALF, y1: Math.max(from[1], to[1]) + HALF });
  }
  return out;
}

/**
 * Two paths paint over each other when their boxes overlap by more than
 * rounding. With `crossings`, two lines may cross, or touch at a turn a hair
 * after they part: an overlap no longer than the stroke is wide either way.
 * What stays refused is a run painted twice along a line, so only the
 * straight stretches count then (an arc's box would take a crossing near a
 * turn for a run).
 */
function assertPaintedOnce(paths: readonly string[], crossings = false) {
  const allowed = crossings ? 2 * HALF + 0.02 : 0.02;
  const all = paths.map((d) => boxes(d, !crossings));
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      for (const a of all[i]!) {
        for (const b of all[j]!) {
          const across = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
          const down = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
          assert.ok(across <= 0.02 || down <= 0.02 || (across <= allowed && down <= allowed), `"${paths[i]}" and "${paths[j]}" paint the same place (${across.toFixed(2)} × ${down.toFixed(2)})`);
        }
      }
    }
  }
}

test('a turn is rounded by a quarter circle, the line keeps its ends', () => {
  assert.equal(roundedPath([[0, 0], [0, 30], [40, 30]]), `M 0 0 L 0 ${30 - ELBOW_RADIUS} A ${ELBOW_RADIUS} ${ELBOW_RADIUS} 0 0 0 ${ELBOW_RADIUS} 30 L 40 30`);
  // Right then down turns the other way.
  assert.equal(parse(roundedPath([[0, 0], [40, 0], [40, 30]])).arcs[0]!.sweep, 1);
});

test('a line that goes on straight gets no arc', () => {
  assert.equal(roundedPath([[0, 0], [0, 10], [0, 20]]), 'M 0 0 L 0 20');
});

test('the radius stays within half of each segment around the turn', () => {
  // A report 3 px aside: two turns 3 px apart share the stretch between them, and never overlap.
  const { lines, arcs } = parse(roundedPath([[0, 0], [0, 30], [3, 30], [3, 60]]));
  assert.deepEqual(arcs.map((arc) => arc.r), [1.5, 1.5]);
  assert.deepEqual(arcs[0]!.to, arcs[1]!.from);
  assert.ok(lines.every(([a, b]) => a[0] === b[0] || a[1] === b[1]));
  // A short stub keeps a straight piece of half its length.
  assert.equal(parse(roundedPath([[0, 0], [0, 4], [50, 4]])).arcs[0]!.r, 2);
});

test('a lone report gets one path with its two turns rounded; one on the axis, one straight segment', () => {
  const elbow = parse(elbowPath(at(100, 0), at(212, 128), 70));
  assert.equal(elbow.arcs.length, 2);
  assert.ok(elbow.arcs.every((arc) => arc.r === ELBOW_RADIUS));
  assert.equal(elbowPath(at(100, 0), at(100.5, 128)), 'M 100 43 L 100 103');
});

// ---- Each stretch painted once ----

type Named = ElbowNode & { id: string };
const node2 = (id: string, x: number, y: number, isMain = false): Named => ({ id, x, y, isMain });

/** The whole drawing of a set of links: every path it paints, and for each link the paths that carry it. */
function draw(links: { source: Named; target: Named }[]) {
  const drawing = elbowDrawing(links, (node) => node.id);
  const paths = [...[...drawing.own.values()].filter(Boolean), ...drawing.shared.map((piece) => piece.d)];
  return { drawing, paths };
}

/**
 * Every link is still drawn end to end: each point of its route lies on a
 * path that carries this link (its own, or a shared one listing it), so the
 * tint and the focus of a stretch are those of the links along it.
 */
function assertEachLinkWhole(links: { source: Named; target: Named }[], slack = 0.02) {
  const { drawing } = draw(links);
  const bars = elbowBars(links);
  for (const link of links) {
    const carriers = [drawing.own.get(link) ?? '', ...drawing.shared.filter((piece) => piece.links.includes(link)).map((piece) => piece.d)].filter(Boolean);
    const painted = carriers.flatMap((d) => boxes(d));
    const route = elbowPoints(link.source, link.target, bars.get(link.source));
    for (let i = 1; i < route.length; i++) {
      const [ax, ay] = route[i - 1]!;
      const [bx, by] = route[i]!;
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 0.5));
      for (let s = 0; s <= steps; s++) {
        const x = ax + ((bx - ax) * s) / steps;
        const y = ay + ((by - ay) * s) / steps;
        assert.ok(painted.some((b) => x >= b.x0 - slack && x <= b.x1 + slack && y >= b.y0 - slack && y <= b.y1 + slack),
          `${link.source.id}→${link.target.id} has a gap at ${x.toFixed(2)},${y.toFixed(2)}`);
      }
    }
  }
}

test('three reports on the same side: the trunk and the bar they share are painted once', () => {
  const boss = node2('boss', 0, 0);
  const links = [node2('a', 112, 128), node2('b', 224, 128), node2('c', 336, 128)].map((target) => ({ source: boss, target }));
  const { drawing, paths } = draw(links);
  assertPaintedOnce(paths);
  assertEachLinkWhole(links);
  // Trunk and first stretch of the bar serve all three, the next stretch the two beyond.
  assert.deepEqual(drawing.shared.map((piece) => piece.links.map((link) => link.target.id)), [['a', 'b', 'c'], ['b', 'c']]);
  // The trunk turns into the bar inside one path: that turn is rounded; so is the last report's own turn.
  assert.equal(parse(drawing.shared[0]!.d).arcs.length, 1);
  assert.equal(parse(drawing.own.get(links[2]!)!).arcs.length, 1);
  // The inner reports only drop from the bar's lower edge.
  assert.equal(drawing.own.get(links[0]!), 'M 112 73.75 L 112 103');
});

test('the check catches a stretch painted twice: one full path per report repaints the trunk', () => {
  const boss = node2('boss', 0, 0);
  const targets = [node2('a', 112, 128), node2('b', 224, 128)];
  const bar = elbowBars(targets.map((target) => ({ source: boss, target }))).get(boss);
  assert.throws(() => assertPaintedOnce(targets.map((target) => elbowPath(boss, target, bar))), /paint the same place/);
});

test('reports on both sides and one on the axis: each stretch once, branches abut', () => {
  const boss = node2('boss', 0, 0);
  const links = [node2('l2', -224, 128), node2('l1', -112, 128), node2('mid', 0.4, 128), node2('r1', 112, 128), node2('r2', 224, 140)]
    .map((target) => ({ source: boss, target }));
  const { drawing, paths } = draw(links);
  assertPaintedOnce(paths);
  assertEachLinkWhole(links);
  const trunk = drawing.shared.find((piece) => piece.key === 'boss:bottom:down')!;
  assert.equal(trunk.links.length, 5);
  // The trunk goes on straight into the report on the axis: no turn, one straight line down.
  assert.equal(drawing.own.get(links[2]!), 'M 0 73 L 0 103');
  // The bar leaves the side of that line, from its edge.
  assert.match(drawing.shared.find((piece) => piece.key === 'boss:bottom:down.right')!.d, /^M 0\.75 73 /);
  assert.match(drawing.shared.find((piece) => piece.key === 'boss:bottom:down.left')!.d, /^M -0\.75 73 /);
});

test('reports on both sides only: the trunk stops at the bar, which runs on both ways', () => {
  const boss = node2('boss', 0, 0, true);
  const links = [node2('l', -112, 128), node2('r', 112, 128), node2('rr', 224, 128)].map((target) => ({ source: boss, target }));
  const { drawing, paths } = draw(links);
  assertPaintedOnce(paths);
  assertEachLinkWhole(links);
  const bar = (59 + 103) / 2;
  assert.equal(drawing.shared.find((piece) => piece.key === 'boss:bottom:down')!.d, `M 0 59 L 0 ${bar - 0.75}`);
});

test('reports a few pixels aside: the turns shrink to fit and nothing overlaps', () => {
  const boss = node2('boss', 0, 0);
  const links = [node2('near', 3, 128), node2('far', 12, 128), node2('left', -4, 128)].map((target) => ({ source: boss, target }));
  const { drawing, paths } = draw(links);
  assertPaintedOnce(paths);
  assertEachLinkWhole(links);
  // Bounded by half the stretch along the bar: 4 px to the left report, 9 px between the two on the right.
  assert.deepEqual(parse(drawing.own.get(links[2]!)!).arcs.map((arc) => arc.r), [2]);
  assert.deepEqual(parse(drawing.own.get(links[1]!)!).arcs.map((arc) => arc.r), [4.5]);
});

test('a report dragged beside its manager keeps its own line next to the shared bar', () => {
  const boss = node2('boss', 0, 0);
  const links = [node2('a', -112, 128), node2('b', 112, 128), node2('side', 300, 10)].map((target) => ({ source: boss, target }));
  const { drawing, paths } = draw(links);
  assertPaintedOnce(paths);
  assert.ok(drawing.shared.every((piece) => !piece.links.includes(links[2]!)), 'the dragged report shares nothing');
});

test('the whole org chart is painted once, stretch by stretch', () => {
  const scene: AgentsCanvasScene = {
    nodes: [
      node('chief', { kind: 'main' }),
      ...['n.lead', 'n.alpha', 'n.beta', 'n.gamma', 'n.scout', 'n.one', 'n.two'].map((id) => node(id, { workspace: 'north' })),
      ...['s.lead', 's.solo'].map((id) => node(id, { workspace: 'south' })),
      node('free'),
    ],
    links: [
      { source: 'chief', target: 'n.lead' }, { source: 'chief', target: 's.lead' }, { source: 'chief', target: 'free' },
      { source: 'n.lead', target: 'n.alpha' }, { source: 'n.lead', target: 'n.beta' }, { source: 'n.lead', target: 'n.gamma' },
      { source: 'n.alpha', target: 'n.scout' }, { source: 'n.beta', target: 'n.one' }, { source: 'n.beta', target: 'n.two' },
      { source: 's.lead', target: 's.solo' },
    ],
    workspaces: [
      { key: 'north', label: 'North', color: null, target: 'n.lead' },
      { key: 'south', label: 'South', color: null, target: 's.lead' },
    ],
    projects: [],
    workspace: null,
  };
  const { positions } = orgChartArrangement(scene, { x: 0, y: 0, width: 1400, height: 900 });
  const nodes = new Map(scene.nodes.map((n) => [n.id, { id: n.id, ...positions.get(n.id)!, isMain: n.kind === 'main' }]));
  const links = scene.links.map((link) => ({ source: nodes.get(link.source)!, target: nodes.get(link.target)! }));
  const { drawing, paths } = draw(links);
  assertPaintedOnce(paths);
  assertEachLinkWhole(links);
  assert.ok(drawing.shared.length >= 3, 'the managers with several reports share their trunks');
});

// ---- Reports dragged off the chart's layout ----

test('two reports dragged beside and above their manager share the line out of its side', () => {
  const boss = node2('boss', 0, 0);
  const links = [node2('near', 150, -120), node2('far', 320, -60)].map((target) => ({ source: boss, target }));
  const { drawing, paths } = draw(links);
  assertPaintedOnce(paths);
  assertEachLinkWhole(links);
  // Out of the right side once, as far as the nearer report; the farther one goes on from there.
  assert.deepEqual(drawing.shared.map((piece) => [piece.key, piece.links.map((link) => link.target.id)]), [['boss:right:right', ['near', 'far']]]);
  assert.equal(drawing.shared[0]!.d, 'M 25 0 L 150 0');
  // The nearer report goes up from the shared line's upper edge.
  assert.match(drawing.own.get(links[0]!)!, /^M 150 -0\.75 L 150 /);
  assert.match(drawing.own.get(links[1]!)!, /^M 150 0 L /);
  // The check catches the old drawing, one full path per report out of the side.
  assert.throws(() => assertPaintedOnce(links.map((link) => elbowPath(link.source, link.target)), true), /paint the same place/);
});

test('two reports dragged onto their manager\'s axis: the farther line takes the nearer one in', () => {
  const boss = node2('boss', 0, 0);
  const links = [node2('near', 160, 0), node2('far', 340, 0.5)].map((target) => ({ source: boss, target }));
  const { drawing, paths } = draw(links);
  assertPaintedOnce(paths);
  assertEachLinkWhole(links);
  assert.equal(drawing.shared.length, 1);
  assert.deepEqual(drawing.shared[0]!.links, links);
  // The nearer report's whole line is the shared stretch.
  assert.equal(drawing.own.get(links[0]!), '');
});

test('reports level with their manager on one side, a few pixels apart, share the line until the first step', () => {
  const boss = node2('boss', 0, 0);
  const links = [node2('a', 200, 12), node2('b', 260, -14), node2('c', 420, 6)].map((target) => ({ source: boss, target }));
  const { drawing, paths } = draw(links);
  assertPaintedOnce(paths);
  assertEachLinkWhole(links);
  assert.deepEqual(drawing.shared.map((piece) => piece.links.length), [3, 2]);
});

test('reports dragged on both sides and below at once: each tree is painted once and the trees never overlap', () => {
  const boss = node2('boss', 0, 0);
  const links = [
    node2('l', -112, 128), node2('r', 112, 128), node2('axis', 0, 260),
    node2('east1', 200, -90), node2('east2', 330, 10),
    node2('west1', -210, 5), node2('west2', -360, 40),
    node2('up1', 4, -140), node2('up2', 1, -280),
  ].map((target) => ({ source: boss, target }));
  const { drawing, paths } = draw(links);
  assertPaintedOnce(paths);
  assertEachLinkWhole(links);
  const keys = drawing.shared.map((piece) => piece.key);
  assert.equal(new Set(keys).size, keys.length, 'one key per shared piece');
  for (const side of ['bottom', 'right', 'left', 'top']) {
    assert.ok(keys.some((key) => key.startsWith(`boss:${side}:`)), `the lines out of the ${side} share a stretch`);
  }
});

test('two reports dragged into one column under the bar share the drop down to the nearer one', () => {
  const boss = node2('boss', 0, 0);
  const links = [node2('a', -112, 128), node2('upper', 150, 128), node2('lower', 150, 260)].map((target) => ({ source: boss, target }));
  const { drawing, paths } = draw(links);
  assertPaintedOnce(paths);
  assertEachLinkWhole(links);
  assert.equal(drawing.own.get(links[1]!), '');
  assert.ok(drawing.shared.some((piece) => piece.links.length === 2 && piece.links.includes(links[1]!) && piece.links.includes(links[2]!)));
});

test('two reports dropped one under the other a pixel out of line share one drop', () => {
  const boss = node2('boss', 0, 0);
  const links = [node2('a', -112, 128), node2('upper', 150, 128), node2('lower', 151, 260)].map((target) => ({ source: boss, target }));
  const { drawing, paths } = draw(links);
  assertPaintedOnce(paths);
  assertEachLinkWhole(links, 2 * HALF);
  assert.equal(drawing.own.get(links[1]!), '');
  assert.match(drawing.own.get(links[2]!)!, /^M 150 103 L 150 235$/);
});

test('while a report is dragged round its manager and its sibling, no frame paints a stretch twice', () => {
  const boss = node2('boss', 0, 0);
  const sibling = node2('sibling', 180, -40);
  const below = node2('below', -112, 128);
  for (let angle = 0; angle < 360; angle += 7.5) {
    for (const radius of [60, 140, 181, 260]) {
      const rad = (angle * Math.PI) / 180;
      const dragged = node2('dragged', Math.round(radius * Math.cos(rad) * 100) / 100, Math.round(radius * Math.sin(rad) * 100) / 100);
      const links = [sibling, below, dragged].map((target) => ({ source: boss, target }));
      const { drawing, paths } = draw(links);
      // The dragged line may cross its sibling's: crossing is not running along it.
      assertPaintedOnce(paths, true);
      // A line that turns with a sibling's a hair earlier lands that hair off its own route.
      assertEachLinkWhole(links, 2 * HALF);
      const keys = drawing.shared.map((piece) => piece.key);
      assert.equal(new Set(keys).size, keys.length, `one key per shared piece at ${angle}°, ${radius}`);
    }
  }
});

test('a node scale below 1 keeps the stretches shared and painted once', () => {
  const boss = node2('boss', 0, 0);
  const links = [node2('near', 110, -60), node2('far', 230, -20), node2('l', -80, 90), node2('r', 80, 90)].map((target) => ({ source: boss, target }));
  const drawing = elbowDrawing(links, (n) => n.id, 0.6);
  assertPaintedOnce([...[...drawing.own.values()].filter(Boolean), ...drawing.shared.map((piece) => piece.d)]);
  assert.ok(drawing.shared.some((piece) => piece.key === 'boss:right:right'));
});
