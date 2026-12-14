/**
 * A finger on a node of the Agents canvas. The node takes the finger: as soon
 * as it drifts past `HOLD_SLOP` the node lifts and follows it, and the canvas
 * stays still (its zoom refuses a lone finger that lands on a node, cf.
 * `zoomTakes`). Resting `LONG_PRESS_MS` without drifting lifts it too, and
 * letting go there opens the node's menu. A second finger anywhere drops the
 * press, lifted or not, and the two fingers pinch the canvas. Released, the
 * press was a tap (the node's card), a drop (the drag ends) or a hold that
 * never moved (the node's menu).
 *
 * `d3.drag` alone cannot do this: it claims a touch on `touchstart` and stops
 * it there, so a second finger could not pinch, and on Android the browser's
 * own long press (a `contextmenu` at about the same delay) opened the node's
 * menu over the lift. The machine is pure: the canvas feeds it the touch
 * events and a clock, a test feeds it numbers.
 */

/** How long a finger rests on a node before the node lifts, in ms. */
export const LONG_PRESS_MS = 420;
/** How far, in px on screen, a finger on a node travels before the node follows it. */
export const HOLD_SLOP = 6;
/** After a lift the browser may still send its own long press (`contextmenu`) and a click: the same gesture. */
export const ECHO_MS = 600;

export type PressPhase = 'pressing' | 'lifted';
export type PressEnd = 'tap' | 'drop' | 'hold' | 'cancel' | null;
export type PressMove = 'wait' | 'drag' | null;

type Timers = { set: (run: () => void, ms: number) => number; clear: (id: number) => void; now: () => number };

const browserTimers: Timers = {
  set: (run, ms) => window.setTimeout(run, ms),
  clear: (id) => window.clearTimeout(id),
  now: () => performance.now(),
};

export type TouchPress = {
  /** A finger landed on a node; `fingers` is how many are on the screen. */
  start(id: number, x: number, y: number, fingers: number): boolean;
  /** Another finger landed anywhere: the press is dropped for a pinch. Says what it was. */
  extraFinger(): PressPhase | null;
  /** `drag` once lifted (the node follows), `wait` while the finger rests, null for another finger. */
  move(id: number, x: number, y: number, fingers: number): PressMove;
  /** The finger left the screen, or the browser took it (`cancelled`). */
  end(id: number, x: number, y: number, cancelled?: boolean): PressEnd;
  /** Drops a press without a word: the canvas went away, a menu opened. */
  reset(): void;
  readonly phase: PressPhase | null;
  /** The finger of the press under way, if any. */
  readonly finger: number | null;
  /** Whether a browser long press or click arriving now belongs to a press: it is swallowed. */
  echoes(): boolean;
};

/** `onLift` gets the screen point where the finger landed. */
export function touchPress(onLift: (x: number, y: number) => void, timers: Timers = browserTimers): TouchPress {
  let press: { id: number; x: number; y: number; phase: PressPhase; timer: number | null; far: boolean } | null = null;
  let lastEnd = Number.NEGATIVE_INFINITY;

  const clearTimer = () => {
    if (press?.timer != null) timers.clear(press.timer);
    if (press) press.timer = null;
  };
  const drop = () => {
    clearTimer();
    press = null;
  };

  return {
    start(id, x, y, fingers) {
      if (press || fingers !== 1) {
        if (press?.phase === 'pressing') drop();
        return false;
      }
      const current = { id, x, y, phase: 'pressing' as PressPhase, timer: null as number | null, far: false };
      current.timer = timers.set(() => {
        if (press !== current) return;
        current.timer = null;
        current.phase = 'lifted';
        onLift(current.x, current.y);
      }, LONG_PRESS_MS);
      press = current;
      return true;
    },
    extraFinger() {
      const phase = press?.phase ?? null;
      if (phase === 'lifted') lastEnd = timers.now();
      drop();
      return phase;
    },
    move(id, x, y, fingers) {
      if (!press || press.id !== id || fingers > 1) return null;
      const far = Math.hypot(x - press.x, y - press.y) > HOLD_SLOP;
      if (press.phase === 'lifted') {
        if (far) press.far = true;
        return 'drag';
      }
      if (!far) return 'wait';
      clearTimer();
      press.phase = 'lifted';
      press.far = true;
      onLift(press.x, press.y);
      // The lift may have refused the press (a drag already under way).
      return press?.phase === 'lifted' ? 'drag' : null;
    },
    end(id, _x, _y, cancelled = false) {
      if (!press || press.id !== id) return null;
      const { phase, far } = press;
      drop();
      if (phase === 'pressing') return cancelled ? 'cancel' : 'tap';
      lastEnd = timers.now();
      if (cancelled) return 'cancel';
      return far ? 'drop' : 'hold';
    },
    reset: drop,
    get phase() { return press?.phase ?? null; },
    get finger() { return press?.id ?? null; },
    echoes() {
      return press !== null || timers.now() - lastEnd < ECHO_MS;
    },
  };
}

/**
 * `d3.drag`'s filter on a node: the mouse and the pen drag at once, as on a
 * desktop; a finger is left to `touchPress`.
 */
export function dragsAtOnce(event: Event): boolean {
  if (typeof TouchEvent !== 'undefined' && event instanceof TouchEvent) return false;
  if (event.type.startsWith('touch')) return false;
  const mouse = event as MouseEvent;
  return !mouse.ctrlKey && !mouse.button;
}

/**
 * `d3.zoom`'s filter on the canvas. A lone finger that lands on a node is the
 * node's, never a pan: d3.zoom took it on `touchstart`, before the node could
 * say it was held, and the canvas slid under the finger. A second finger is
 * let through wherever it lands, and d3.zoom then reads every finger on the
 * screen (`event.touches`), the node's included, at its current place: a pinch
 * with no jump. The mouse and the wheel keep d3.zoom's own rule.
 */
export function zoomTakes(event: Event, onNode: (target: EventTarget | null) => boolean): boolean {
  if (event.type === 'touchstart') {
    const touches = (event as TouchEvent).touches;
    return !(touches && touches.length === 1 && onNode(event.target));
  }
  const mouse = event as MouseEvent;
  return (!mouse.ctrlKey || event.type === 'wheel') && !mouse.button;
}
