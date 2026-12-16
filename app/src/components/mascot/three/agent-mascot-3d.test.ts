/**
 * A 3D head is handed to the engine only while its canvas is on screen: a rail
 * of hundreds of conversations otherwise had every head drawn on the main
 * thread, right when a chat opens and the person starts typing. A screen that
 * copies heads it keeps out of view (`data-mascot-offscreen`) has them drawn.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Mascot3DEngine } from './engine';
import type { Tile } from './tile';

class FakeObserver {
  static instances: FakeObserver[] = [];
  readonly targets = new Set<Element>();
  constructor(private readonly cb: IntersectionObserverCallback) { FakeObserver.instances.push(this); }
  observe(el: Element) { this.targets.add(el); }
  unobserve(el: Element) { this.targets.delete(el); }
  disconnect() { this.targets.clear(); }
  takeRecords() { return []; }
  fire(el: Element, visible: boolean) {
    this.cb([{ target: el, isIntersecting: visible } as unknown as IntersectionObserverEntry], this as unknown as IntersectionObserver);
  }
}

function fakeEngine() {
  const drawn = new Set<Tile>();
  const engine = {
    add(t: Tile) { drawn.add(t); },
    remove(t: Tile) { drawn.delete(t); },
    touch() {},
    snapshot() { return false; },
    stats() { return {} as ReturnType<Mascot3DEngine['stats']>; },
  } as unknown as Mascot3DEngine;
  return { engine, drawn };
}

async function setup() {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/chat', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLCanvasElement', 'Element', 'Node', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage'] as const) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  install('matchMedia', matchMedia);
  Object.defineProperty(dom.window, 'matchMedia', { value: matchMedia, configurable: true });
  install('IntersectionObserver', FakeObserver);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom draws nothing: a 2D context that accepts every call is enough for the flat head.
  const ctx = new Proxy({}, { get: () => () => {} });
  dom.window.HTMLCanvasElement.prototype.getContext = (() => ctx) as unknown as HTMLCanvasElement['getContext'];
  FakeObserver.instances = [];
  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);
  return {
    React,
    q: (sel: string) => Array.from(dom.window.document.querySelectorAll<HTMLCanvasElement>(sel)),
    async render(el: React.ReactElement) { await React.act(async () => { root.render(el); }); },
    async done() {
      await React.act(async () => { root.unmount(); });
      dom.window.close();
      for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
    },
  };
}

test('a head is drawn only while on screen, and again when it comes back', async () => {
  const env = await setup();
  const { setMascot3DEngineForTests } = await import('./tile');
  const { AgentMascot3D } = await import('./agent-mascot-3d');
  const { engine, drawn } = fakeEngine();
  setMascot3DEngineForTests(engine);
  try {
    const { createElement, Fragment } = env.React;
    await env.render(createElement(Fragment, null, ...Array.from({ length: 300 }, (_, i) => createElement(AgentMascot3D, { key: i, size: 20 }))));
    const heads = env.q('canvas');
    assert.equal(heads.length, 300);
    assert.equal(drawn.size, 0, 'nothing is drawn before the observer has reported');
    const io = FakeObserver.instances[0]!;
    assert.equal(io.targets.size, 300, 'one shared observer watches every head');
    for (const head of heads.slice(0, 12)) io.fire(head, true);
    assert.equal(drawn.size, 12, 'only the heads in view reach the engine');
    io.fire(heads[0]!, false);
    assert.equal(drawn.size, 11, 'a head scrolled out of view leaves it');
    io.fire(heads[0]!, true);
    assert.equal(drawn.size, 12, 'and is drawn again when it comes back');
    await env.render(createElement(Fragment, null));
    assert.equal(drawn.size, 0, 'an unmounted head leaves the engine');
    assert.equal(io.targets.size, 0, 'and is no longer watched');
  } finally {
    setMascot3DEngineForTests(null);
    await env.done();
  }
});

test('heads a screen keeps out of view on purpose are all drawn', async () => {
  const env = await setup();
  const { setMascot3DEngineForTests } = await import('./tile');
  const { AgentMascot3D } = await import('./agent-mascot-3d');
  const { engine, drawn } = fakeEngine();
  setMascot3DEngineForTests(engine);
  try {
    const { createElement } = env.React;
    await env.render(createElement('div', { 'data-mascot-offscreen': '' },
      ...Array.from({ length: 5 }, (_, i) => createElement(AgentMascot3D, { key: i, size: 200 }))));
    assert.equal(drawn.size, 5);
    assert.equal(FakeObserver.instances.reduce((n, o) => n + o.targets.size, 0), 0, 'none of them is watched');
  } finally {
    setMascot3DEngineForTests(null);
    await env.done();
  }
});

/** An engine that also records what it was asked: `touched` tiles, and each tile's look as it was added. */
function recordingEngine() {
  const drawn = new Set<Tile>();
  const touched: Tile[] = [];
  const addedHex: string[] = [];
  const engine = {
    add(t: Tile) { drawn.add(t); addedHex.push(t.hex); },
    remove(t: Tile) { drawn.delete(t); },
    touch(t: Tile) { touched.push(t); },
    snapshot() { return false; },
    stats() { return {} as ReturnType<Mascot3DEngine['stats']>; },
  } as unknown as Mascot3DEngine;
  return { engine, drawn, touched, addedHex };
}

