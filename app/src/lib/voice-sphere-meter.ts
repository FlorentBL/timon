/**
 * What the voice sphere really did on this device during a call. A phone has
 * no console: these numbers go with the report of the call, and tell a slow
 * drawing (few images, no long task) from a busy page (long tasks).
 */
import { FULL_FRAME_MS } from './voice-sphere-quality';

export type SphereReport = {
  images: number;
  /** Images a second while the sphere was in sight. */
  fps: number;
  /** Longest time between two images, the opening of the sphere left out. */
  worstMs: number;
  /** Share of the images that came half an interval late, or more. */
  slowShare: number;
  /** Quality at the end: 0 is the finest. */
  rung: number;
  /** Rhythm aimed at in the end: 60, or 30 on a device that cannot hold it. */
  targetFps: number;
  /** Mean time the page spends on one image. The GPU's own time is not in it. */
  drawMs: number;
  /** Blocks of more than 50 ms on the page's thread, whoever caused them, and
   *  their total; null where the browser does not tell. */
  longTasks: number | null;
  longTaskMs: number | null;
};

const LATE = 1.5;
const round = (value: number, digits = 0) => Math.round(value * 10 ** digits) / 10 ** digits;

export function createSphereMeter() {
  const zero = () => ({
    images: 0, gaps: 0, spentMs: 0, worstMs: 0, late: 0, draws: 0, drawMs: 0,
    rung: 0, frameMs: FULL_FRAME_MS, longTasks: 0, longTaskMs: 0,
  });
  let sum = zero();
  /** Outlives a call: the sphere may be on the page before the call opens. */
  let watched = false;
  return {
    /** A call starts. */
    begin(): void {
      sum = zero();
    },
    image(image: { elapsedMs: number; allowedMs: number; rung: number; frameMs: number }): void {
      sum.images += 1;
      sum.rung = image.rung;
      sum.frameMs = image.frameMs;
      // The first image, or the first after a rest, follows nothing. The second
      // of the call waits for the first drawing, which sets the GPU up: counted,
      // it would be the worst gap of every call and hide the real one.
      if (image.elapsedMs <= 0 || sum.images <= 2) return;
      sum.gaps += 1;
      sum.spentMs += image.elapsedMs;
      sum.worstMs = Math.max(sum.worstMs, image.elapsedMs);
      if (image.elapsedMs > image.allowedMs * LATE) sum.late += 1;
    },
    drawn(ms: number): void {
      sum.draws += 1;
      if (sum.draws === 1) return;
      sum.drawMs += ms;
    },
    /** The browser tells about long tasks: from here, none means none. */
    watching(): void {
      watched = true;
    },
    longTask(ms: number): void {
      sum.longTasks += 1;
      sum.longTaskMs += ms;
    },
    /** Null when the sphere never drew. */
    read(): SphereReport | null {
      if (sum.images === 0) return null;
      return {
        images: sum.images,
        fps: sum.spentMs > 0 ? round((sum.gaps * 1000) / sum.spentMs, 1) : 0,
        worstMs: round(sum.worstMs),
        slowShare: sum.gaps > 0 ? round(sum.late / sum.gaps, 3) : 0,
        rung: sum.rung,
        targetFps: round(1000 / sum.frameMs),
        drawMs: sum.draws > 1 ? round(sum.drawMs / (sum.draws - 1), 2) : 0,
        longTasks: watched ? sum.longTasks : null,
        longTaskMs: watched ? round(sum.longTaskMs) : null,
      };
    },
  };
}

/** One call at a time in a page, one sphere: they meet here. */
export const sphereMeter = createSphereMeter();
