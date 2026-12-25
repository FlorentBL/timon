/**
 * What the voice sphere spends: how finely it draws, and how often. Every
 * device starts with the full rendering; only a measured lack of speed takes
 * something away, step by step and never back up during a call.
 */

/** Physical pixels drawn per CSS pixel, best first. Every edge is computed
 *  smooth, so this is fineness alone, and nearly the whole cost. A plain screen
 *  starts at twice its density too: the finest rays are thinner than its
 *  pixels. */
export const PIXEL_RATIOS = [2, 1.5, 1.2, 1] as const;

/** Time between two images. The same through a whole call, whatever is said:
 *  the eye sees a change of rhythm on a thin moving comet better than it sees
 *  the rhythm itself. */
export const FULL_FRAME_MS = 1000 / 60;
/** For a device that cannot hold the full rhythm: half of it, evenly, looks
 *  smoother than anything uneven in between. */
export const HALF_FRAME_MS = 1000 / 30;

/** Time between two ticks of the display: shrinks at once, grows slowly, so one
 *  late tick is not taken for a slower screen. */
export function trackTick(tickMs: number, elapsedMs: number): number {
  return elapsedMs < tickMs ? Math.max(1, elapsedMs) : Math.min(elapsedMs, tickMs * 1.1);
}

/** Whether to draw on this tick. The tolerance keeps the images evenly spaced
 *  on any screen: every tick at 60 or 90 Hz, one in two at 120 Hz. */
export function isFrameDue(sinceDrawnMs: number, budgetMs: number, tickMs: number): boolean {
  return sinceDrawnMs >= budgetMs - Math.min(tickMs, budgetMs) * 0.6;
}

export type Governor = {
  /** Index in `PIXEL_RATIOS`. */
  rung: number;
  /** Time meant between two images: full rhythm, or half of it. */
  frameMs: number;
  /** Time spent and time allowed in the window being measured. */
  spentMs: number;
  allowedMs: number;
  images: number;
  slowWindows: number;
  /** Slowness before the last step down, to tell what the step gained. */
  before: number | null;
  /** Steps in a row that gained nothing. */
  vain: number;
  /** Time since the last hitch. */
  sinceHitchMs: number;
};

export function startGovernor(rung: number): Governor {
  return {
    rung, frameMs: FULL_FRAME_MS, spentMs: 0, allowedMs: 0, images: 0, slowWindows: 0, before: null, vain: 0, sinceHitchMs: Infinity,
  };
}

const WINDOW_MS = 1500;
/** Below 48 images a second where 60 were due. */
const SLOW = 1.25;
const SLOW_WINDOWS = 2;
/** Below 20 where 60 were due: no second look, and two rungs at once. */
const AWFUL = 3;
const AWFUL_WINDOW_MS = 1000;
const AWFUL_IMAGES = 3;
/** One image this late may be anything (a page busy for a moment) and is not
 *  held against the drawing, unless it happens again soon. */
const HITCH_MS = 200;
const HITCHES_APART_MS = 4000;

function stepDown(governor: Governor, slowness: number, by: number, rungs: number): Governor {
  // Fewer pixels are left to give up, or giving some up changed nothing (the
  // time goes elsewhere): what is left is to draw half as often.
  if (governor.vain >= 2 || governor.rung >= rungs - 1) {
    if (governor.frameMs >= HALF_FRAME_MS) return governor;
    return { ...governor, frameMs: HALF_FRAME_MS, slowWindows: 0, before: null, vain: 0 };
  }
  return { ...governor, rung: Math.min(rungs - 1, governor.rung + by), slowWindows: 0, before: slowness };
}

/**
 * Counts one image, `elapsedMs` after the last, on a screen that shows one
 * every `screenMs`. The time the page spent hidden must not be given: from
 * here it could not be told from a device that is very slow.
 */
export function governFrame(governor: Governor, image: { elapsedMs: number; screenMs: number }, rungs: number): Governor {
  const { elapsedMs } = image;
  const hitch = elapsedMs > HITCH_MS;
  const sinceHitchMs = hitch ? 0 : governor.sinceHitchMs + elapsedMs;
  if (hitch && governor.sinceHitchMs > HITCHES_APART_MS) return { ...governor, sinceHitchMs };

  const spentMs = governor.spentMs + elapsedMs;
  const allowedMs = governor.allowedMs + Math.max(governor.frameMs, image.screenMs);
  const images = governor.images + 1;
  const slowness = spentMs / allowedMs;
  const awful = slowness >= AWFUL && spentMs >= AWFUL_WINDOW_MS && images >= AWFUL_IMAGES;
  if (!awful && spentMs < WINDOW_MS) return { ...governor, sinceHitchMs, spentMs, allowedMs, images };

  const next = { ...governor, sinceHitchMs, spentMs: 0, allowedMs: 0, images: 0 };
  if (slowness <= SLOW) return { ...next, slowWindows: 0, before: null, vain: 0 };
  if (next.before !== null) {
    next.vain = slowness > next.before * 0.92 ? next.vain + 1 : 0;
    next.before = null;
  }
  if (awful) return stepDown(next, slowness, 2, rungs);
  next.slowWindows += 1;
  return next.slowWindows < SLOW_WINDOWS ? next : stepDown(next, slowness, 1, rungs);
}
