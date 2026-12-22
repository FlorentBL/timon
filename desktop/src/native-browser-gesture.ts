import { BrowserCommandError } from './native-browser-protocol.js';

/** One deadline includes the queue, target resolution, pointer path and button hold. */
export class BrowserGesture {
  private readonly signal?: AbortSignal;
  private readonly deadline?: number;
  private pressed = false;
  private release?: () => Promise<unknown>;
  get held(): boolean { return this.release !== undefined; }

  constructor(deadline: unknown, signal?: AbortSignal) {
    if (deadline !== undefined) {
      if (typeof deadline !== 'number' || !Number.isSafeInteger(deadline)) throw new BrowserCommandError('Invalid browser deadline.');
      this.deadline = Math.min(deadline, Date.now() + 45_000);
      const timeout = AbortSignal.timeout(Math.max(0, this.deadline - Date.now()));
      signal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    }
    this.signal = signal;
  }

  private failure() {
    return this.pressed
      ? new BrowserCommandError('The gesture may have taken effect. Check the page before continuing.', 409, 'browser_result_unknown')
      : new BrowserCommandError('The browser command expired or was cancelled.', 504, 'browser_command_timeout');
  }

  check(): void {
    // A busy event loop can dispatch the next CDP call before the timer callback.
    if (this.signal?.aborted || (this.deadline !== undefined && Date.now() >= this.deadline)) throw this.failure();
  }

  /** Interrupt the wait, including when Chromium never acknowledges a press. */
  async wait<T>(work: () => Promise<T>): Promise<T> {
    this.check();
    const signal = this.signal;
    if (!signal) return work();
    let cancel!: () => void;
    const interrupted = new Promise<never>((_, reject) => {
      cancel = () => reject(this.failure());
      signal.addEventListener('abort', cancel, { once: true });
    });
    try {
      const result = await Promise.race([work(), interrupted]);
      this.check();
      return result;
    } finally { signal.removeEventListener('abort', cancel); }
  }

  async press(send: () => Promise<unknown>, release: () => Promise<unknown>): Promise<void> {
    await this.wait(() => {
      this.check();
      this.pressed = true;
      this.release = release;
      return send();
    });
  }

  /**
   * An effect the page may already have seen, without a press to send: a select option set by a script.
   * `disarm` takes it back once the reply proves nothing changed, so a plain refusal stays a refusal.
   */
  arm(): void { this.pressed = true; }
  disarm(): void { this.pressed = false; }

  /** Cleanup bypasses cancellation. Never repeat a release whose acknowledgement was lost. */
  async lift(atDestination?: () => Promise<unknown>): Promise<void> {
    const release = this.release;
    this.release = undefined;
    if (release) await (atDestination ?? release)();
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    this.check();
    try {
      const result = await work();
      this.check();
      return result;
    } catch (error) {
      if (this.pressed) throw this.failure();
      throw error;
    } finally {
      try { await this.lift(); } catch { throw this.failure(); }
    }
  }
}
