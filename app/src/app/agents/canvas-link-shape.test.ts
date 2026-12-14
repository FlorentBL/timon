/**
 * The org chart draws its reporting lines at right angles; every other style
 * keeps the bowed rays. The renderer switches with the style on screen, and
 * the link and its flow overlay always share one path.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AgentsCanvasStyle } from '@/lib/agents-canvas-style';

async function setup() {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div><svg id="stage"><g id="links"></g><g id="flows"></g><g id="nodes"></g></svg>', { url: 'http://localhost/', pretendToBeVisual: true });
  const install = (key: string, value: unknown) => {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of [
    'window', 'self', 'document', 'navigator', 'HTMLElement', 'SVGElement', 'Element', 'Node', 'NodeFilter',
    'DocumentFragment', 'MutationObserver', 'CustomEvent', 'Event', 'getComputedStyle',
    'requestAnimationFrame', 'cancelAnimationFrame',
  ] as const) install(key, key === 'self' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  return dom;
}

test('the renderer draws right angles for the org chart and goes back to rays after it', async () => {
  const dom = await setup();
  const d3 = await import('d3');
  const { constellationRenderer } = await import('./canvas-constellation');
  type Node = import('./canvas-constellation').Node;
  const doc = dom.window.document;
  const layer = (id: string) => d3.select(doc.getElementById(id) as unknown as SVGGElement);
  const renderer = constellationRenderer({
    gLinks: layer('links'), gFlows: layer('flows'), gNodes: layer('nodes'),
    bindNodes: () => {}, updateMascots: () => {}, toggleNodeFold: () => {},
  });
  const agent = (id: string, x: number, y: number, isMain = false): Node => ({
    id, kind: 'agent', status: 'idle', lastAction: '', isMain, spawnedBy: null, model: '', tokIn: 0, tokOut: 0, cost: 0,
    spawnedAt: 0, events: 0, tools: [], log: [], active: false, x, y,
  });
  const chief = agent('chief', 0, 0, true);
  const left = agent('left', -112, 128);
  const right = agent('right', 112, 128);
  const links = [{ source: chief, target: left }, { source: chief, target: right }];
  const paths = () => Array.from(doc.querySelectorAll('path.link')).map((p) => p.getAttribute('d') ?? '');
  const flows = () => Array.from(doc.querySelectorAll('path.link-flow')).map((p) => p.getAttribute('d') ?? '');

  renderer.drawGraph([chief, left, right], links, new Set(), 12, new Set(), undefined, true);
  renderer.tick();
  assert.equal(paths().length, 2);
  for (const d of paths()) assert.match(d, /^M [\d.-]+ [\d.-]+( (L [\d.-]+ [\d.-]+|A [\d.]+ [\d.]+ 0 0 [01] [\d.-]+ [\d.-]+))+$/, `right angles and rounded turns only: ${d}`);
  assert.deepEqual(flows(), paths(), 'the flow overlay follows the same path');
  // The trunk both reports hang from is one shared stretch, with its own overlay.
  assert.equal(doc.querySelectorAll('path.link-shared').length, 1);
  assert.equal(doc.querySelectorAll('path.link-flow-shared').length, 1);

  renderer.drawGraph([chief, left, right], links, new Set());
  renderer.tick();
  for (const d of paths()) assert.match(d, / Q /, `a bowed ray again: ${d}`);
  assert.deepEqual(flows(), paths());
  assert.equal(doc.querySelectorAll('path.link-shared, path.link-flow-shared').length, 0, 'no shared stretch outside the org chart');
  for (const p of Array.from(doc.querySelectorAll('path.link'))) assert.equal(p.getAttribute('stroke-linecap'), 'round');
  renderer.dispose();
  dom.window.close();
});

test('on the org chart, a stretch shared by several reports is painted once, lit and focused with them', async () => {
  const dom = await setup();
  const d3 = await import('d3');
  const { constellationRenderer } = await import('./canvas-constellation');
  type Node = import('./canvas-constellation').Node;
  const doc = dom.window.document;
  const layer = (id: string) => d3.select(doc.getElementById(id) as unknown as SVGGElement);
  const renderer = constellationRenderer({
    gLinks: layer('links'), gFlows: layer('flows'), gNodes: layer('nodes'),
    bindNodes: () => {}, updateMascots: () => {}, toggleNodeFold: () => {},
  });
  const agent = (id: string, x: number, y: number, workspace: string | null = null): Node => ({
    id, kind: 'agent', status: 'idle', lastAction: '', isMain: false, spawnedBy: null, model: '', tokIn: 0, tokOut: 0, cost: 0,
    spawnedAt: 0, events: 0, tools: [], log: [], active: false, x, y, workspace,
  });
  // Three reports on the same side, two of them in North and one in South, under a lead in North.
  const lead = agent('lead', 0, 0, 'north');
  const reports = [agent('a', 112, 128, 'north'), agent('b', 224, 128, 'north'), agent('c', 336, 128, 'south')];
  const links = reports.map((target) => ({ source: lead, target }));
  const tone = (link: { target: string | Node }) => {
    const ws = (link.target as Node).workspace;
    return ws === 'north' ? { tone: 'workspace' as const, workspace: 'north', color: '#22c55e' } : { tone: 'bridge' as const };
  };
  renderer.drawGraph([lead, ...reports], links, new Set(), 12, new Set(), tone, true);
  renderer.tick();
  const shared = () => Array.from(doc.querySelectorAll<SVGPathElement>('path.link-shared'));
  const sharedFlows = () => Array.from(doc.querySelectorAll<SVGPathElement>('path.link-flow-shared'));
  const own = Array.from(doc.querySelectorAll<SVGPathElement>('path.link'));
  const ownFlows = Array.from(doc.querySelectorAll<SVGPathElement>('path.link-flow'));
  // Trunk with the first stretch of the bar (a, b, c), then the stretch to b and c: two pieces, never in a link's own path.
  assert.equal(shared().length, 2);
  for (const p of own) assert.equal(p.getAttribute('stroke-linecap'), 'butt');
  for (const p of own) assert.doesNotMatch(p.getAttribute('d') ?? '', /^M 0 /, 'no link repaints the trunk');
  // Mixed reports: the neutral bridge, whatever their order; same workspace only: its tint.
  assert.deepEqual(shared().map((p) => p.getAttribute('data-tone')), ['bridge', 'bridge']);

  // Two links lit: each shared stretch they run along is lit once, their own overlays stay their own.
  own[0]!.classList.add('active');
  ownFlows[0]!.classList.add('on');
  ownFlows[1]!.classList.add('on');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(shared().map((p) => p.classList.contains('active')), [true, false]);
  assert.deepEqual(sharedFlows().map((p) => p.classList.contains('on')), [true, true]);
  assert.deepEqual(ownFlows.map((p) => p.getAttribute('d')), own.map((p) => p.getAttribute('d')), 'a flow overlay covers only its own stretch');
  ownFlows[0]!.classList.remove('on');
  ownFlows[1]!.classList.remove('on');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(sharedFlows().map((p) => p.classList.contains('on')), [false, false]);

  // Focus on South: the stretches c runs along stay readable.
  renderer.focusLinks((link) => ((link.target as Node).workspace === 'south' ? 1 : 0.1));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(shared().map((p) => Number(p.style.opacity)), [1, 1]);
  renderer.focusLinks((link) => ((link.target as Node).id === 'a' ? 1 : 0.1));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(shared().map((p) => Number(p.style.opacity)), [1, 0.1]);

  renderer.dispose();
  dom.window.close();
});

test('the tone of a shared stretch does not depend on the order of its links', async () => {
  const { sharedTone } = await import('./canvas-constellation');
  const north = { tone: 'workspace' as const, workspace: 'north', color: '#22c55e' };
  const south = { tone: 'workspace' as const, workspace: 'south', color: '#38bdf8' };
  assert.deepEqual(sharedTone([north, { ...north }]), north);
  assert.deepEqual(sharedTone([north, south]), { tone: 'bridge' });
  assert.deepEqual(sharedTone([south, north]), { tone: 'bridge' });
  assert.deepEqual(sharedTone([{ tone: 'free' }, north]), { tone: 'bridge' });
  assert.deepEqual(sharedTone([{ tone: 'free' }, { tone: 'free' }]), { tone: 'free' });
});

test('only the org chart style asks for right angles', async () => {
  const dom = await setup();
  const React = await import('react');
  const { act } = React;
  const { createRoot } = await import('react-dom/client');
  const { AgentsCanvasStyleContext } = await import('@/lib/agents-canvas-style');
  const { CircleCanvasStyle, LineCanvasStyle, OrgChartCanvasStyle, drawsElbowLinks } = await import('./canvas-arrangement-styles');
  const { ConstellationCanvasStyle } = await import('./canvas-constellation-style');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const shapes: Record<string, boolean> = {};
  for (const [key, Component] of Object.entries({ constellation: ConstellationCanvasStyle, circle: CircleCanvasStyle, line: LineCanvasStyle, orgchart: OrgChartCanvasStyle })) {
    let active: AgentsCanvasStyle | null = null;
    const activate = (style: AgentsCanvasStyle) => { active = style; return () => {}; };
    await act(async () => {
      root.render(React.createElement(AgentsCanvasStyleContext.Provider, { value: activate }, React.createElement(Component)));
    });
    shapes[key] = drawsElbowLinks(active);
  }
  assert.deepEqual(shapes, { constellation: false, circle: false, line: false, orgchart: true });
  // A plugin's style, or none after a style failed, keeps the rays.
  assert.equal(drawsElbowLinks({ precise: true, layout: () => ({ positions: new Map() }) }), false);
  assert.equal(drawsElbowLinks(null), false);
  await act(async () => { root.unmount(); });
  dom.window.close();
});
