/**
 * The glints between agents that talk: the routes they take (the tree, or a
 * gentle arc when the tree does not join the two), the node a message's name
 * lands on, the delegations read off the missions list, the look ported from
 * the validated prototype (sizes and pace in screen pixels, two glints per
 * message, one ring on the last), and the layer itself driven frame by frame
 * in a DOM.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GraphLink } from './canvas-constellation';
import {
  BEAM, arcControl, beamRoute, delegationsUnderWay, directArc, glintMetrics, resolveShownNode, ringAt, screenUnit,
  traceAlpha, treeRoute, trimLine, volley, type BeamGraph,
} from './canvas-beams';

const link = (source: string, target: string): GraphLink => ({ source, target });

test('treeRoute climbs to the common manager, then goes down', () => {
  const links = [link('main', 'lead'), link('lead', 'coder'), link('lead', 'reviewer'), link('main', 'other')];
  const steps = treeRoute('coder', 'reviewer', links)!;
  assert.deepEqual(steps.map((s) => `${s.link.source}>${s.link.target}${s.up ? '^' : 'v'}`), ['lead>coder^', 'lead>reviewerv']);
  assert.equal(treeRoute('coder', 'other', links)!.length, 3);
});

test('two agents the tree does not join get a direct beam, not none', () => {
  // Two project leads of one workspace whose manager is not drawn: two roots.
  const links = [link('site.main', 'site.coder'), link('mail.main', 'mail.coder')];
  assert.equal(treeRoute('site.main', 'mail.main', links), null);
  assert.deepEqual(beamRoute('site.main', 'mail.main', links), { kind: 'direct' });
  assert.deepEqual(beamRoute('site.coder', 'mail.coder', []), { kind: 'direct' });
  assert.equal(beamRoute('site.coder', 'site.main', links).kind, 'tree');
  // Both agents behind one fold: the node itself flares.
  assert.deepEqual(beamRoute('site.main', 'site.main', links), { kind: 'here' });
});

test('a message names an agent: its node, its fold, its name in another case, or the main agent', () => {
  const shown = new Map([['timon.main', 1], ['TIMON.librarian', 1], ['hq.main', 1]]);
  const hidden = new Map([['timon.coder', 'timon.main']]);
  assert.equal(resolveShownNode('TIMON.librarian', shown, hidden, 'hq.main'), 'TIMON.librarian');
  assert.equal(resolveShownNode('timon.librarian', shown, hidden, 'hq.main'), 'TIMON.librarian');
  assert.equal(resolveShownNode('timon.coder', shown, hidden, 'hq.main'), 'timon.main', 'a folded agent lands on its fold');
  assert.equal(resolveShownNode('Timon.Coder', shown, hidden, 'hq.main'), 'timon.main');
  assert.equal(resolveShownNode('_main', shown, hidden, 'hq.main'), 'hq.main');
  assert.equal(resolveShownNode('orchestrator-wake', shown, hidden, 'hq.main'), null, 'a system sender is no node');
  assert.equal(resolveShownNode('_main', shown, hidden, null), null);
});

test('a delegation is read from parent_agent, or from the launching mission when the daemon does not send it', () => {
  const missions = [
    { id: 'pilot', agent_name: 'timon.main', status: 'running', turn_active: false },
    { id: 'a', agent_name: 'timon.coder', status: 'running', parent_agent: 'timon.main', turn_active: true },
    { id: 'b', agent_name: 'timon.reviewer', status: 'running', parent_mission_id: 'pilot', liveness: 'working' },
    // Between two turns, finished, or launched by itself: no exchange.
    { id: 'c', agent_name: 'timon.merger', status: 'running', parent_agent: 'timon.main', turn_active: false, liveness: 'idle' },
    { id: 'd', agent_name: 'timon.ops', status: 'completed', parent_agent: 'timon.main', turn_active: true },
    { id: 'e', agent_name: 'timon.main', status: 'running', parent_mission_id: 'pilot', turn_active: true },
    { id: 'f', agent_name: 'timon.release', status: 'running', parent_mission_id: 'gone', turn_active: true },
  ];
  assert.deepEqual(delegationsUnderWay(missions), [
    { from: 'timon.main', to: 'timon.coder' },
    { from: 'timon.main', to: 'timon.reviewer' },
  ]);
});

test('the glint keeps 34 px, 2 px and 260 px a second on screen at every zoom', () => {
  for (const zoom of [0.1, 0.3, 1, 2.5]) {
    const m = glintMetrics(zoom);
    assert.ok(Math.abs(m.length * zoom - 34) < 1e-9, `length at ${zoom}`);
    assert.ok(Math.abs(m.width * zoom - 2) < 1e-9, `width at ${zoom}`);
    assert.ok(Math.abs(m.speed * zoom - 260) < 1e-9, `speed at ${zoom}`);
    assert.ok(Math.abs(m.traceWidth * zoom - 1.5) < 1e-9, `trace at ${zoom}`);
    assert.ok(Math.abs(m.rimGap * zoom - 3) < 1e-9, `rim gap at ${zoom}`);
  }
  // A long route takes longer: the pace does not depend on the length.
  assert.equal(BEAM.speed, 260);
  assert.equal(screenUnit(0), 1);
  assert.equal(screenUnit(Number.NaN), 1);
});

test('a message sends two glints 0.16 s apart, a delegation one; only the last opens the ring', () => {
  assert.deepEqual(volley('message'), [{ delayMs: 0, last: false }, { delayMs: 160, last: true }]);
  assert.deepEqual(volley('delegation'), [{ delayMs: 0, last: true }]);
  assert.equal(BEAM.delegationGapMs, 2400);
});

test('the trace lights faintly while the glint runs, then fades over 0.8 s', () => {
  assert.equal(traceAlpha(-1, true), 0.16);
  assert.ok(Math.abs(traceAlpha(-1, false) - 0.128) < 1e-9, 'a touch fainter on a light page');
  assert.ok(Math.abs(traceAlpha(400, true) - 0.08) < 1e-9);
  assert.equal(traceAlpha(800, true), 0);
  assert.equal(traceAlpha(5000, false), 0);
});

test('the ring opens once, from 3 to 12 px out of the disc, easing out and thinning', () => {
  assert.deepEqual(ringAt(0, true), { gap: 3, width: 2, alpha: 0.7 });
  assert.equal(ringAt(0, false)!.alpha, 0.8);
  const half = ringAt(0.5, true)!;
  assert.ok(Math.abs(half.gap - (3 + 9 * 0.875)) < 1e-9, 'ease-out cubic');
  assert.ok(Math.abs(half.width - 1.25) < 1e-9);
  assert.ok(Math.abs(half.alpha - 0.35) < 1e-9);
  assert.equal(ringAt(1, true)!.gap, 12);
  assert.equal(ringAt(1.01, true), null);
});

test('the arc between two trees bends square to its way by 18 % of the distance', () => {
  assert.deepEqual(arcControl([0, 0], [200, 0]), [100, 36]);
  assert.deepEqual(arcControl([0, 0], [0, 100]), [-18, 50]);
  assert.equal(arcControl([5, 5], [5, 5]), null);
  const pts = directArc([0, 0], [200, 0], 25, 25);
  assert.ok(Math.abs(Math.hypot(...pts[0]!) - 25) < 1e-6, 'starts at the sender\'s rim gap');
  assert.ok(Math.abs(Math.hypot(pts.at(-1)![0] - 200, pts.at(-1)![1]) - 25) < 1e-6, 'ends at the receiver\'s');
  assert.ok(pts.some(([, y]) => y > 15), 'the arc leaves the straight line');
  assert.deepEqual(directArc([0, 0], [30, 0], 20, 20), [], 'two discs that touch: no room for it');
});

test('a way is cut at the edge of its two discs, never under them', () => {
  const cut = trimLine([[0, 0], [0, 100], [100, 100]], [0, 0], 25, [100, 100], 25);
  assert.deepEqual(cut, [[0, 25], [0, 100], [75, 100]]);
  assert.deepEqual(trimLine([[0, 0], [10, 0]], [0, 0], 25, [10, 0], 25), []);
});

/* ─── the layer, frame by frame ─── */

