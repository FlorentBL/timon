import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BANDS, HALO_STRENGTH, backingRatio, circleRingLayer, coreRadius, glowPulse, haloLayers, puffEnvelope, rgbOf, ringOnScreen, ringWaves,
} from './canvas-circle-ring';

/** A seeded draw, so the waves are the same at every run. */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

test('the core swells by the prototype\'s waves and closes on itself', () => {
  const waves = ringWaves(seeded(7));
  assert.deepEqual(waves.map((w) => w.harmonic), [2, 3, 5, 7]);
  assert.deepEqual(waves.map((w) => w.speed), [0.22, -0.31, 0.45, -0.7]);
  assert.deepEqual(waves.map((w) => Number((w.amplitude / 0.018).toFixed(6))), [0.34, 0.26, 0.16, 0.08]);
  const total = waves.reduce((sum, w) => sum + w.amplitude, 0);
  for (const t of [0, 3.2, 41]) {
    assert.ok(Math.abs(coreRadius(300, waves, 0, t) - coreRadius(300, waves, 2 * Math.PI, t)) < 1e-9);
    for (let a = 0; a < 2 * Math.PI; a += 0.1) {
      const r = coreRadius(300, waves, a, t);
      assert.ok(r >= 300 * (1 - total) - 1e-9 && r <= 300 * (1 + total) + 1e-9);
    }
  }
});

test('the light along the ring has three bright zones that slide with time', () => {
  const samples = Array.from({ length: 360 }, (_, i) => glowPulse((2 * Math.PI * i) / 360, 0));
  assert.ok(Math.min(...samples) >= 0.35 - 1e-9);
  assert.ok(Math.max(...samples) <= 1 + 1e-9);
  const peaks = samples.filter((v, i) => v > samples[(i + 359) % 360]! && v >= samples[(i + 1) % 360]!);
  assert.equal(peaks.length, 3);
  assert.notEqual(glowPulse(1, 0), glowPulse(1, 2));
});

test('the bands go from a wide faint glow to a thin bright core', () => {
  for (let i = 1; i < BANDS.length; i++) {
    assert.ok(BANDS[i]!.width < BANDS[i - 1]!.width);
    assert.ok(BANDS[i]!.alpha > BANDS[i - 1]!.alpha);
  }
});

test('a light page keeps the thin bands only, and no smoke', () => {
  assert.deepEqual(haloLayers(true), { bands: BANDS, smoke: true });
  const light = haloLayers(false);
  assert.equal(light.smoke, false);
  assert.deepEqual(light.bands, BANDS.slice(1));
  assert.ok(light.bands.every((b) => b.width < 0.11));
});

test('a puff fades in and out over its life and is gone outside it', () => {
  assert.equal(puffEnvelope(0, 6), 0);
  assert.equal(puffEnvelope(-1, 6), 0);
  assert.equal(puffEnvelope(6, 6), 0);
  assert.ok(Math.abs(puffEnvelope(3, 6) - 1) < 1e-9);
  assert.ok(puffEnvelope(1, 6) < puffEnvelope(2, 6));
});

test('the backing store stays at a pixel ratio of 2 at most, and smaller on a huge box', () => {
  assert.equal(backingRatio(1200, 800, 1), 1);
  assert.equal(backingRatio(1200, 800, 3), 2);
  assert.equal(backingRatio(1200, 800, 0), 1);
  const big = backingRatio(5120, 2880, 2);
  assert.ok(big < 2 && 5120 * 2880 * big * big <= 3840 * 2160 + 1);
});

test('the ring is placed on screen with the view the SVG shows', () => {
  assert.deepEqual(ringOnScreen({ x: 10, y: -20, r: 100 }, { x: 50, y: 60, k: 2 }, 1.5), { x: 105, y: 30, r: 300 });
});

test('a computed colour gives its channels, anything else nothing', () => {
  assert.deepEqual(rgbOf('rgb(232, 121, 87)'), [232, 121, 87]);
  assert.deepEqual(rgbOf('rgba(1, 2, 3, 0.5)'), [1, 2, 3]);
  assert.equal(rgbOf(''), null);
  assert.equal(rgbOf('hsl(var(--primary))'), null);
});

