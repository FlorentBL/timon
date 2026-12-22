/**
 * Long synchronous sweeps written as generators: each `yield` marks a point
 * where the event loop may take over. What runs between two yields stays one
 * synchronous step, so a sweep that decides and deletes within one step never
 * races a request that changes the decision.
 */

/** Runs the whole sweep at once, as the plain synchronous function it replaces. */
export function drain<T>(steps: Generator<unknown, T>): T {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/**
 * Runs the sweep in slices of about `sliceMs`, handing the event loop back
 * between them. Resolves with the sweep's result, or `undefined` once
 * `stopped()` says so (checked between slices); rejects with what it throws.
 */
export function runInSlices<T>(
  steps: Generator<unknown, T>,
  opts: { sliceMs?: number; stopped?: () => boolean } = {},
): Promise<T | undefined> {
  const sliceMs = opts.sliceMs ?? 10;
  return new Promise((resolve, reject) => {
    const slice = (): void => {
      try {
        if (opts.stopped?.()) {
          steps.return(undefined as T);
          resolve(undefined);
          return;
        }
        const until = performance.now() + sliceMs;
        for (;;) {
          const r = steps.next();
          if (r.done) { resolve(r.value); return; }
          if (performance.now() >= until) break;
        }
      } catch (err) {
        reject(err);
        return;
      }
      setImmediate(slice);
    };
    setImmediate(slice);
  });
}
