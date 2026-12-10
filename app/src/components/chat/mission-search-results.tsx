'use client';

import { useEffect, useState } from 'react';
import { Copy } from 'lucide-react';
import { toast } from 'sonner';

import { cn } from '@/lib/utils';
import { t as i18n } from '@/lib/i18n';
import { formatDateTime, formatRelativeTime } from '@/lib/intl';
import { missionDisplayTitle } from '@/lib/mission-title';
import { MISSION_SEARCH_DEBOUNCE_MS, fetchMissionSearch, type MissionSearchAnswer, type MissionSearchResult } from '@/lib/mission-rail-search';
import type { AgentIdentity } from '@/components/agent-avatar';
import { MissionArchivedBadge } from './mission-marks';

export type MissionSearchState =
  | { phase: 'idle' }
  | { phase: 'loading'; q: string; previous: MissionSearchAnswer | null }
  | { phase: 'done'; q: string; answer: MissionSearchAnswer }
  | { phase: 'failed'; q: string };

/**
 * The search behind the field: debounced, the request in flight aborted by
 * the next keystroke, so a slow answer never paints over a newer one.
 * `q === null` is the normal list.
 */
export function useMissionSearch(q: string | null): MissionSearchState {
  const [state, setState] = useState<MissionSearchState>({ phase: 'idle' });
  useEffect(() => {
    if (q === null) {
      setState({ phase: 'idle' });
      return;
    }
    // The rows of the previous query stay under the spinner: the list does
    // not collapse and jump on every keystroke.
    setState((prev) => ({ phase: 'loading', q, previous: prev.phase === 'done' ? prev.answer : prev.phase === 'loading' ? prev.previous : null }));
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      fetchMissionSearch(q, abort.signal).then(
        (answer) => { if (!abort.signal.aborted) setState({ phase: 'done', q, answer }); },
        () => { if (!abort.signal.aborted) setState({ phase: 'failed', q }); },
      );
    }, MISSION_SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [q]);
  return state;
}

/**
 * The results of the Missions widget's search: one row per mission, the
 * information across the width — title, highlighted excerpt, agent, date —
 * and the one action as an icon on hover. A click reopens the mission in the
 * chat, as a row of the normal list does; a right-click opens the row's menu,
 * where an archived result offers its restore without a detour through the
 * Archives view.
 */
export function MissionSearchResults({
  state,
  currentMissionId,
  identityOf,
  onPick,
  onMenu,
  archivedNow,
}: {
  state: Exclude<MissionSearchState, { phase: 'idle' }>;
  currentMissionId: string | null;
  identityOf: (name: string) => AgentIdentity;
  onPick: (id: string) => void;
  /** Right-click on a row; absent = the browser's own menu. */
  onMenu?: (result: MissionSearchResult, x: number, y: number) => void;
  /** Archives and restores made since the answer was read: they win over its `archived`. */
  archivedNow?: Readonly<Record<string, boolean>>;
}) {
  const answer = state.phase === 'done' ? state.answer : state.phase === 'loading' ? state.previous : null;
  const results = answer?.results ?? [];
  return (
    <div className="flex flex-col" data-mission-search-results="" aria-busy={state.phase === 'loading'}>
      <div className="flex items-center gap-1.5 px-2 pb-1 pt-0.5 text-[10.5px] text-muted-foreground/80" role="status">
        {state.phase === 'loading' && <span aria-hidden className="size-2.5 shrink-0 animate-spin rounded-full border border-muted-foreground/60 border-t-transparent" />}
        <span className="min-w-0 truncate">
          {state.phase === 'failed'
            ? i18n('missionSearch.failed')
            : state.phase === 'loading' && !answer
              ? i18n('missionSearch.searching')
              : results.length === 0
                ? i18n('missionSearch.none', { q: state.q })
                : i18n('missionSearch.count', { count: results.length })}
        </span>
      </div>
      {answer?.indexing && (
        <p className="px-2 pb-1.5 text-[10.5px] leading-snug text-[hsl(var(--warning))]">{i18n('missionSearch.indexing')}</p>
      )}
      {results.map((r) => (
        <ResultRow
          key={r.mission_id}
          result={archivedNow && r.mission_id in archivedNow ? { ...r, archived: archivedNow[r.mission_id] } : r}
          q={state.q}
          on={r.mission_id === currentMissionId}
          agentLabel={identityOf(r.agent_name).name || r.agent_name}
          onPick={onPick}
          onMenu={onMenu}
        />
      ))}
    </div>
  );
}