test('the layer reports the ring asked for, stops at once without a context and lets go of the page', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<canvas></canvas>', { url: 'http://localhost/agents', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('window', dom.window);
  install('document', dom.window.document);
  install('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
  const frames: number[] = [];
  let next = 0;
  install('requestAnimationFrame', () => { frames.push(++next); return next; });
  install('cancelAnimationFrame', (id: number) => { frames.splice(frames.indexOf(id), 1); });
  try {
    const canvas = dom.window.document.querySelector('canvas')!;
    // jsdom has no 2D context: the layer must not throw, and paints nothing.
    canvas.getContext = (() => null) as typeof canvas.getContext;
    const removed: string[] = [];
    const remove = dom.window.document.removeEventListener.bind(dom.window.document);
    dom.window.document.removeEventListener = ((type: string, ...rest: [EventListener]) => {
      removed.push(type);
      remove(type, ...rest);
    }) as typeof dom.window.document.removeEventListener;

    const layer = circleRingLayer(canvas, { view: () => ({ x: 0, y: 0, k: 1 }) });
    assert.equal(layer.shown, null);
    layer.draw({ x: 0, y: 0, r: 200 });
    assert.deepEqual(layer.shown, { x: 0, y: 0, r: 200 });
    assert.equal(frames.length, 1, 'a shown ring asks for frames');
    layer.draw({ x: 0, y: 0, r: 0 });
    assert.equal(layer.shown, null, 'a ring of no size is no ring');
    layer.moved();
    layer.dispose();
    assert.equal(frames.length, 0, 'disposed, it asks for no frame');
    assert.ok(removed.includes('visibilitychange'));
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    dom.window.close();
  }
});

/** A 2D context that keeps what was asked of it: the strokes, the stamped images, every filter set. */
class RecordingContext {
  strokes: Array<{ width: number; shadowBlur: number; shadowColor: string; composite: string }> = [];
  images = 0;
  filters: string[] = [];
  alphas: number[] = [];
  lineWidth = 1;
  shadowBlur = 0;
  shadowColor = 'rgba(0,0,0,0)';
  private alpha = 1;
  get globalAlpha() { return this.alpha; }
  set globalAlpha(value: number) { this.alpha = value; this.alphas.push(value); }
  globalCompositeOperation = 'source-over';
  strokeStyle: unknown = '';
  fillStyle: unknown = '';
  get filter() { return 'none'; }
  set filter(value: string) { this.filters.push(value); }
  clears = 0;
  save() {}
  restore() {}
  clearRect() { this.clears++; }
  fillRect() {}
  setTransform() {}
  beginPath() {}
  moveTo() {}
  lineTo() {}
  closePath() {}
  stroke() {
    this.strokes.push({
      width: this.lineWidth, shadowBlur: this.shadowBlur, shadowColor: this.shadowColor, composite: this.globalCompositeOperation,
    });
  }
  drawImage() { this.images++; }
  createConicGradient() { return { addColorStop() {} }; }
  createRadialGradient() { return { addColorStop() {} }; }
}

