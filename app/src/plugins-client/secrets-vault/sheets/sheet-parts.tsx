'use client';

/**
 * The few pieces the Secrets sections of the agent, project and mission sheets
 * share: a plain list of rows (a name, one sentence under it), an optional
 * action at the right, and a read hook that never paints a half answer.
 *
 * Sober on purpose: theme tokens only, no coloured badge. `primary` marks the
 * one thing that waits for a decision (a secret nobody receives yet).
 */

import { useCallback, useEffect, useState, type DependencyList, type ReactElement, type ReactNode } from 'react';
import { t } from '@/lib/i18n';
import { formatDate } from '@/lib/intl';
import type { Phrase, Read } from '@/lib/secrets-effective';
import { cn } from '@/lib/utils';

export type Loaded<T> =
  | { state: 'loading' }
  | { state: 'error'; message: string; status: number }
  | { state: 'ready'; data: T };

/** Reads once per change of `deps`, aborting the read a newer one replaces. `reload` reads again. */
export function useSecretsRead<T>(read: (signal: AbortSignal) => Promise<Read<T>>, deps: DependencyList): { loaded: Loaded<T>; reload: () => void } {
  const [loaded, setLoaded] = useState<Loaded<T>>({ state: 'loading' });
  const [round, setRound] = useState(0);
  const reload = useCallback(() => setRound((n) => n + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setLoaded(result.ok ? { state: 'ready', data: result.data } : { state: 'error', message: result.message, status: result.status });
    }).catch(() => { /* aborted: a newer read answers */ });
    return () => controller.abort();
    // `read` is rebuilt on every render by the caller; `deps` says when it really changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, round]);
  return { loaded, reload };
}

export function tr(phrase: Phrase): string {
  return t(phrase.key, phrase.vars);
}

/** "until 19 Dec": the expiry of a secret, short. */
export function untilLabel(expiresAt: number | null): string | null {
  if (expiresAt === null) return null;
  return t('secretsViews.sheet.until', { date: formatDate(expiresAt, { day: 'numeric', month: 'short' }) });
}

export function SheetNote({ children, role }: { children: ReactNode; role?: 'alert' }): ReactElement {
  return <p role={role} className={cn('m-0 text-[13px]', role === 'alert' ? 'text-destructive' : 'text-muted-foreground')}>{children}</p>;
}

/** The label above a list. */
export function SheetLabel({ children }: { children: ReactNode }): ReactElement {
  return <p className="m-0 mb-1.5 text-[13px] text-muted-foreground">{children}</p>;
}

/**
 * One secret: its name, a sentence, and at most one action. `attention` is the
 * accent of what waits for someone, and is meant for one row at a time.
 */
export function SecretRow({ name, line, attention = false, action }: { name: string; line?: string | null; attention?: boolean; action?: ReactNode }): ReactElement {
  return (
    <li data-secret-row={name} className="flex items-center justify-between gap-3 rounded-lg bg-muted px-3 py-2.5">
      <div className="min-w-0">
        {/* code-font: an environment variable name */}
        <div className="truncate font-mono text-[13px] font-medium text-foreground">{name}</div>
        {line ? (
          <div className={cn('mt-0.5 flex items-center gap-1.5 text-xs', attention ? 'text-primary' : 'text-muted-foreground')}>
            {attention ? <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-primary" /> : null}
            <span className="min-w-0 break-words">{line}</span>
          </div>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </li>
  );
}

export function SecretList({ children, label }: { children: ReactNode; label?: string }): ReactElement {
  return <ul aria-label={label} className="m-0 flex list-none flex-col gap-1.5 p-0">{children}</ul>;
}

/** The one-line message of a read in flight or refused: never an empty section that reads as "no secrets". */
export function ReadState({ loaded }: { loaded: Loaded<unknown> }): ReactElement | null {
  if (loaded.state === 'loading') return <SheetNote>{t('secretsViews.sheet.loading')}</SheetNote>;
  if (loaded.state === 'error') {
    return <SheetNote role="alert">{loaded.status === 403 ? t('secretsViews.sheet.forbidden') : t('secretsViews.sheet.error', { message: loaded.message })}</SheetNote>;
  }
  return null;
}
