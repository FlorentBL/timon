'use client';

/**
 * Whether the area is drawn for a narrow screen, as `max-[900px]:` says it.
 * `null` on the server and while hydrating: both heads are then in the page,
 * each hidden by its own media query.
 */
import { useSyncExternalStore } from 'react';

const WIDE = '(min-width: 900px)';

function subscribe(changed: () => void): () => void {
  const media = window.matchMedia?.(WIDE);
  media?.addEventListener('change', changed);
  return () => media?.removeEventListener('change', changed);
}

const read = (): boolean | null => (window.matchMedia ? !window.matchMedia(WIDE).matches : false);
const unknown = (): boolean | null => null;

export function useNarrow(): boolean | null {
  return useSyncExternalStore(subscribe, read, unknown);
}
