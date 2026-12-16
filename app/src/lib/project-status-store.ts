'use client';

/**
 * One read for every project: the state a daemon route reports for all the
 * projects at once (the containers, the code index), kept in memory and
 * shared by everyone who shows a project.
 *
 * A project's line is mounted on its card, in the Projects view's hidden
 * reporter and in the project's panel, for every project of the page: one
 * request per mount would rerun a full `docker inspect` dozens of times. The
 * store reads the route once per period while someone watches, and stops
 * when the last reader leaves. A failed read keeps the last known state: an
 * empty list would read as every project emptied.
 */

import { useCallback, useSyncExternalStore } from 'react';

export type ProjectStatusStore<T extends { slug: string }> = {
  /** The state of one project, re-read whenever the store changes; `null` before the first read. */
  use(slug: string | null): T | null;
  get(slug: string): T | null;
  /** A gesture answered with the project's new state: shown at once, before the next read. */
  set(item: T): void;
  /** Reads the route now. */
  refresh(): Promise<void>;
  resetForTests(items?: readonly T[]): void;
};

export function createProjectStatusStore<T extends { slug: string }>({ url, read, pollMs }: {
  url: string;
  /** The list out of the route's answer; `null` for an answer not understood. */
  read: (body: unknown) => readonly T[] | null;
  pollMs: number;
}): ProjectStatusStore<T> {
  let items = new Map<string, T>();
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<void> | null = null;
  /** Projects set since the current read was sent: its answer may predate them. */
  const setDuringRead = new Set<string>();

  const key = (slug: string) => slug.toLowerCase();
  const notify = () => { for (const listener of listeners) listener(); };

  async function refresh(): Promise<void> {
    if (inFlight) return inFlight;
    setDuringRead.clear();
    inFlight = (async () => {
      try {
        const response = await fetch(url, { cache: 'no-store' });
        if (!response.ok) return;
        const list = read(await response.json());
        if (!list) return;
        const next = new Map<string, T>();
        for (const item of list) next.set(key(item.slug), item);
        for (const slug of setDuringRead) {
          const written = items.get(slug);
          if (written) next.set(slug, written);
        }
        items = next;
        notify();
      } catch {
        /* keep the last known state */
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    if (listeners.size === 1 && typeof window !== 'undefined') {
      void refresh();
      timer = setInterval(() => { void refresh(); }, pollMs);
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && timer) {
        clearInterval(timer);
        timer = null;
      }
    };
  }

  function get(slug: string): T | null {
    return items.get(key(slug)) ?? null;
  }

  return {
    use(slug) {
      const snapshot = useCallback(() => (slug ? get(slug) : null), [slug]);
      return useSyncExternalStore(subscribe, snapshot, snapshot);
    },
    get,
    set(item) {
      items = new Map(items).set(key(item.slug), item);
      setDuringRead.add(key(item.slug));
      notify();
    },
    refresh,
    resetForTests(seed = []) {
      items = new Map(seed.map((item) => [key(item.slug), item]));
      notify();
    },
  };
}

/** Posts a gesture on a project's route and returns its answer; throws the daemon's refusal. */
export async function postProjectAction(url: string, errorOf: (body: Record<string, unknown>, status: number) => string): Promise<Record<string, unknown>> {
  const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) throw new Error(errorOf(body, response.status));
  return body;
}