async function setup(options: { dark?: boolean; reducedMotion?: boolean } = {}) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM(
    `<html class="${options.dark ? 'dark' : ''}"><body><svg id="graph"><g id="viewport"><path id="l1"/><path id="l2"/><g id="beams"/></g></svg></body></html>`,
    { pretendToBeVisual: true },
  );
  const queue: FrameRequestCallback[] = [];
  const install = (key: string, value: unknown) => Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  if (options.reducedMotion) {
    Object.defineProperty(dom.window, 'matchMedia', {
      value: () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }),
      configurable: true,
    });
  }
  install('window', dom.window);
  install('MutationObserver', dom.window.MutationObserver);
  install('requestAnimationFrame', (cb: FrameRequestCallback) => { queue.push(cb); return queue.length; });
  install('cancelAnimationFrame', () => {});
  const doc = dom.window.document;
  const layer = doc.getElementById('beams') as unknown as SVGGElement;
  const paths = { l1: doc.getElementById('l1') as unknown as SVGPathElement, l2: doc.getElementById('l2') as unknown as SVGPathElement };
  const nodes = new Map<string, [number, number]>([
    ['lead', [0, 0]], ['coder', [-300, 300]], ['reviewer', [300, 300]], ['other', [900, 0]],
  ]);
  const links = [link('lead', 'coder'), link('lead', 'reviewer')];
  let zoom = 1;
  const graph: BeamGraph = {
    links: () => links,
    shownAs: (agent) => (nodes.has(agent) ? agent : null),
    centre: (id) => nodes.get(id) ?? null,
    radius: () => 22,
    zoom: () => zoom,
    linkPoints: (l) => [nodes.get(String(l.source))!, nodes.get(String(l.target))!],
    linkElement: (l) => (l === links[0] ? paths.l1 : paths.l2),
    gesturing: () => false,
  };
  let clock = performance.now();
  const { beamLayer } = await import('./canvas-beams');
  const beams = beamLayer(layer, graph);
  /** Runs the pending frame `n` times, 20 ms apart. */
  const frames = (n: number) => {
    for (let i = 0; i < n; i++) {
      clock += 20;
      const cb = queue.shift();
      if (!cb) return i;
      cb(clock);
    }
    return n;
  };
  return {
    beams, layer, paths, frames, setZoom: (k: number) => { zoom = k; }, pending: () => queue.length,
    /** Starts the frame clock where the layer took its first reading. */
    sync: () => { clock = performance.now(); },
    glints: () => Array.from(layer.querySelectorAll('.beam-glint')),
    rings: () => Array.from(layer.querySelectorAll('.beam-ring')),
    done: () => { beams.dispose(); dom.window.close(); },
  };
}

