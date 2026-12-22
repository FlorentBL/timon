/**
 * What the voice sphere spends: how often it draws, and how finely. Every
 * device starts with the full rendering; only a measured lack of speed takes
 * something away, one rung at a time and never back up during a call.
 */
import type { VoiceSphereState } from './voice-sphere-palette';

export type Quality = {
  pixelRatio: number;
  /** Multisampling of the scene: what makes the outline smooth. */
  samples: number;
  /** Shorter side of the image the glow is computed from; 0 draws a plain
   *  halo instead. */
  glowSize: number;
};

const RUNGS: readonly Quality[] = [
  { pixelRatio: 2, samples: 4, glowSize: 224 },
  { pixelRatio: 1.5, samples: 4, glowSize: 224 },
  { pixelRatio: 1.25, samples: 2, glowSize: 112 },
  { pixelRatio: 1, samples: 2, glowSize: 0 },
];

/** The rungs that differ on this screen, best first. */
export function qualityLadder(devicePixelRatio: number): Quality[] {
  const ladder: Quality[] = [];
  for (const rung of RUNGS) {
    const next = { ...rung, pixelRatio: Math.min(rung.pixelRatio, Math.max(1, devicePixelRatio)) };
    const last = ladder.at(-1);
    if (last && last.pixelRatio === next.pixelRatio && last.samples === next.samples && last.glowSize === next.glowSize) continue;
    ladder.push(next);
  }
  return ladder;
}

export const FULL_FRAME_MS = 1000 / 60;
export const CALM_FRAME_MS = 1000 / 30;

/** Time a change of state takes to settle: drawn at full rate. */
const SETTLE_MS = 900;
const QUIET_LEVEL = 0.04;

/** The time between two images the current motion deserves. Slow drifting
 *  looks the same at half the rate, for half the heat. */
export function frameBudget(input: { state: VoiceSphereState; level: number; sinceChangeMs: number }): number {
  if (input.sinceChangeMs < SETTLE_MS || input.state === 'speaking') return FULL_FRAME_MS;
  // The beat of 'thinking' is slow by design, whatever its level.
  if (input.state === 'thinking') return CALM_FRAME_MS;
  return input.level > QUIET_LEVEL ? FULL_FRAME_MS : CALM_FRAME_MS;
}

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
  rung: number;
  /** Time spent and time allowed in the window being measured. */
  spentMs: number;
  allowedMs: number;
  slowWindows: number;
  /** Slowness before the last step down, to tell what the step gained. */
  before: number | null;
  /** Steps in a row that gained nothing. */
  vain: number;
};

export function startGovernor(rung: number): Governor {
  return { rung, spentMs: 0, allowedMs: 0, slowWindows: 0, before: null, vain: 0 };
}

const WINDOW_MS = 1500;
/** Below 48 images a second where 60 were due. */
const SLOW = 1.25;
const SLOW_WINDOWS = 2;
/** A gap this long is a pause of the page, and says nothing of the GPU. */
const PAUSE_MS = 250;

/**
 * Counts one drawn image. Two slow windows in a row take one rung down. When
 * two steps gained nothing, the slowness is not ours (a screen capped by the
 * battery saver, a busy page) and the quality left is kept.
 */
export function governFrame(governor: Governor, frame: { elapsedMs: number; allowedMs: number }, rungs: number): Governor {
  if (frame.elapsedMs > PAUSE_MS) return { ...governor, spentMs: 0, allowedMs: 0 };
  const spentMs = governor.spentMs + frame.elapsedMs;
  const allowedMs = governor.allowedMs + frame.allowedMs;
  if (spentMs < WINDOW_MS) return { ...governor, spentMs, allowedMs };

  const slowness = spentMs / allowedMs;
  const next = { ...governor, spentMs: 0, allowedMs: 0 };
  if (slowness <= SLOW) return { ...next, slowWindows: 0, before: null, vain: 0 };
  if (next.before !== null) {
    next.vain = slowness > next.before * 0.92 ? next.vain + 1 : 0;
    next.before = null;
  }
  next.slowWindows += 1;
  if (next.slowWindows < SLOW_WINDOWS || next.vain >= 2 || next.rung >= rungs - 1) return next;
  return { ...next, rung: next.rung + 1, slowWindows: 0, before: slowness };
}