function ResultRow({ result: r, q, on, agentLabel, onPick, onMenu }: {
  result: MissionSearchResult;
  q: string;
  on: boolean;
  agentLabel: string;
  onPick: (id: string) => void;
  onMenu?: (result: MissionSearchResult, x: number, y: number) => void;
}) {
  const title = missionDisplayTitle({ id: r.mission_id, title: r.title, task_title: r.task_title, mission: r.mission }, i18n('missionRail.emptyTitle'));
  const shortTaskId = r.task_id ? r.task_id.slice(0, 8) : null;
  return (
    <div
      className="group relative mb-px"
      data-mission-search-row={r.mission_id}
      data-mission-archived={r.archived ? '' : undefined}
      onContextMenu={onMenu ? (e) => { e.preventDefault(); onMenu(r, e.clientX, e.clientY); } : undefined}
    >
      <button
        type="button"
        onClick={() => onPick(r.mission_id)}
        title={i18n('missionSearch.open')}
        // `items-stretch` spelled out, as in the rail: the desktop's Chromium
        // gives `<button>` `align-items: flex-start`.
        className={cn(
          'flex w-full flex-col items-stretch gap-1 rounded-md px-2 py-2 pr-8 text-left transition-colors hover:bg-muted/60',
          on && 'bg-primary/[0.08]',
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[12.5px] font-medium leading-snug">{title.slice(0, 120)}</span>
          {/* The archived badge's place: painted once the daemon says a mission is archived. */}
          {r.archived && <MissionArchivedBadge />}
        </span>
        {r.match === 'id' ? (
          <span className="truncate text-[11px] text-muted-foreground" title={r.mission_id}>
            <mark className="rounded-sm bg-primary/15 px-px text-foreground">{r.mission_id.slice(0, q.trim().length)}</mark>
            {r.mission_id.slice(q.trim().length)}
          </span>
        ) : (
          <span className="line-clamp-2 break-words text-[11px] leading-snug text-muted-foreground">
            {r.role && <span className="font-medium text-muted-foreground/80">{i18n(`missionSearch.role.${r.role}`)} · </span>}
            {r.excerpt.map((part, i) => (part.match
              ? <mark key={i} className="rounded-sm bg-primary/15 px-px text-foreground">{part.text}</mark>
              : <span key={i}>{part.text}</span>))}
          </span>
        )}
        <span className="flex min-w-0 items-center gap-1.5 text-[10px] tabular-nums text-muted-foreground/75">
          <span className="min-w-0 truncate" title={r.agent_name}>{agentLabel}</span>
          {shortTaskId && <span className="shrink-0 text-muted-foreground/60" title={r.task_title ?? r.task_id ?? undefined}>#{shortTaskId}</span>}
          <span className="ml-auto shrink-0 whitespace-nowrap" title={formatDateTime(r.ts)} suppressHydrationWarning>{formatRelativeTime(r.ts)}</span>
        </span>
      </button>
      <button
        type="button"
        title={i18n('missionSearch.copyId')}
        aria-label={i18n('missionSearch.copyId')}
        onClick={() => { void navigator.clipboard?.writeText(r.mission_id).then(() => toast.success(r.mission_id), () => {}); }}
        className="absolute right-1.5 top-1.5 grid size-6 place-items-center rounded text-muted-foreground opacity-0 outline-none transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100"
      >
        <Copy className="size-3.5" />
      </button>
    </div>
  );
}