/** One observer report carrying several entries, as a frame of fast scrolling delivers them. */
function report(io: FakeObserver, entries: Array<[Element, boolean]>) {
  (io as unknown as { cb: IntersectionObserverCallback }).cb(
    entries.map(([target, isIntersecting]) => ({ target, isIntersecting }) as unknown as IntersectionObserverEntry),
    io as unknown as IntersectionObserver,
  );
}

async function list(count: number, size = 20) {
  const env = await setup();
  const { setMascot3DEngineForTests } = await import('./tile');
  const { AgentMascot3D } = await import('./agent-mascot-3d');
  const rec = recordingEngine();
  setMascot3DEngineForTests(rec.engine);
  const { createElement, Fragment } = env.React;
  const render = (props: (i: number) => Record<string, unknown> = () => ({})) =>
    env.render(createElement(Fragment, null, ...Array.from({ length: count }, (_, i) => createElement(AgentMascot3D, { key: i, size, ...props(i) }))));
  await render();
  return {
    ...rec, env, render, heads: env.q('canvas'), io: () => FakeObserver.instances.at(-1),
    async done() { setMascot3DEngineForTests(null); await env.done(); },
  };
}

test('fast scrolling through a long list leaves exactly the heads in view, the last report winning', async () => {
  const l = await list(300);
  try {
    const io = l.io()!;
    // Each frame shifts the window by 40 rows; a head that crossed the whole view within a frame is in and out.
    for (let top = 0; top < 280; top += 40) {
      const entries: Array<[Element, boolean]> = [];
      if (top > 0) for (const h of l.heads.slice(top - 40, top)) entries.push([h, false]);
      for (const h of l.heads.slice(top, top + 12)) entries.push([h, true]);
      for (const h of l.heads.slice(top + 12, top + 40)) entries.push([h, true], [h, false]);
      report(io, entries);
    }
    const last = l.heads.slice(240, 252);
    assert.equal(l.drawn.size, 12, 'only the last view is drawn, nothing piles up');
    assert.ok([...l.drawn].every((t) => last.includes(t.canvas)));
  } finally {
    await l.done();
  }
});

test('a window shrunk to a phone and grown back draws what each size shows', async () => {
  const l = await list(60, 32);
  try {
    const io = l.io()!;
    report(io, l.heads.slice(0, 20).map((h) => [h, true]));
    assert.equal(l.drawn.size, 20);
    // Phone width: the rail shows 5 rows.
    report(io, l.heads.slice(5, 20).map((h) => [h, false]));
    assert.equal(l.drawn.size, 5);
    // A collapsed panel (`display: none`): nothing intersects.
    report(io, l.heads.slice(0, 5).map((h) => [h, false]));
    assert.equal(l.drawn.size, 0);
    report(io, l.heads.slice(0, 20).map((h) => [h, true]));
    assert.equal(l.drawn.size, 20, 'grown back, every head in view is drawn again');
  } finally {
    await l.done();
  }
});

