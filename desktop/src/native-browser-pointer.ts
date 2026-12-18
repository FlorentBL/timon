// The path and its clock are independent of Electron so tests can model slow renderers.
import { setTimeout as sleep } from 'node:timers/promises';

export type PointerMode = 'instant' | 'fast' | 'natural';

export interface PointerPoint { x: number; y: number }

export interface PointerStep extends PointerPoint {
  /** Wait before dispatching this point, in milliseconds. */
  delayMs: number;
}

export interface PointerPathOptions {
  mode?: PointerMode;
  /** Width of the target, in CSS pixels: a small target is approached more slowly (Fitts). */
  targetWidth?: number;
  /** Random source in [0, 1), injectable so tests are deterministic. */
  random?: () => number;
  /** Viewport size, to keep every point of the curve inside it. */
  viewport?: { width: number; height: number };
}

/** Target width assumed when the caller does not know it: a typical button height. */
export const DEFAULT_TARGET_WIDTH = 24;
/** Below this distance the pointer is already on the target: no trajectory is worth sending. */
const MIN_DISTANCE = 3;
const FITTS_INTERCEPT_MS = 80;
const FITTS_SLOPE_MS = 130;
const MIN_DURATION_MS = 90;
const MAX_DURATION_MS = 480;
/** One CDP point about every frame; the cap keeps a long trip from flooding the page. */
const FRAME_MS = 12;
const MAX_POINTS = 48;
const MIN_POINTS = 4;

/** Movement time of Fitts's law, `a + b·log2(D/W + 1)`, clamped to a believable range. */
export function fittsDurationMs(distance: number, targetWidth: number = DEFAULT_TARGET_WIDTH): number {
  const width = Math.max(1, Number.isFinite(targetWidth) ? targetWidth : DEFAULT_TARGET_WIDTH);
  const time = FITTS_INTERCEPT_MS + FITTS_SLOPE_MS * Math.log2(Math.max(0, distance) / width + 1);
  return Math.min(MAX_DURATION_MS, Math.max(MIN_DURATION_MS, Math.round(time)));
}

/** Minimum-jerk profile: slow start, fast middle, slow end. Maps [0, 1] onto [0, 1]. */
export function minimumJerk(t: number): number {
  const u = Math.min(1, Math.max(0, t));
  return u * u * u * (10 - 15 * u + 6 * u * u);
}

/**
 * The points a pointer sweeps from `from` to `to`, with the wait before each. The last point is
 * exactly `to`; the first is not `from` (the pointer is already there). Empty when the two are
 * closer than a few pixels.
 */
export function pointerPath(from: PointerPoint, to: PointerPoint, options: PointerPathOptions = {}): PointerStep[] {
  const random = options.random ?? Math.random;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (!Number.isFinite(distance) || distance < MIN_DISTANCE || options.mode === 'instant') return [];

  const fast = options.mode === 'fast';
  const duration = fast ? 48 : fittsDurationMs(distance, options.targetWidth);
  const count = fast ? 3 : Math.min(MAX_POINTS, Math.max(MIN_POINTS, Math.round(duration / FRAME_MS)));
  // A cubic Bezier bowed to one side: the bow is a few percent of the distance, as a wrist
  // pivoting does, with its sign and the two control points varying from one trip to the next.
  const nx = -dy / distance;
  const ny = dx / distance;
  const bow = (random() - 0.5) * 0.3 * distance;
  const bow2 = bow * (0.4 + random() * 0.8);
  const c1 = { x: from.x + dx * 0.3 + nx * bow, y: from.y + dy * 0.3 + ny * bow };
  const c2 = { x: from.x + dx * 0.7 + nx * bow2, y: from.y + dy * 0.7 + ny * bow2 };
  // Hand tremor, fading to nothing so that the last point lands exactly on the target.
  const tremor = Math.min(1.5, distance / 150);

  const steps: PointerStep[] = [];
  let elapsed = 0;
  for (let i = 1; i <= count; i += 1) {
    const s = minimumJerk(i / count);
    const m = 1 - s;
    let x = m * m * m * from.x + 3 * m * m * s * c1.x + 3 * m * s * s * c2.x + s * s * s * to.x;
    let y = m * m * m * from.y + 3 * m * m * s * c1.y + 3 * m * s * s * c2.y + s * s * s * to.y;
    if (i < count) {
      const fade = Math.sin(Math.PI * (i / count));
      x += (random() - 0.5) * 2 * tremor * fade;
      y += (random() - 0.5) * 2 * tremor * fade;
    } else {
      x = to.x;
      y = to.y;
    }
    if (options.viewport) {
      x = Math.min(options.viewport.width - 1, Math.max(0, x));
      y = Math.min(options.viewport.height - 1, Math.max(0, y));
    }
    // Time follows the same profile as the distance, so the points bunch up at both ends.
    const at = Math.round(duration * (i / count));
    steps.push({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, delayMs: Math.max(0, at - elapsed) });
    elapsed = at;
  }
  return steps;
}

/** Pause between the press and the release of a click, a few tens of milliseconds like a finger. */
export function clickHoldMs(random: () => number = Math.random): number {
  return 40 + Math.round(random() * 60);
}

/** Older desktop installations may have the original override only in Electron's environment. */
export function pointerMode(setting: unknown, env: Record<string, string | undefined> = process.env): PointerMode {
  const mode = env.TIMON_BROWSER_POINTER_MODE;
  if (mode === 'instant' || mode === 'fast' || mode === 'natural') return mode;
  const legacy = env.TIMON_BROWSER_NATURAL_POINTER?.trim().toLowerCase();
  if (legacy === '0' || legacy === 'false' || legacy === 'off') return 'instant';
  if (legacy === '1' || legacy === 'true' || legacy === 'on') return 'natural';
  return setting === 'instant' || setting === 'natural' ? setting : 'fast';
}

/** CDP acknowledgements consume the travel budget. Never queue stale moves behind a slow frame
 * or let a press overtake the exact final move, even for a stationary or fractional target. */
export async function playPointerPath(
  steps: PointerStep[], target: PointerPoint, move: (point: PointerPoint) => Promise<void>,
  clock = { now: () => performance.now(), wait: (ms: number) => sleep(ms) },
): Promise<void> {
  let due = clock.now();
  for (let i = 0; i < steps.length; i++) {
    due += steps[i]!.delayMs;
    const remaining = due - clock.now();
    if (remaining > 0) await clock.wait(remaining);
    const next = steps[i + 1];
    if (next && clock.now() < due + next.delayMs) await move(steps[i]!);
  }
  await move(target);
}

/**
 * Parameters of the `mouseMoved` events that precede an input. A press that has not happened yet
 * must never be announced: only a move that already carries buttons (a drag in progress) keeps them.
 */
export function glideParams(
  event: { type: string; button: unknown; buttons: number },
  base: { x: number; y: number; modifiers: number },
): { x: number; y: number; modifiers: number; button: unknown; buttons: number } {
  const dragging = event.type === 'move' && event.buttons > 0;
  return { x: base.x, y: base.y, modifiers: base.modifiers, button: dragging ? event.button : 'none', buttons: dragging ? event.buttons : 0 };
}
