/**
 * Short-lived memory for the filesystem lookups the daemon repeats on every
 * spawn and every git call: the links of a path, the PATH handed to git, the
 * file a binary name resolves to. Each one costs a few syscalls, which Windows
 * turns into NTFS and antivirus work: a busy daemon spent most of its main
 * thread there, and its HTTP answers queued behind (ETW trace of 0.1.13).
 *
 * Every cache registered here is emptied at the SAME moment, once the window
 * has passed: a value built from another cached value (the PATH filtered with
 * cached links) is never older than one window, whatever the nesting. What a
 * key cannot see (a link swapped, a binary installed by hand) is therefore
 * noticed within `HOST_CACHE_TTL_MS`; what a key does see (PATH, the
 * configuration's write list, a pin) is noticed at once.
 */

/** Long enough to absorb a burst of git calls, short enough that a change made by hand shows up at once for a person. */
export const HOST_CACHE_TTL_MS = 3_000;

/** A cache holding more than this many keys starts over: keys carry PATH values, which mission environments vary. */
const MAX_ENTRIES = 2_000;

let clock: () => number = Date.now;
let sweptAt = Number.NEGATIVE_INFINITY;
const registered: Map<string, unknown>[] = [];

/** Empties every cache once the window has passed, or when the clock went back. */
function sweep(): void {
  const now = clock();
  if (now >= sweptAt && now - sweptAt < HOST_CACHE_TTL_MS) return;
  sweptAt = now;
  for (const cache of registered) cache.clear();
}

export type HostCache<V> = {
  get(key: string): V | undefined;
  set(key: string, value: V): void;
};

/** A cache emptied with every other one of this module. */
export function hostCache<V>(): HostCache<V> {
  const entries = new Map<string, V>();
  registered.push(entries);
  return {
    get(key) {
      sweep();
      return entries.get(key);
    },
    set(key, value) {
      sweep();
      if (entries.size >= MAX_ENTRIES) entries.clear();
      entries.set(key, value);
    },
  };
}

/** Forgets everything now: after an install, a pin change, or between tests. */
export function clearHostCaches(): void {
  sweptAt = Number.NEGATIVE_INFINITY;
  for (const cache of registered) cache.clear();
}

/** Tests only: the clock the window is measured with (`null` = the real one). */
export function setHostCacheClockForTest(now: (() => number) | null): void {
  clock = now ?? Date.now;
  clearHostCaches();
}