test('a hidden tab changes nothing the observer did not report, and its return keeps the heads in view', async () => {
  const l = await list(30);
  try {
    const io = l.io()!;
    report(io, l.heads.slice(0, 8).map((h) => [h, true]));
    const hidden = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(document), 'hidden');
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new window.Event('visibilitychange'));
    assert.equal(l.drawn.size, 8, 'hiding the tab does not drop the heads: the engine sleeps on its own');
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new window.Event('visibilitychange'));
    assert.equal(l.drawn.size, 8);
    // The view moved while hidden: the observer reports it when the tab is back.
    report(io, [[l.heads[0]!, false], [l.heads[8]!, true]]);
    assert.equal(l.drawn.size, 8);
    assert.ok(![...l.drawn].some((t) => t.canvas === l.heads[0]), 'the head that left is out');
    assert.ok([...l.drawn].some((t) => t.canvas === l.heads[8]), 'the head that came in is drawn');
    Reflect.deleteProperty(document, 'hidden');
    if (hidden) Object.defineProperty(Object.getPrototypeOf(document), 'hidden', hidden);
  } finally {
    await l.done();
  }
});

test('a head that changes look while off screen comes back with its new look', async () => {
  const l = await list(4);
  try {
    const io = l.io()!;
    report(io, l.heads.map((h) => [h, true]));
    report(io, [[l.heads[2]!, false]]);
    await l.render((i) => (i === 2 ? { color: '#123456', shape: 'round', acc: 'none' } : {}));
    assert.equal(l.drawn.size, 3, 'a change off screen does not put it back in the engine');
    l.addedHex.length = 0;
    report(io, [[l.heads[2]!, true]]);
    const back = [...l.drawn].find((t) => t.canvas === l.heads[2]);
    assert.ok(back, 'back in view, it is drawn again');
    assert.deepEqual(l.addedHex, ['#123456'], 'with the colour picked while it was away');
    assert.equal(back.shape, 'round');
  } finally {
    await l.done();
  }
});

test('a theme change while heads are off screen leaves them out, and they come back drawn', async () => {
  const l = await list(6);
  try {
    const io = l.io()!;
    report(io, l.heads.slice(0, 3).map((h) => [h, true]));
    document.documentElement.classList.add('dark');
    document.documentElement.dataset.theme = 'light';
    assert.equal(l.drawn.size, 3, 'the heads paint no theme colour: a theme switch adds nothing');
    report(io, l.heads.slice(3).map((h) => [h, true]));
    assert.equal(l.drawn.size, 6);
  } finally {
    await l.done();
  }
});

test('without IntersectionObserver every head is drawn, as before', async () => {
  const env = await setup();
  Reflect.deleteProperty(globalThis, 'IntersectionObserver');
  const { setMascot3DEngineForTests } = await import('./tile');
  const { AgentMascot3D } = await import('./agent-mascot-3d');
  const { engine, drawn } = fakeEngine();
  setMascot3DEngineForTests(engine);
  try {
    const { createElement, Fragment } = env.React;
    await env.render(createElement(Fragment, null, ...Array.from({ length: 40 }, (_, i) => createElement(AgentMascot3D, { key: i, size: 20 }))));
    assert.equal(drawn.size, 40);
    assert.equal(FakeObserver.instances.length, 0);
    await env.render(createElement(Fragment, null));
    assert.equal(drawn.size, 0);
  } finally {
    setMascot3DEngineForTests(null);
    await env.done();
  }
});

test('the onboarding avalanche has every head of its hidden cast drawn', async () => {
  const env = await setup();
  // The browser draws 3D: the avalanche mounts its cast of 3D heads, out of view on purpose.
  Object.defineProperty(globalThis, 'WebGL2RenderingContext', { value: class {}, configurable: true, writable: true });
  const tile = await import('./tile');
  tile.resetWebGL2ProbeForTests();
  const { MascotAvalanche } = await import('../../onboarding/mascot-avalanche');
  const { engine, drawn } = fakeEngine();
  tile.setMascot3DEngineForTests(engine);
  try {
    await env.render(env.React.createElement(MascotAvalanche));
    const cast = env.q('[data-avalanche-cast] canvas[data-mascot-3d]');
    assert.ok(cast.length > 0, 'the cast is made of 3D heads');
    assert.ok(cast.every((c) => [...drawn].some((t) => t.canvas === c)), 'each of them reaches the engine');
    assert.equal(FakeObserver.instances.reduce((n, o) => n + o.targets.size, 0), 0, 'none waits for an observer that would say "off screen"');
  } finally {
    tile.setMascot3DEngineForTests(null);
    Reflect.deleteProperty(globalThis, 'WebGL2RenderingContext');
    tile.resetWebGL2ProbeForTests();
    await env.done();
  }
});
