'use client';

/**
 * How the page's search reaches the canvas: the canvas attaches what shows an
 * agent, the search asks for one. Asked from another view, the request waits
 * while the page opens the canvas, which takes it once mounted.
 */
import { createContext, useContext, useEffect } from 'react';

export type AgentsReveal = {
  /** The canvas's side: `show` centres, lights and opens an agent. Returns the detach. */
  attach(show: (name: string) => void): () => void;
  /** The search's side: shows `name` on the canvas, opening it with `openCanvas` when it is not on screen. */
  request(name: string, openCanvas: () => void): void;
};

export function createAgentsReveal(): AgentsReveal {
  let show: ((name: string) => void) | null = null;
  let pending: string | null = null;
  return {
    attach(next) {
      show = next;
      if (pending !== null) {
        const name = pending;
        pending = null;
        next(name);
      }
      return () => { if (show === next) show = null; };
    },
    request(name, openCanvas) {
      if (show) { show(name); return; }
      pending = name;
      openCanvas();
    },
  };
}

export const AgentsRevealContext = createContext<AgentsReveal | null>(null);

/** Attaches the canvas's `show` while it is mounted. */
export function useAgentsReveal(show: (name: string) => void): void {
  const reveal = useContext(AgentsRevealContext);
  useEffect(() => reveal?.attach(show), [reveal, show]);
}
