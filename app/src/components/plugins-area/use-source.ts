'use client';

/**
 * One list the area reads from the daemon, on its own clock: a source that is
 * slow or failing says so and keeps the others going.
 */
import { useCallback, useEffect, useState } from 'react';

/** Past this, a read still under way says it is slow. */
const SLOW_MS = 1500;
/** Past this, it is given up: a search must not wait for ever. */
const TIMEOUT_MS = 20_000;

export type SourceStatus = 'idle' | 'loading' | 'ready' | 'failed';

export type SourceRead<T> = {
  items: T[];
  /** Part of the answer is missing: one of its reads failed. */
  partial: boolean;
};

export type Source<T> = SourceRead<T> & {
  status: SourceStatus;
  slow: boolean;
  retry: () => void;
};

export function useSource<T>(
  load: (signal: AbortSignal) => Promise<SourceRead<T>>,
  wanted: boolean,
  refreshKey: string,
): Source<T> {
  const [read, setRead] = useState<SourceRead<T> & { status: SourceStatus }>({ items: [], partial: false, status: 'idle' });
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!wanted) return undefined;
    let cancelled = false;
    const controller = new AbortController();
    // A list already read stays on screen while it is read again.
    setRead((current) => (current.status === 'ready' ? current : { ...current, status: 'loading' }));
    setSlow(false);
    const slowTimer = setTimeout(() => setSlow(true), SLOW_MS);
    const giveUp = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const done = (): void => { clearTimeout(slowTimer); clearTimeout(giveUp); setSlow(false); };
    load(controller.signal).then(
      (next) => {
        if (cancelled) return;
        done();
        setRead({ ...next, status: 'ready' });
      },
      () => {
        if (cancelled) return;
        done();
        setRead((current) => ({ ...current, status: 'failed' }));
      },
    );
    return () => {
      cancelled = true;
      clearTimeout(slowTimer);
      clearTimeout(giveUp);
      controller.abort();
    };
  }, [load, wanted, refreshKey, attempt]);

  const retry = useCallback(() => {
    setRead((current) => ({ ...current, status: 'loading' }));
    setAttempt((n) => n + 1);
  }, []);

  return { ...read, slow: slow && read.status === 'loading', retry };
}