/** Paints one still frame of a ring of radius 200 in an 800 × 600 canvas, on a dark or a light page. */
async function paintOnce(dark: boolean): Promise<RecordingContext> {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<canvas></canvas>', { url: 'http://localhost/agents', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  // Less motion asked: the halo is painted at once at full strength, without frames.
  dom.window.matchMedia = ((query: string) => ({
    matches: true, media: query, addEventListener() {}, removeEventListener() {},
  })) as unknown as typeof dom.window.matchMedia;
  install('window', dom.window);
  install('document', dom.window.document);
  install('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
  install('requestAnimationFrame', () => 1);
  install('cancelAnimationFrame', () => {});
  try {
    const doc = dom.window.document;
    doc.documentElement.classList.toggle('dark', dark);
    const contexts = new Map<unknown, RecordingContext>();
    dom.window.HTMLCanvasElement.prototype.getContext = function getContext(this: unknown) {
      let c = contexts.get(this);
      if (!c) contexts.set(this, (c = new RecordingContext()));
      return c;
    } as unknown as typeof dom.window.HTMLCanvasElement.prototype.getContext;
    const canvas = doc.querySelector('canvas')!;
    Object.defineProperty(canvas, 'clientWidth', { value: 800 });
    Object.defineProperty(canvas, 'clientHeight', { value: 600 });
    const layer = circleRingLayer(canvas, { view: () => ({ x: 0, y: 0, k: 1 }) });
    layer.draw({ x: 400, y: 300, r: 200 });
    layer.dispose();
    return contexts.get(canvas)!;
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    dom.window.close();
  }
}

test('the bands are sharp strokes: no filter is ever set, the only glow is a faint white shadow on a dark page', async () => {
  const ctx = await paintOnce(true);
  assert.deepEqual(ctx.filters, [], 'a blur filter turns the wide band into a smear');
  assert.deepEqual(ctx.strokes.map((s) => Number(s.width.toFixed(3))), BANDS.map((b) => Number((b.width * 200).toFixed(3))));
  for (const s of ctx.strokes) {
    assert.equal(s.composite, 'lighter');
    assert.equal(s.shadowColor, 'rgba(255,255,255,0.08)');
    assert.ok(Math.abs(s.shadowBlur - Math.min(64, s.width * 1.4)) < 1e-9);
  }
  assert.ok(ctx.images > 70, 'grains of light and smoke are stamped');
});

test('a light page paints three thin bands without shadow, the grains, and neither smoke nor wide band', async () => {
  const ctx = await paintOnce(false);
  assert.deepEqual(ctx.filters, []);
  assert.equal(ctx.strokes.length, 3);
  for (const s of ctx.strokes) {
    assert.ok(s.width < 0.11 * 200, 'no wide band on a light page');
    assert.equal(s.composite, 'source-over');
    assert.equal(s.shadowBlur, 0);
  }
  assert.ok(ctx.images > 0 && ctx.images <= 70, 'the grains only: no puff of smoke');
});

test('once faded in, the halo is painted at HALO_STRENGTH at most, on a dark page as on a light one', async () => {
  assert.ok(HALO_STRENGTH > 0 && HALO_STRENGTH < 1);
  for (const dark of [true, false]) {
    const ctx = await paintOnce(dark);
    assert.ok(ctx.alphas.length > 0, 'every layer sets its opacity');
    assert.ok(ctx.alphas.every((a) => a >= 0 && a <= HALO_STRENGTH + 1e-9), `an opacity above ${HALO_STRENGTH}`);
    // The bands are stroked at the common opacity itself: the fade is over, so it is HALO_STRENGTH exactly.
    assert.ok(Math.abs(Math.max(...ctx.alphas) - HALO_STRENGTH) < 1e-9);
  }
});

test('a ring panned out of view is cleared once and its frames stop; panned back, it is painted and runs again', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<canvas></canvas>', { url: 'http://localhost/agents', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  // Full motion, and a clock the test moves: frames are run by hand.
  dom.window.matchMedia = ((query: string) => ({
    matches: false, media: query, addEventListener() {}, removeEventListener() {},
  })) as unknown as typeof dom.window.matchMedia;
  install('window', dom.window);
  install('document', dom.window.document);
  install('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
  let clock = 1000;
  install('performance', { now: () => clock });
  const pending = new Map<number, FrameRequestCallback>();
  let next = 0;
  install('requestAnimationFrame', (cb: FrameRequestCallback) => { pending.set(++next, cb); return next; });
  install('cancelAnimationFrame', (id: number) => { pending.delete(id); });
  /** Runs the frames of `ms` milliseconds at 60 Hz; returns how many ran. */
  const run = (ms: number): number => {
    let ran = 0;
    for (const end = clock + ms; clock < end;) {
      clock += 1000 / 60;
      const due = [...pending.values()];
      pending.clear();
      for (const cb of due) { cb(clock); ran++; }
    }
    return ran;
  };
  try {
    const ctx = new RecordingContext();
    const canvas = dom.window.document.querySelector('canvas')!;
    canvas.getContext = (() => ctx) as unknown as typeof canvas.getContext;
    Object.defineProperty(canvas, 'clientWidth', { value: 800 });
    Object.defineProperty(canvas, 'clientHeight', { value: 600 });
    let view = { x: 0, y: 0, k: 1 };
    const layer = circleRingLayer(canvas, { view: () => view });
    layer.draw({ x: 400, y: 300, r: 200 });
    assert.equal(run(1000), 60, 'in view, the frames run');
    assert.ok(ctx.strokes.length > 0, 'and the halo is painted');

    // Panned far away: one clear (the move), at most one more frame, then nothing.
    view = { x: 5000, y: 0, k: 1 };
    layer.moved();
    run(100);
    const clears = ctx.clears;
    const strokes = ctx.strokes.length;
    assert.equal(run(2000), 0, 'out of view, no frame is asked for');
    assert.equal(ctx.clears, clears, 'and the empty canvas is not cleared again and again');

    // Back in view: painted at once, and the frames run again.
    view = { x: 0, y: 0, k: 1 };
    layer.moved();
    assert.ok(ctx.strokes.length > strokes, 'painted again at once');
    assert.equal(run(500), 30);

    // Taken away while out of view: the fade ends there, and coming back paints nothing and runs no frame.
    view = { x: 5000, y: 0, k: 1 };
    layer.moved();
    layer.draw(null);
    run(1000);
    assert.equal(layer.shown, null);
    view = { x: 0, y: 0, k: 1 };
    const after = ctx.strokes.length;
    layer.moved();
    assert.equal(ctx.strokes.length, after, 'a faded ring is not painted back');
    assert.equal(run(500), 0, 'nor does it run frames');

    // A new ring while the last one was out of view fades in from nothing, with its frames.
    view = { x: 5000, y: 0, k: 1 };
    layer.draw({ x: 400, y: 300, r: 200 });
    run(100);
    view = { x: 0, y: 0, k: 1 };
    layer.moved();
    assert.ok(run(500) > 0);
    view = { x: 0, y: 0, k: 1 };
    layer.draw({ x: 400, y: 300, r: 150 });
    assert.ok(run(500) > 0, 'a ring drawn in view runs its frames');
    layer.dispose();
    assert.equal(pending.size, 0);
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    dom.window.close();
  }
});
