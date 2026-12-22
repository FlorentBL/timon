import type { PageStep } from './waiting-page.js';

/**
 * When the frame appears. A window that shows up in the first quarter
 * second reads as instant; below about 150 ms it would only flash on a
 * computer where the first interface window follows at once.
 */
export const FRAME_DELAY_MS = 200;

/**
 * How long the frame stays under the first interface window once that one
 * exists: the time for its waiting page to paint, so the person never sees
 * a bare background between the two. Both sit at the same place and size.
 */
export const FRAME_HANDOVER_MS = 400;

/** The slice of the frame's BrowserWindow this logic drives. */
export interface FrameWindow {
  /** Paints the waiting page at this step. */
  paint(step: PageStep): void;
  close(): void;
}

export type FrameDeps = {
  /** Opens the frame at this step; `null` when no window should open now (an app-only launch, a window already there). */
  open: (step: PageStep) => FrameWindow | null;
  /** The release is being verified (a packaged build): the first step shown. */
  verifying: boolean;
  delayMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
};

/**
 * The window shown while Timon starts, before any interface window may open
 * (TODO #439 for the check part). It used to appear only when the release
 * check outlasted a second, and closed with it: the person then faced no
 * window at all until the first interface window, seconds later on Windows.
 * It now appears after `FRAME_DELAY_MS` whatever the check takes, says what
 * is being done (the check, then the service), and stays until a real window
 * replaces it.
 *
 * Its page is the shell's own waiting page: a local document without
 * script, built from the language and the colour scheme only. It reads no
 * conversation, no account, nothing of the release under check.
 */
export class StartupFrame {
  private step: PageStep;
  private window: FrameWindow | null = null;
  private timer: unknown;
  private retired = false;
  private readonly clearTimer: (handle: unknown) => void;

  constructor(private readonly deps: FrameDeps) {
    this.step = deps.verifying ? 'verifying' : 'service';
    const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.timer = setTimer(() => this.show(), deps.delayMs ?? FRAME_DELAY_MS);
  }

  /** On screen now. */
  get shown(): boolean { return this.window !== null; }

  /** Opens it at once, before its delay (a click on the Dock or the tray while the check runs). */
  show(): void {
    if (this.retired || this.window) return;
    this.clearTimer(this.timer);
    this.window = this.deps.open(this.step);
  }

  /** The release check passed: the service comes next. */
  verified(): void {
    if (this.step !== 'verifying') return;
    this.step = 'service';
    this.window?.paint('service');
  }

  /** A real window took over, an update or a failure owns the screen: the frame goes, for good. */
  retire(): void {
    if (this.retired) return;
    this.retired = true;
    this.clearTimer(this.timer);
    const window = this.window;
    this.window = null;
    window?.close();
  }
}
