'use client';

/**
 * "Upcoming runs": the schedules over the next seven days, day by day, and
 * beside them what can fire at any time (calls from a service, events). A
 * paused schedule is shown where it would have run, saying it will not.
 */

import { t } from '@/lib/i18n';
import { formatDate, formatTime } from '@/lib/intl';
import { cn } from '@/lib/utils';
import { thenText, whenText } from './automation-text';
import { agendaRuns, type Automation } from './automations';
import { SourceTile } from './automation-list';

const DAYS = 7;

function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayTitle(ms: number, now: number): string {
  if (dayKey(ms) === dayKey(now)) return t('triggersView.agenda.today', { date: formatDate(ms, { weekday: 'long', day: 'numeric', month: 'long' }) });
  if (dayKey(ms) === dayKey(now + 24 * 3600_000)) return t('triggersView.agenda.tomorrow', { date: formatDate(ms, { weekday: 'long', day: 'numeric', month: 'long' }) });
  return formatDate(ms, { weekday: 'long', day: 'numeric', month: 'long' });
}

function Line({ item, onOpen, agentLabel, selected }: { item: Automation; onOpen: (item: Automation) => void; agentLabel: (name: string) => string; selected: boolean }): React.ReactElement {
  return (
    <button
      type="button"
      onClick={() => onOpen(item)}
      aria-current={selected ? 'true' : undefined}
      data-agenda-other={item.id}
      className={cn('flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left', selected ? 'bg-muted' : 'hover:bg-muted/50')}
    >
      <SourceTile source={item.source} attention={item.attention !== null} />
      <span className={cn('min-w-0 flex-1', !item.enabled && 'opacity-55')}>
        <span className="block truncate text-[13px] font-medium">{item.name}</span>
        <span className="block truncate text-[12px] text-muted-foreground">{whenText(item)} <span aria-hidden>→</span> {thenText(item.actions, agentLabel)}</span>
      </span>
      {!item.enabled ? <span className="shrink-0 text-[11.5px] text-muted-foreground">{t('triggersView.paused')}</span> : null}
    </button>
  );
}

export function AgendaView({ items, onOpen, agentLabel, selected, now }: {
  items: readonly Automation[];
  onOpen: (item: Automation) => void;
  agentLabel: (name: string) => string;
  selected: string | null;
  now: number;
}): React.ReactElement {
  // A paused schedule would fill the week with runs that will not happen: it is named once, under the agenda.
  const runs = agendaRuns(items.filter((item) => item.enabled), { from: now, days: DAYS });
  const paused = items.filter((item) => item.source === 'schedule' && !item.enabled);
  const days: { key: string; at: number; runs: typeof runs }[] = [];
  for (const run of runs) {
    const key = dayKey(run.at);
    const last = days[days.length - 1];
    if (last?.key === key) last.runs.push(run);
    else days.push({ key, at: run.at, runs: [run] });
  }
  const others = items.filter((item) => item.source !== 'schedule');
  return (
    <div className="grid gap-3 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]" data-triggers-agenda="">
      <section className="min-w-0 rounded-2xl bg-card px-4 py-4" aria-label={t('triggersView.agenda.title')}>
        <h2 className="m-0 text-[14px] font-semibold">{t('triggersView.agenda.title')}</h2>
        <p className="m-0 mt-0.5 text-[12px] text-muted-foreground">{t('triggersView.agenda.hint', { days: DAYS })}</p>
        {days.length === 0 ? <p className="m-0 mt-4 text-[13px] text-muted-foreground">{t('triggersView.agenda.none')}</p> : null}
        {days.map((day) => (
          <div key={day.key} className="mt-4" data-agenda-day={day.key}>
            <h3 className="m-0 mb-1.5 text-[11.5px] font-medium first-letter:uppercase text-muted-foreground">{dayTitle(day.at, now)}</h3>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {day.runs.map((run) => (
                <li key={`${run.item.id}-${run.at}`}>
                  <button
                    type="button"
                    onClick={() => onOpen(run.item)}
                    aria-current={run.item.id === selected ? 'true' : undefined}
                    data-agenda-run={run.item.id}
                    className={cn(
                      'grid w-full grid-cols-[3.75rem_minmax(0,1fr)_auto] items-center gap-3 rounded-xl px-3 py-2 text-left',
                      run.item.id === selected ? 'bg-muted' : 'bg-muted/40 hover:bg-muted/70',
                    )}
                  >
                    <span className="text-[13px] font-semibold tabular-nums text-sky-600 dark:text-sky-300">{formatTime(run.at, { hour: 'numeric', minute: '2-digit' })}</span>
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] font-medium">{run.item.name}</span>
                      <span className="block truncate text-[12px] text-muted-foreground">
                        {thenText(run.item.actions, agentLabel)}
                      </span>
                    </span>
                    <span
                      aria-hidden
                      className={cn('h-2 w-2 rounded-full', run.item.attention ? 'bg-destructive' : 'bg-[hsl(var(--success))]')}
                    />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {paused.length ? (
          <p className="m-0 mt-5 text-[12px] text-muted-foreground" data-agenda-paused="">
            {t('triggersView.agenda.paused', { count: paused.length })}{' '}
            {paused.map((item, index) => (
              <span key={item.id}>
                {index ? ', ' : ''}
                <button type="button" onClick={() => onOpen(item)} className="text-foreground/80 hover:underline">{item.name}</button>
              </span>
            ))}
          </p>
        ) : null}
      </section>
      <section className="min-w-0 rounded-2xl bg-card px-3 py-4" aria-label={t('triggersView.agenda.anytime')}>
        <h2 className="m-0 px-1 text-[14px] font-semibold">{t('triggersView.agenda.anytime')}</h2>
        <p className="m-0 mt-0.5 px-1 text-[12px] text-muted-foreground">{t('triggersView.agenda.anytimeHint')}</p>
        {others.length === 0 ? <p className="m-0 mt-4 px-1 text-[13px] text-muted-foreground">{t('triggersView.agenda.noOthers')}</p> : null}
        <div className="mt-3 flex flex-col gap-0.5">
          {others.map((item) => <Line key={item.id} item={item} onOpen={onOpen} agentLabel={agentLabel} selected={item.id === selected} />)}
        </div>
      </section>
    </div>
  );
}
