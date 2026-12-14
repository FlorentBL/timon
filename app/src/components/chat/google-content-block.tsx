'use client';

/**
 * A tool result read from Gmail, Calendar or Drive, in its own block of the
 * thread: where it comes from (the service and the account), until when it is
 * kept, and, once that date is past or the account disconnected, the marker
 * "Google content expired (30-day rule)" in place of the content
 * (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §6, Workspace AI Tools Addendum).
 *
 * Part of the tool call's body (`tool-call.tsx`), not a plugin slot: a
 * replacement would be handed the content of every account, while the
 * connector gives a plugin an account's data only once that account granted
 * it (ADR §7).
 *
 * Whether the content shows is decided here, at each render, from the mark,
 * the clock and the accounts still connected: an open conversation drops a
 * result the moment it reaches its date, or when its account disappears from
 * the list, without waiting for the daemon's daily erase to reach the screen.
 */

import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react';
import { CalendarDays, Cloud, HardDrive, Mail, type LucideIcon } from 'lucide-react';
import {
  accountOfMark, googleContentState, parseGoogleAccountNames,
  type GoogleAccountName, type GoogleContentMark, type GoogleContentService, type GoogleContentState,
} from '@/lib/google-content';
import { t } from '@/lib/i18n';
import { formatDate, formatDateTime } from '@/lib/intl';
import { cn } from '@/lib/utils';

/* ── Connected accounts, shared by every block ─────────────────────────── */

/** The connector page's proxy (session cookie; the daemon checks `mcp:manage`). */
const ACCOUNTS_URL = '/api/ui/google/accounts';
const FRESH_MS = 60_000;
const POLL_MS = 5 * 60_000;

type AccountsStore = { names: GoogleAccountName[] | null; readAt: number; inflight: boolean };
const store: AccountsStore = { names: null, readAt: 0, inflight: false };
const listeners = new Set<() => void>();
let stopWatching: (() => void) | null = null;

function emit(): void {
  for (const listener of listeners) listener();
}

/**
 * Reads the connected accounts again. A refusal (no `mcp:manage`, no
 * connector) leaves the list unknown, which hides nothing: the daemon's erase
 * still reaches the thread when it is read again.
 */
export function refreshGoogleAccountNames(force = true): void {
  if (store.inflight || (!force && Date.now() - store.readAt < FRESH_MS)) return;
  store.inflight = true;
  void fetch(ACCOUNTS_URL, { cache: 'no-store' })
    .then(async (r) => (r.ok ? parseGoogleAccountNames(await r.json().catch(() => null)) : null))
    .catch(() => null)
    .then((names) => {
      store.names = names;
      store.readAt = Date.now();
      store.inflight = false;
      emit();
    });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!stopWatching) {
    refreshGoogleAccountNames(false);
    // Coming back to the window after disconnecting an account elsewhere.
    const onFocus = () => refreshGoogleAccountNames(false);
    window.addEventListener('focus', onFocus);
    const timer = setInterval(() => refreshGoogleAccountNames(false), POLL_MS);
    stopWatching = () => { window.removeEventListener('focus', onFocus); clearInterval(timer); };
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && stopWatching) { stopWatching(); stopWatching = null; }
  };
}

function useGoogleAccountNames(): GoogleAccountName[] | null {
  return useSyncExternalStore(subscribe, () => store.names, () => null);
}

/** Tests: forget the accounts read. */
export function resetGoogleAccountNamesForTests(): void {
  stopWatching?.();
  stopWatching = null;
  listeners.clear();
  store.names = null;
  store.readAt = 0;
  store.inflight = false;
}

/* ── State of one block ────────────────────────────────────────────────── */

/** setTimeout's ceiling (about 24.8 days): a later date is waited for in steps. */
const MAX_TIMER = 2 ** 31 - 1;

/** The block's state, which turns to expired by itself when its date comes. */
export function useGoogleContentState(mark: GoogleContentMark): { state: GoogleContentState; email: string | null } {
  const accounts = useGoogleAccountNames();
  const [now, setNow] = useState(() => Date.now());
  const state = googleContentState(mark, now, accounts);
  const waitUntil = state.kind === 'live' ? state.expiresAt : null;
  useEffect(() => {
    if (waitUntil === null) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(Math.max(0, waitUntil - Date.now()) + 50, MAX_TIMER));
    return () => clearTimeout(timer);
  }, [waitUntil, now]);
  return { state, email: accounts ? accountOfMark(mark, accounts)?.email ?? null : null };
}

const SERVICE_ICON: Readonly<Record<GoogleContentService, LucideIcon>> = { gmail: Mail, calendar: CalendarDays, drive: HardDrive };

function serviceName(service: GoogleContentService | null): string {
  if (service === 'gmail') return t('chatGoogle.serviceGmail');
  if (service === 'calendar') return t('chatGoogle.serviceCalendar');
  if (service === 'drive') return t('chatGoogle.serviceDrive');
  return t('chatGoogle.serviceGoogle');
}

function whenText(state: GoogleContentState): { text: string; title?: string } {
  if (state.kind === 'live') {
    return { text: t('chatGoogle.keptUntil', { date: formatDate(state.expiresAt) }), title: formatDateTime(state.expiresAt) };
  }
  if (state.reason === 'disconnected') {
    return state.at === null
      ? { text: t('chatGoogle.disconnected') }
      : { text: t('chatGoogle.disconnectedOn', { date: formatDate(state.at) }), title: formatDateTime(state.at) };
  }
  return state.at === null
    ? { text: t('chatGoogle.badgeExpired') }
    : { text: t('chatGoogle.expiredOn', { date: formatDate(state.at) }), title: formatDateTime(state.at) };
}

/**
 * The result of a Google tool. `resultHtml` is the result as the thread
 * rendered it (escaped by `renderToolResult`); it is drawn only while the
 * content is live.
 */
export function GoogleToolResult({ mark, resultHtml }: { mark: GoogleContentMark; resultHtml: string | null }): ReactElement {
  const { state, email } = useGoogleContentState(mark);
  const Icon = mark.service ? SERVICE_ICON[mark.service] : Cloud;
  const service = serviceName(mark.service);
  const when = whenText(state);
  const live = state.kind === 'live';
  return (
    <section
      className={cn('google-content', !live && 'google-content-expired')}
      data-google-state={state.kind}
      aria-label={t('chatGoogle.label', { service })}
    >
      <div className="google-content-head">
        <Icon className="size-3.5 shrink-0" aria-hidden />
        <span className="google-content-origin">{service}</span>
        {email && <span className="google-content-account">{email}</span>}
        <span className="google-content-when" title={when.title}>{when.text}</span>
      </div>
      {live
        ? resultHtml !== null && <div dangerouslySetInnerHTML={{ __html: resultHtml }} />
        : <p className="google-content-marker">{t('chatGoogle.expired')}</p>}
    </section>
  );
}

/** The quiet tag on the call's summary line: the result is Google's, or no longer there. */
export function GoogleContentBadge({ mark }: { mark: GoogleContentMark }): ReactElement {
  const { state } = useGoogleContentState(mark);
  return (
    <span className={cn('google-content-badge', state.kind === 'expired' && 'google-content-badge-expired')}>
      {state.kind === 'live' ? t('chatGoogle.badge') : t('chatGoogle.badgeExpired')}
    </span>
  );
}
