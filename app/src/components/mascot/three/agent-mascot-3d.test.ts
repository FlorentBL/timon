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
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLCanvasElement', 'Element', 'Node', 'getComputedStyle'] as const) {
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
