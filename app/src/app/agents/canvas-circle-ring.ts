import type { CircleRing } from './canvas-arrangements';

/** The view's pan and zoom, as d3-zoom gives it: a canvas point (x, y) is drawn at (x·k + tx, y·k + ty). */
export type RingView = { x: number; y: number; k: number };

/** Frames are drawn at most this often: the halo drifts, it does not need 60 frames a second. */
const FRAME_MS = 1000 / 30;
/** Points of each band's closed curve. */
const POINTS = 160;
/** Device pixels per CSS pixel, at most: a diffuse glow gains nothing from more. */
const MAX_DPR = 2;
/** The backing store's size, at most: past it the pixel ratio drops, so a huge screen costs what a large one does. */
const MAX_PIXELS = 3840 * 2160;
/** How long the halo takes to appear or to fade away. */
const FADE_MS = 420;
/** The theme's colour is read again this often: a theme switched while the halo shows is followed within a second. */
const COLOUR_MS = 1000;
/**
 * Widest glow under a band, in device pixels: zoomed far in, a wider shadow
 * costs much and shows nothing more.
 */
const MAX_SHADOW = 64;

const BOKEH = 70;
const PUFFS = 260;
/** Stops of the conic gradient the bands are painted with. */
const STOPS = 36;
/**
 * The prototype shifts each band's ripple by its offset in pixels, for a ring
 * of about this radius. A fixed radius keeps that shift while the view zooms,
 * so the bands never wobble when the wheel turns.
 */
const PHASE_RADIUS = 324;

/** One wave of the halo's radius. A whole harmonic closes the curve on itself; the phase is drawn once. */
export type Wave = { harmonic: number; amplitude: number; speed: number; phase: number };

export type Band = { offset: number; width: number; alpha: number };

/**
 * The four bands laid on the core's curve, widest first: their offset from it
 * and their width, in shares of the radius, and their opacity on a dark page.
 * They are sharp strokes: the only glow is a faint white shadow on a dark page.
 */
export const BANDS: readonly Band[] = [
  { offset: 0, width: 0.11, alpha: 0.1 },
  { offset: 0.02, width: 0.05, alpha: 0.22 },
  { offset: -0.015, width: 0.018, alpha: 0.55 },
  { offset: 0.004, width: 0.006, alpha: 0.9 },
];
/** On a light page, where the light is laid over the page rather than added to it, it is fainter. */
const LIGHT_DIM = 0.7;
/**
 * The whole halo's opacity once faded in: bands, grains and smoke together,
 * on a dark page as on a light one. At full strength it drew the eye away from
 * the agents it surrounds.
 */
export const HALO_STRENGTH = 0.5;

/**
 * What a page paints: on a dark one, every band and the smoke; on a light one,
 * only the thin bands, since the wide band and the smoke turn into a brown
 * stain once laid over a light page.
 */
export function haloLayers(dark: boolean): { bands: readonly Band[]; smoke: boolean } {
  return dark ? { bands: BANDS, smoke: true } : { bands: BANDS.filter((b) => b.width < 0.1), smoke: false };
}

const between = (min: number, max: number, random = Math.random) => min + random() * (max - min);

/** The core's slow swell: four waves of whole harmonics, each its own speed and way round. */
export function ringWaves(random: () => number = Math.random): Wave[] {
  const spec: Array<[number, number, number]> = [[2, 0.34, 0.22], [3, 0.26, -0.31], [5, 0.16, 0.45], [7, 0.08, -0.7]];
  return spec.map(([harmonic, weight, speed]) => ({
    harmonic,
    amplitude: 0.018 * weight,
    speed,
    phase: between(0, 2 * Math.PI, random),
  }));
}

/** The core's radius at an angle, in the unit `r` is given in. */
export function coreRadius(r: number, waves: readonly Wave[], angle: number, t: number): number {
  let out = 1;
  for (const w of waves) out += w.amplitude * Math.sin(w.harmonic * angle + w.speed * t + w.phase);
  return r * out;
}

/** The light along the ring, between 0.35 and 1: three bright zones sliding round it. */
export function glowPulse(angle: number, t: number): number {
  const s = (Math.sin(3 * angle - 0.8 * t) + 1) / 2;
  return 0.35 + 0.65 * s * s;
}

/** A puff's opacity over its life: it fades in, then out, and is gone outside it. */
export function puffEnvelope(age: number, life: number): number {
  if (age <= 0 || age >= life) return 0;
  return Math.sin((Math.PI * age) / life);
}

/** The pixel ratio of a backing store for a box of w × h CSS pixels: the screen's, at most 2, and less on a huge box. */
export function backingRatio(w: number, h: number, dpr: number): number {
  const ratio = Math.min(MAX_DPR, Math.max(1, dpr || 1));
  const area = Math.max(1, w * h);
  return Math.min(ratio, Math.sqrt(MAX_PIXELS / area));
}

