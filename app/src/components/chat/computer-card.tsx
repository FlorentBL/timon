'use client';

/**
 * What an agent does on the computer, as ONE card in the thread: a plain title ("Calculator — 4 clicks,
 * 1 entry"), its state, a thumbnail of the window it sees (click to enlarge) and, folded, the list of its
 * actions taken from the journal. The calls it stands for are grouped by `groupComputerCalls`.
 */

import { useEffect, useState } from 'react';
import { AppWindow, ChevronRight, Loader2, ShieldAlert, Check } from 'lucide-react';
import {
  computerThumbUrl, fetchMissionComputerJournal, summarizeComputerCalls,
  entriesOfGroup, actionDetail, type ComputerCallLike, type ComputerCardEntry,
} from '@/lib/computer-card';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';

function clock(at: number): string {
  return new Date(at).toTimeString().slice(0, 8);
}

export function ComputerCard({ tools, missionId, journal }: { tools: readonly ComputerCallLike[]; missionId: string | null; journal: ComputerCardEntry[] | null }) {
  const [open, setOpen] = useState(false);
  const [zoom, setZoom] = useState(false);
  const view = summarizeComputerCalls(tools, journal ?? []);
  const thumb = missionId && view.thumb ? computerThumbUrl(missionId, view.thumb) : null;
  const Icon = view.state === 'running' ? Loader2 : view.state === 'refused' ? ShieldAlert : Check;
  const stateLabel = view.state === 'refused' && view.code ? t('computerCard.state.refusedWith', { code: view.code }) : t(`computerCard.state.${view.state}`);
  const rows = journalRows(tools, journal);
  return (
    <div data-computer-card={view.state} role="group" aria-label={view.title}
      className="mt-1 w-full min-w-[16rem] max-w-xl space-y-2 rounded-lg bg-background/70 p-2.5 text-foreground">
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <AppWindow aria-hidden className="size-4 shrink-0 text-primary" />
        <span className="min-w-0 flex-1 truncate font-medium" title={view.title}>{view.title}</span>
        <span className={cn('inline-flex shrink-0 items-center gap-1 text-[11px]', view.state === 'refused' ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground')}>
          <Icon aria-hidden className={cn('size-3', view.state === 'running' && 'animate-spin')} />
          {stateLabel}
        </span>
      </div>
      {thumb && (
        <>
          <button type="button" onClick={() => setZoom(true)} aria-label={t('computerCard.enlarge')} title={t('computerCard.enlarge')} className="block rounded-md">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img alt={t('computerCard.thumbAlt')} src={thumb} referrerPolicy="no-referrer" className="max-h-44 w-full max-w-[20rem] rounded-md bg-muted object-contain object-left-top" />
          </button>
          <Dialog open={zoom} onOpenChange={setZoom}>
            <DialogContent className="chat-media-lightbox max-w-[min(96vw,1400px)] p-3">
              <DialogTitle className="sr-only">{view.title}</DialogTitle>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="chat-media-full" src={thumb} alt={view.title} referrerPolicy="no-referrer" />
            </DialogContent>
          </Dialog>
        </>
      )}
      <div>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
          className="-ml-1 inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground">
          <ChevronRight aria-hidden className={cn('size-3 transition-transform', open && 'rotate-90')} />
          {t('computerCard.details', { count: rows.length })}
        </button>
        {open && (
          <ol data-computer-actions="" className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
            {rows.map((row, index) => (
              <li key={index} className="grid grid-cols-[auto_1fr_auto] gap-x-2">
                <span className="tabular-nums">{row.time}</span>
                <span className="min-w-0 truncate" title={row.label}>{row.label}</span>
                <span className={cn('tabular-nums', row.ok ? '' : 'text-amber-700 dark:text-amber-400')}>{row.result}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

interface Row { time: string; label: string; result: string; ok: boolean }

/** The lines of the unfolded list: the journal's (time, action, result, duration), else the calls' own. */
function journalRows(tools: readonly ComputerCallLike[], journal: ComputerCardEntry[] | null): Row[] {
  const view = summarizeComputerCalls(tools, journal ?? []);
  const mine = journal ? entriesOfGroup(tools, journal) : [];
  if (mine.length > 0) {
    return mine.map((e) => {
      const detail = actionDetail(e.command, e.args);
      return {
        time: clock(e.at),
        label: detail ? `${e.command} · ${detail}` : e.command,
        result: e.result === 'ok' ? `${t('computerCard.ok')} · ${e.duration_ms} ms` : e.result,
        ok: e.result === 'ok',
      };
    });
  }
  return view.actions.map((a) => ({ time: '', label: a.detail ? `${a.command} · ${a.detail}` : a.command, result: '', ok: true }));
}

/** One journal read per conversation and per change of its calls, shared by every card of a bubble. */
export function useMissionComputerJournal(missionId: string | null, enabled: boolean, version: unknown, pollMs = 0): ComputerCardEntry[] | null {
  const [entries, setEntries] = useState<ComputerCardEntry[] | null>(null);
  useEffect(() => {
    if (!enabled || !missionId) return;
    let live = true;
    const read = () => { void fetchMissionComputerJournal(missionId).then((next) => { if (live && next) setEntries(next); }); };
    read();
    // While a call is still running (a batch of steps is one call), the journal keeps growing: read it again so the
    // card's picture follows the steps instead of waiting for the call's answer.
    const timer = pollMs > 0 ? setInterval(read, pollMs) : null;
    return () => { live = false; if (timer) clearInterval(timer); };
  }, [missionId, enabled, version, pollMs]);
  return entries;
}