const drawn = (el: Element) => !!el.getAttribute('d');

test('a message along the tree sends two glints, lights its trace and opens one ring on the receiver', async () => {
  const t = await setup({ dark: true });
  try {
    t.beams.message('coder', 'reviewer');
    t.sync();
    assert.equal(t.pending(), 1, 'the loop wakes at once');
    assert.equal(t.glints().length, 2, 'two glints, no more');
    t.frames(4);
    const [first, second] = t.glints();
    assert.ok(drawn(first!), 'the first glint left');
    assert.ok(!drawn(second!), 'the second waits 0.16 s');
    t.frames(8);
    assert.ok(drawn(t.glints()[1]!), 'then it leaves too');
    const trace = t.layer.querySelector('.beam-trace')!;
    assert.ok(drawn(trace), 'the stretch travelled lights');
    assert.equal(trace.getAttribute('stroke-opacity'), '0.16');
    assert.equal(trace.getAttribute('stroke-width'), '1.5');
    assert.equal(t.glints()[0]!.getAttribute('stroke-width'), '2');
    assert.ok(!t.paths.l1.classList.contains('beam-lit') && !t.paths.l2.classList.contains('beam-lit'), 'no separate brightening of the branches');
    // About 800 graph units at 260 a second: the first glint lands near 3.1 s, the second 0.16 s later.
    let frame = 12;
    while (frame < 300 && t.rings().length === 0) { t.frames(1); frame++; }
    assert.ok(frame > 160 && frame < 170, `the ring opens when the second glint lands, frame ${frame}`);
    assert.equal(t.rings().length, 1, 'one ring, for the volley');
    const ring = t.rings()[0]!;
    assert.equal(ring.getAttribute('cx'), '300');
    assert.equal(ring.getAttribute('cy'), '300');
    const r = Number(ring.getAttribute('r'));
    assert.ok(r >= 25 && r < 27, `it starts 3 px out of the disc, got ${r}`);
    t.frames(20);
    assert.ok(Number(t.rings()[0]!.getAttribute('r')) > r, 'and opens');
    t.frames(200);
    assert.equal(t.rings().length, 0, 'it opens once');
    assert.equal(t.layer.querySelectorAll('.beam-glint, .beam-trace').length, 0, 'it all lands and fades');
    assert.equal(t.pending(), 0, 'then the loop stops');
  } finally {
    t.done();
  }
});

