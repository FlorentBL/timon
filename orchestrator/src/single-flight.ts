/**
 * Single-flight guard: a caller that arrives while a run is in progress joins
 * it (and sees its result or failure) instead of starting another. Each guard
 * keeps its own flight, so two unrelated jobs never join each other.
 */
export function createSingleFlight<T>(): (run: () => Promise<T>) => Promise<T> {
  let inFlight: Promise<T> | null = null;
  return (run) => {
    if (inFlight) return inFlight;
    const running = run().finally(() => { if (inFlight === running) inFlight = null; });
    inFlight = running;
    return running;
  };
}
