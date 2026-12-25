/**
 * When the voice sphere draws. Fed with every tick of the display, it says
 * which ones deserve an image, how much time each image stands for, and lowers
 * the quality when the device does not follow. Pure, so that a slow phone and
 * a page coming back can be played in a test.
 */
import { FULL_FRAME_MS, governFrame, isFrameDue, PIXEL_RATIOS, startGovernor, trackTick } from './voice-sphere-quality';

/** Ticks watched before the first image. They tell how fast this screen runs
 *  when nothing is drawn, and leave the shaders time to compile. */
const WARM_UP_TICKS = 10;
/** Slowest screen believed: a busy page looks like one while the call opens. */
const SLOWEST_SCREEN_MS = 50;
/** Ticks in a row that prove a screen faster than it seemed. */
const QUICK_TICKS = 3;

export type Image = {
  /** Time since the last image; 0 for the first one, or after a rest. */
  elapsedMs: number;
  /** Time meant between two images on this screen. */
  allowedMs: number;
  /** The quality has just changed. */
  lowered: boolean;
};

export type Pace = {
  readonly rung: number;
  readonly frameMs: number;
  /** One tick of the display; null when there is nothing to draw on it. */
  tick(now: number): Image | null;
  /** Nobody is looking (hidden page, sphere out of sight): the time until the
   *  next tick is neither slowness nor motion to catch up with. */
  rest(): void;
  /** The shaders are to be compiled again. */
  warmUp(): void;
};

export function createPace(rung: number): Pace {
  let governor = startGovernor(rung);
  let lastTick: number | null = null;
  let lastImage: number | null = null;
  let tickMs = 1000;
  let warming: number[] | null = [];
  let screenMs = FULL_FRAME_MS;
  let quick = 0;

  return {
    get rung() { return governor.rung; },
    get frameMs() { return governor.frameMs; },
    tick(now) {
      const elapsed = lastTick === null ? 0 : now - lastTick;
      lastTick = now;
      if (elapsed > 0) tickMs = trackTick(tickMs, elapsed);
      if (warming) {
        if (elapsed > 0) warming.push(elapsed);
        if (warming.length < WARM_UP_TICKS) return null;
        // The faster ticks: opening a call keeps the page busy.
        const pace = warming.sort((a, b) => a - b)[2]!;
        screenMs = Math.min(SLOWEST_SCREEN_MS, Math.max(FULL_FRAME_MS, pace));
        warming = null;
        return null;
      }
      quick = elapsed > 0 && elapsed < screenMs * 0.75 ? quick + 1 : 0;
      if (quick >= QUICK_TICKS) screenMs = Math.max(FULL_FRAME_MS, elapsed);

      const elapsedMs = lastImage === null ? 0 : now - lastImage;
      if (lastImage !== null && !isFrameDue(elapsedMs, governor.frameMs, tickMs)) return null;
      const allowedMs = Math.max(governor.frameMs, screenMs);
      const before = governor.rung;
      if (lastImage !== null) governor = governFrame(governor, { elapsedMs, screenMs }, PIXEL_RATIOS.length);
      lastImage = now;
      return { elapsedMs, allowedMs, lowered: governor.rung !== before };
    },
    rest() {
      lastTick = null;
      lastImage = null;
      quick = 0;
      governor = { ...governor, spentMs: 0, allowedMs: 0, images: 0 };
    },
    warmUp() {
      warming = [];
    },
  };
}
