/**
 * Whether the daemon's HTTP API answers yet (#290).
 *
 * Some work started at boot ends up calling the daemon back (a schedule
 * trigger's script runs the `timon` CLI, which talks to the API). Fired
 * before the server listens, it fails with "no Timon daemon answers". Boot
 * flips this once the sockets are bound; consumers wait on it instead of
 * sleeping for a guessed delay.
 */
let listening = false;
const waiters = new Set<() => void>();

export function markHttpListening(): void {
  if (listening) return;
  listening = true;
  const pending = [...waiters];
  waiters.clear();
  for (const fn of pending) {
    try { fn(); } catch (err) { console.error('[timon] http-ready listener failed:', err); }
  }
}

export function isHttpListening(): boolean {
  return listening;
}

/** Runs `fn` once the API listens (at once if it already does). Returns a cancel function. */
export function whenHttpListening(fn: () => void): () => void {
  if (listening) { fn(); return () => undefined; }
  waiters.add(fn);
  return () => { waiters.delete(fn); };
}

/** Test seam: back to the not-listening state. */
export function resetHttpListeningForTests(): void {
  listening = false;
  waiters.clear();
}
