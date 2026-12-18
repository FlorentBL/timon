/**
 * The repeated read of a list a page keeps fresh (Missions, Stats, inbox…).
 *
 * - One read at a time: a read that left first can never land after, and over,
 *   a newer one. A tick that falls while a read is in flight is owed, and runs
 *   as soon as that read ends, so a slow daemon slows the screen down but never
 *   leaves it staler than one interval.
 * - Paused while nobody can see the page: the window hidden, or the Settings
 *   window open over it. A read in flight is then dropped (its signal aborts)
 *   and the first read on return is immediate.
 *
 * Only background reads of lists opt into this. Mutations, permissions,
 * streams, saves and the work the daemon does stay as they are.
 */
let overlays = 0;
const listeners = new Set<() => void>();

/** Settings is open over the page: the polls under it pause until the returned function runs. */
export function registerSettingsOverlay(): () => void {
  if (++overlays === 1) for (const fn of listeners) fn();
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (--overlays === 0) for (const fn of listeners) fn();
  };
}

/** The stop function, plus `now()`: an event says the list changed, read it
 *  without waiting for the next tick. Under the same rules: behind a read in
 *  flight it is owed (several events, one read), and nothing is read while
 *  the page cannot be seen. The interval starts again from that read. */
export type SecondaryPoll = (() => void) & { now: () => void };

/** Reads now, then every `ms`, under the rules above. Returns the stop function. */
export function startSecondaryPoll(read: (signal: AbortSignal) => Promise<void>, ms: number): SecondaryPoll {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: AbortController | null = null;
  let owed = false;
  let disposed = false;
  let due = 0;
  const paused = () => disposed || overlays !== 0 || (typeof document !== 'undefined' && document.hidden);

  function run() {
    const current = new AbortController();
    inFlight = current;
    void read(current.signal).catch(() => { /* the reader keeps its state */ }).finally(() => {
      if (inFlight !== current) return;
      inFlight = null;
      if (owed) {
        owed = false;
        if (timer !== null) clearTimeout(timer);
        timer = null;
        due = 0;
        sync();
      }
    });
  }

  function sync() {
    if (paused()) {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      owed = false;
      if (inFlight) {
        inFlight.abort();
        inFlight = null;
        due = 0;
      }
      return;
    }
    if (timer !== null) return;
    // Keeps the remaining delay across a quick open and close of Settings; at
    // most one catch-up read on return from a long absence.
    const now = performance.now();
    const ready = now >= due;
    if (ready) due = now + ms;
    timer = setTimeout(() => {
      timer = null;
      sync();
    }, Math.ceil(due - now));
    if (!ready) return;
    if (inFlight) owed = true;
    else run();
  }

  listeners.add(sync);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', sync);
  sync();
  const stop = () => {
    disposed = true;
    listeners.delete(sync);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', sync);
    sync();
  };
  return Object.assign(stop, {
    now() {
      if (paused()) return;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      due = 0;
      sync();
    },
  });
}