test('a message between two agents the tree does not join travels on an arc only its glint draws', async () => {
  const t = await setup();
  try {
    t.beams.message('reviewer', 'other');
    t.sync();
    t.frames(12);
    assert.equal(t.glints().length, 2);
    assert.ok(drawn(t.glints()[0]!), 'a glint leaves');
    assert.equal(t.layer.querySelector('.beam-trace')!.getAttribute('stroke-opacity'), '0.128', 'fainter trace on a light page');
    assert.ok(!t.paths.l1.classList.contains('beam-lit') && !t.paths.l2.classList.contains('beam-lit'), 'no track is lit');
  } finally {
    t.done();
  }
});

test('a message from an agent off the canvas draws nothing and wakes nothing', async () => {
  const t = await setup();
  try {
    t.beams.message('orchestrator-wake', 'lead');
    assert.equal(t.pending(), 0);
    assert.equal(t.glints().length, 0);
  } finally {
    t.done();
  }
});

test('zoomed out, the glint is drawn larger in graph units so it keeps 34 px by 2 px on screen', async () => {
  const t = await setup();
  try {
    t.setZoom(0.5);
    t.beams.message('coder', 'reviewer');
    t.sync();
    t.frames(10);
    const glint = t.glints()[0]!;
    assert.equal(glint.getAttribute('stroke-width'), '4');
    const gradient = t.layer.querySelector('linearGradient')!;
    const span = Math.hypot(
      Number(gradient.getAttribute('x2')) - Number(gradient.getAttribute('x1')),
      Number(gradient.getAttribute('y2')) - Number(gradient.getAttribute('y1')),
    );
    assert.ok(Math.abs(span - 68) < 0.1, `68 graph units at zoom 0.5, got ${span}`);
  } finally {
    t.done();
  }
});

test('a delegation sends one glint every 2.4 s, each opening the ring, until it ends', async () => {
  const t = await setup();
  try {
    t.beams.setDelegations([{ from: 'lead', to: 'coder' }]);
    t.sync();
    t.frames(2);
    assert.equal(t.glints().length, 1, 'one glint at a time');
    let rings = 0;
    let wasRinging = false;
    for (let i = 0; i < 240; i++) {
      t.frames(1);
      const ringing = t.rings().length > 0;
      if (ringing && !wasRinging) rings++;
      wasRinging = ringing;
    }
    assert.equal(rings, 2, 'two beats in about 4.8 s, one ring each');
    t.beams.setDelegations([]);
    t.frames(400);
    assert.equal(t.glints().length, 0);
    assert.equal(t.pending(), 0);
  } finally {
    t.done();
  }
});

test('for less motion nothing travels: the branches between the two agents light for a moment', async () => {
  const t = await setup({ reducedMotion: true });
  try {
    t.beams.message('coder', 'reviewer');
    assert.equal(t.glints().length, 0);
    assert.equal(t.pending(), 0, 'no loop');
    assert.ok(t.paths.l1.classList.contains('beam-lit') && t.paths.l2.classList.contains('beam-lit'));
  } finally {
    t.done();
  }
});
