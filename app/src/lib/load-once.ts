/**
 * A code split loaded at most once at a time. A screen can start it at the
 * gesture that opens it, while its data is read or its address changes, and
 * the component that needs it later awaits the same promise instead of
 * starting the download then. A failed load is forgotten: the next call tries
 * again (a network that came back, a new deployment).
 */
export type Loader<T> = (() => Promise<T>) & {
  /** Whether a load was asked for and has not failed since. */
  readonly requested: boolean;
};

export function loadOnce<T>(load: () => Promise<T>): Loader<T> {
  let pending: Promise<T> | null = null;
  const loader = (() => {
    if (pending) return pending;
    const current = load();
    pending = current;
    current.catch(() => { if (pending === current) pending = null; });
    return current;
  }) as Loader<T>;
  Object.defineProperty(loader, 'requested', { get: () => pending !== null });
  return loader;
}