/** The ring in device pixels, for the view and the pixel ratio given. */
export function ringOnScreen(ring: CircleRing, view: RingView, dpr: number): CircleRing {
  return { x: (ring.x * view.k + view.x) * dpr, y: (ring.y * view.k + view.y) * dpr, r: ring.r * view.k * dpr };
}

type Rgb = readonly [number, number, number];
const FALLBACK: Rgb = [232, 121, 87];

/** The channels of a computed colour (`rgb(…)`, `rgba(…)`), or null for anything else. */
export function rgbOf(colour: string): Rgb | null {
  const m = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/.exec(colour);
  if (!m) return null;
  const rgb = [Number(m[1]), Number(m[2]), Number(m[3])] as const;
  return rgb.every(Number.isFinite) ? rgb : null;
}

const rgba = (c: Rgb, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${Math.max(0, Math.min(1, a)).toFixed(3)})`;

type Bokeh = { angle: number; offset: number; size: number; speed: number; twinkle: number; phase: number };
/** A puff of smoke rolling round the tube: sizes in shares of the radius, angles in radians, rates per second. */
type Puff = {
  angle: number; drift: number; phi: number; roll: number;
  tube: number; grow: number; out: number; size: number; life: number; born: number;
};

function bokehOf(): Bokeh {
  return {
    angle: between(0, 2 * Math.PI),
    offset: between(-0.09, 0.09),
    size: between(0.012, 0.04),
    speed: between(-0.06, 0.06),
    twinkle: between(0.5, 1.6),
    phase: between(0, 2 * Math.PI),
  };
}

/** A puff born `age` seconds before `t`. */
function puffOf(t: number, age: (life: number) => number): Puff {
  const life = between(4, 9);
  return {
    angle: between(0, 2 * Math.PI),
    drift: between(-0.05, 0.05),
    phi: between(0, 2 * Math.PI),
    roll: between(0.55, 0.95),
    tube: between(0.03, 0.075),
    grow: between(0.004, 0.014),
    // One puff in eight drifts away from the tube as it ages.
    out: Math.random() < 0.12 ? between(0.02, 0.06) : 0,
    size: between(0.05, 0.11),
    life,
    born: t - age(life),
  };
}

/** The soft round sprite of the theme's colour every grain and puff is stamped with. */
function spriteOf(rgb: Rgb): HTMLCanvasElement | null {
  const size = 64;
  const el = document.createElement('canvas');
  el.width = size;
  el.height = size;
  const ctx = el.getContext('2d');
  if (!ctx) return null;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [at, alpha] of [[0, 1], [0.3, 0.5], [0.65, 0.14], [1, 0]] as const) g.addColorStop(at, rgba(rgb, alpha));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return el;
}

export type CircleRingOptions = {
  /** The view's transform as the SVG shows it now. */
  view: () => RingView;
  /** True while a finger pans or pinches: the halo keeps still meanwhile, the view still moves it. */
  paused?: () => boolean;
};

/**
 * The ring the Circle arrangement lays its groups on: a halo of light in the
 * theme's primary colour, painted on a `<canvas>` under the graph's SVG and
 * moved with it by the view's transform.
 *
 * A port of the prototype the halo was validated on: sharp bands following a
 * core that swells slowly, painted with a conic gradient whose three bright
 * zones slide round the ring, grains of light drifting along it, and on a
 * dark page a smoke rolling round the tube. No band is blurred: the only glow
 * is a faint white shadow on a dark page, where the light adds up. A light
 * page keeps the thin bands and the grains only.
 *
 * At most 30 frames a second, and only while a ring shows and the tab is
 * visible; a still image for those who ask the system for less motion. The
 * cost depends on the screen, never on the number of agents.
 */
export function circleRingLayer(canvas: HTMLCanvasElement, options: CircleRingOptions) {
  const waves = ringWaves();
  const started = performance.now() / 1000;
  const bokeh = Array.from({ length: BOKEH }, bokehOf);
  const puffs = Array.from({ length: PUFFS }, () => puffOf(started, (life) => Math.random() * life));
  const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? null;

  /** The ring asked for; null once it is taken away, while it may still be fading. */
  let shown: CircleRing | null = null;
  /** The ring painted: the one asked for, or the last one while it fades away. */
  let painted: CircleRing | null = null;
  let fade = { from: 0, to: 0, at: 0 };
  let frame = 0;
  let last = 0;
  let ctx: CanvasRenderingContext2D | null | undefined;
  let size = { w: 0, h: 0, ratio: 1, stale: true };
  let colour: { rgb: Rgb; dark: boolean; at: number } | null = null;
  let sprite: HTMLCanvasElement | null = null;
  /**
   * The ring lay outside the canvas at the last paint, which left it cleared: the frames stop there, and the view
   * moving or the canvas resizing paints it again. Clearing an empty canvas 30 times a second showed nothing.
   */
  let away = false;

  const still = () => motion?.matches ?? false;
  const paused = () => options.paused?.() ?? false;

  function context() {
    if (ctx === undefined) ctx = canvas.getContext('2d');
    return ctx;
  }

  function level(now: number): number {
    if (still()) return fade.to;
    const k = Math.min(1, Math.max(0, (now - fade.at) / FADE_MS));
    return fade.from + (fade.to - fade.from) * k;
  }

  function fadeTo(to: number, now: number) {
    if (fade.to === to) return;
    fade = { from: level(now), to, at: now };
  }

  function resize(c: CanvasRenderingContext2D) {
    if (!size.stale) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const ratio = backingRatio(w, h, window.devicePixelRatio);
    const bw = Math.max(1, Math.round(w * ratio));
    const bh = Math.max(1, Math.round(h * ratio));
    if (canvas.width !== bw) canvas.width = bw;
    if (canvas.height !== bh) canvas.height = bh;
    size = { w: bw, h: bh, ratio: bw / Math.max(1, w), stale: false };
    c.setTransform(1, 0, 0, 1, 0, 0);
  }

  function theme(now: number) {
    if (colour && now - colour.at < COLOUR_MS) return colour;
    const rgb = rgbOf(getComputedStyle(canvas).color) ?? FALLBACK;
    const dark = document.documentElement.classList.contains('dark');
    const changed = !colour || colour.rgb.some((v, i) => v !== rgb[i]);
    colour = { rgb, dark, at: now };
    if (changed || !sprite) sprite = spriteOf(rgb);
    return colour;
  }

  function paint(now: number) {
    const c = context();
    if (!c) return;
    resize(c);
    c.clearRect(0, 0, size.w, size.h);
    // Until the ring is placed below: a ring fading in from nothing runs its frames, wherever it was before.
    away = false;
    const opacity = level(now) * HALO_STRENGTH;
    if (!painted || opacity <= 0) {
      if (fade.to === 0) painted = null;
      return;
    }
    const { x: cx, y: cy, r } = ringOnScreen(painted, options.view(), size.ratio);
    // The smoke reaches about 0.3 R past the core, swollen a little by its perspective.
    const reach = r * 1.5;
    away = r < 2 || cx + reach < 0 || cy + reach < 0 || cx - reach > size.w || cy - reach > size.h;
    if (away) return;
    const { rgb, dark } = theme(now);
    const t = still() ? started : now / 1000;
    const layers = haloLayers(dark);
    c.save();
    c.globalCompositeOperation = dark ? 'lighter' : 'source-over';
    paintBands(c, cx, cy, r, t, rgb, dark, layers.bands, opacity);
    paintBokeh(c, cx, cy, r, t, dark, opacity);
    if (layers.smoke) paintSmoke(c, cx, cy, r, t, opacity);
    c.restore();
  }

  const onScreen = (x: number, y: number, half: number) => x + half >= 0 && y + half >= 0 && x - half <= size.w && y - half <= size.h;

  function paintBands(
    c: CanvasRenderingContext2D, cx: number, cy: number, r: number, t: number,
    rgb: Rgb, dark: boolean, bands: readonly Band[], opacity: number,
  ) {
    const core = new Float64Array(POINTS + 1);
    for (let i = 0; i <= POINTS; i++) core[i] = coreRadius(r, waves, (2 * Math.PI * i) / POINTS, t);
    c.globalAlpha = opacity;
    for (const band of bands) {
      const phase = band.offset * PHASE_RADIUS;
      c.beginPath();
      for (let i = 0; i <= POINTS; i++) {
        const a = (2 * Math.PI * i) / POINTS;
        // Each band ripples finely on its own, so the four never move as one line.
        const radius = core[i]! + band.offset * r
          + r * (0.012 * Math.sin(3 * a + 0.6 * t + phase) + 0.008 * Math.sin(7 * a - 0.9 * t + phase));
        const x = cx + Math.cos(a) * radius;
        const y = cy + Math.sin(a) * radius;
        if (i === 0) c.moveTo(x, y);
        else c.lineTo(x, y);
      }
      c.closePath();
      const alpha = band.alpha * (dark ? 1 : LIGHT_DIM);
      const gradient = c.createConicGradient(0.12 * t, cx, cy);
      for (let i = 0; i <= STOPS; i++) gradient.addColorStop(i / STOPS, rgba(rgb, alpha * glowPulse((2 * Math.PI * i) / STOPS, t)));
      const width = band.width * r;
      c.lineWidth = width;
      c.strokeStyle = gradient;
      if (dark) {
        // A shadow's blur ignores the transform: in CSS pixels, as the prototype gives it on any screen.
        c.shadowBlur = Math.min(MAX_SHADOW, (width / size.ratio) * 1.4);
        c.shadowColor = 'rgba(255,255,255,0.08)';
      } else {
        c.shadowBlur = 0;
        c.shadowColor = 'rgba(0,0,0,0)';
      }
      c.stroke();
    }
    c.shadowBlur = 0;
    c.shadowColor = 'rgba(0,0,0,0)';
  }

  function paintBokeh(c: CanvasRenderingContext2D, cx: number, cy: number, r: number, t: number, dark: boolean, opacity: number) {
    if (!sprite) return;
    const age = t - started;
    for (const g of bokeh) {
      const angle = g.angle + g.speed * age;
      const radius = coreRadius(r, waves, angle, t) + g.offset * r;
      const x = cx + Math.cos(angle) * radius;
      const y = cy + Math.sin(angle) * radius;
      const half = g.size * r;
      if (!onScreen(x, y, half)) continue;
      c.globalAlpha = opacity * (dark ? 0.5 : 0.35) * (0.3 + 0.7 * ((Math.sin(t * g.twinkle + g.phase) + 1) / 2));
      c.drawImage(sprite, x - half, y - half, half * 2, half * 2);
    }
  }

  function paintSmoke(c: CanvasRenderingContext2D, cx: number, cy: number, r: number, t: number, opacity: number) {
    if (!sprite) return;
    // The tube is seen from a little way off: a puff in front of it grows, one behind it shrinks.
    const far = r * 2.2;
    for (let i = 0; i < puffs.length; i++) {
      let p = puffs[i]!;
      const over = t - p.born - p.life;
      if (over >= 0) {
        // Reborn where the last one ended; after a pause, spread over a life, so they do not all come back as one.
        p = puffOf(t, (life) => (over < 1 ? over : Math.random() * life));
        puffs[i] = p;
      }
      const age = t - p.born;
      const env = puffEnvelope(age, p.life);
      if (env <= 0) continue;
      const share = age / p.life;
      const angle = p.angle + p.drift * age;
      const phi = p.phi + p.roll * age;
      const tube = (p.tube + p.grow * age + p.out * share) * r;
      const z = tube * Math.sin(phi);
      const radius = coreRadius(r, waves, angle, t) + tube * Math.cos(phi);
      const k = far / (far - z);
      const x = cx + radius * Math.cos(angle) * k;
      const y = cy + radius * Math.sin(angle) * k;
      const side = p.size * r * (1 + share * 0.9) * k;
      if (!onScreen(x, y, side / 2)) continue;
      const light = 0.45 + 0.55 * ((Math.sin(phi) + 1) / 2);
      c.globalAlpha = opacity * Math.min(1, env * light * 0.6 * 0.16);
      c.drawImage(sprite, x - side / 2, y - side / 2, side, side);
    }
  }

  const running = () => !!painted && !still() && !document.hidden && !away;

  function tick(now: number) {
    frame = 0;
    if (!running()) return;
    frame = requestAnimationFrame(tick);
    if (now - last < FRAME_MS || paused()) return;
    last = now;
    paint(now);
    if (away) halt();
  }

  function run() {
    if (frame || !running()) return;
    frame = requestAnimationFrame(tick);
  }

  function halt() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  }

  // A hidden tab or a request for less motion stops the frames; coming back starts them again.
  const onVisibility = () => (document.hidden ? halt() : run());
  const onMotion = () => {
    if (still()) halt();
    paint(performance.now());
    run();
  };
  document.addEventListener('visibilitychange', onVisibility);
  motion?.addEventListener?.('change', onMotion);
  const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
    size.stale = true;
    if (painted) { paint(performance.now()); run(); }
  });
  resizeObserver?.observe(canvas);

  function draw(ring: CircleRing | null) {
    const now = performance.now();
    shown = ring && ring.r > 0 ? ring : null;
    if (shown) {
      painted = shown;
      fadeTo(1, now);
    } else {
      fadeTo(0, now);
    }
    if (!resizeObserver) size.stale = true;
    // Drawn at once: a growing ring follows its gliding nodes frame by frame.
    paint(now);
    if (painted) run();
    else halt();
  }

  return {
    draw,
    /** The ring asked for, where a growing one starts from; null once it is taken away, even while it fades. */
    get shown() { return shown; },
    /** The view moved: the halo is painted again at once, so it never lags behind the graph. */
    moved() {
      if (!painted) return;
      paint(performance.now());
      // Back in view after the frames stopped outside it: they start again.
      run();
    },
    dispose() {
      halt();
      document.removeEventListener('visibilitychange', onVisibility);
      motion?.removeEventListener?.('change', onMotion);
      resizeObserver?.disconnect();
    },
  };
}
