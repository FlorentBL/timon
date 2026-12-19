'use client';

/**
 * When the Kanban board reads its tasks again. It used to poll every 5 s, a
 * hidden tab included, and each read cost the daemon a pass over the task
 * table. Now:
 * - a task starting or closing (the stream's `task_started`, `task_done`,
 *   `task_blocked`) reads the board again, a burst gathered into one read;
 * - a slow poll catches what no event announces (a task created or edited
 *   elsewhere, a follow-up starting);
 * - nothing is read while the tab is hidden: what it missed is read once,
 *   when it comes back to the front.
 */

import { useEffect, useRef } from 'react';
import { sseOn } from '@/lib/sse-stream';

/** The slow poll behind the stream. */
export const BOARD_POLL_MS = 30_000;
/** How long a burst of task events is gathered before one read. */
export const BOARD_COALESCE_MS = 500;
/** The stream events that move a card from one column to another. */
export const BOARD_TASK_EVENTS = ['task_started', 'task_done', 'task_blocked'] as const;

type Timers = {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
  every: (fn: () => void, ms: number) => unknown;
  stopEvery: (handle: unknown) => void;
};

type Visibility = {
  hidden: () => boolean;
  /** Calls `fn` when the tab is shown or hidden; returns the unsubscription. */
  onChange: (fn: () => void) => () => void;
};

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  every: (fn, ms) => setInterval(fn, ms),
  stopEvery: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

const documentVisibility: Visibility = {
  hidden: () => typeof document !== 'undefined' && document.hidden,
  onChange: (fn) => {
    if (typeof document === 'undefined') return () => {};
    document.addEventListener('visibilitychange', fn);
    return () => document.removeEventListener('visibilitychange', fn);
  },
};

export type BoardRefreshOptions = {
  /** Stand-ins for the stream, the clock and the tab: tests drive them. */
  on?: (type: string, fn: (event: MessageEvent) => void) => () => void;
  timers?: Timers;
  visibility?: Visibility;
};

/**
 * Calls `reload` as described above, never for the first read (the caller
 * does it). Returns the stop, which also drops a read still waiting.
 */
export function startBoardRefresh(reload: () => void, options: BoardRefreshOptions = {}): () => void {
  const timers = options.timers ?? realTimers;
  const visibility = options.visibility ?? documentVisibility;
  let stale = false;
  let pending: unknown = null;
  let stopped = false;

  const read = () => {
    if (stopped) return;
    if (visibility.hidden()) { stale = true; return; }
    stale = false;
    reload();
  };
  const soon = () => {
    if (pending !== null) return;
    pending = timers.set(() => { pending = null; read(); }, BOARD_COALESCE_MS);
  };

  const stops = BOARD_TASK_EVENTS.map((type) => (options.on ?? sseOn)(type, soon));
  const poll = timers.every(read, BOARD_POLL_MS);
  const offVisibility = visibility.onChange(() => {
    if (stale && !visibility.hidden()) read();
  });

  return () => {
    stopped = true;
    for (const stop of stops) stop();
    timers.stopEvery(poll);
    if (pending !== null) timers.clear(pending);
    pending = null;
    offVisibility();
  };
}

/** `startBoardRefresh` for a component, while `enabled`; the latest `reload` is called. */
export function useBoardRefresh(reload: () => void, enabled: boolean): void {
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => {
    if (!enabled) return;
    return startBoardRefresh(() => latest.current());
  }, [enabled]);
}
