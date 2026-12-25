'use client';

/**
 * "When" for a schedule, without cron: every N minutes or hours, every day,
 * some days of the week or one day of the month, at one or more times. The
 * expression is still there for whoever wants it, and the next runs are shown
 * under the picker so the person sees what they set.
 */

import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { t } from '@/lib/i18n';
import { formatDateTime, formatList } from '@/lib/intl';
import { cn } from '@/lib/utils';
import { dayName } from './automation-text';
import {
  cronFromDraft, draftFromCron, nextRuns, SCHEDULE_MODES, switchMode,
  type Clock, type ScheduleDraft, type ScheduleMode, type ScheduleProblem,
} from './schedule';

export const PICKER_INPUT = 'h-9 rounded-lg bg-field-page px-2.5 text-[13px] outline-none ring-1 ring-border [@media_(pointer:coarse)]:text-[16px] focus-visible:ring-primary';
/** Monday first, as a week is read where the interface is used most; Sunday is 0. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];

const pad = (n: number) => String(n).padStart(2, '0');
const toInput = (clock: Clock) => `${pad(clock.h)}:${pad(clock.m)}`;
function fromInput(value: string): Clock | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  return h < 24 && m < 60 ? { h, m } : null;
}

export type ScheduleValue = { cron: string | null; problem: ScheduleProblem | null };

function Times({ times, set }: { times: Clock[]; set: (times: Clock[]) => void }): React.ReactElement {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-[13px] text-muted-foreground">{t('triggersView.picker.at')}</span>
      {times.map((clock, index) => (
        <span key={index} className="inline-flex items-center gap-0.5">
          <input
            type="time"
            value={toInput(clock)}
            onChange={(e) => {
              const next = fromInput(e.target.value);
              if (next) set(times.map((c, i) => (i === index ? next : c)));
            }}
            aria-label={t('triggersView.picker.timeN', { n: index + 1 })}
            className={PICKER_INPUT}
            data-schedule-time={index}
          />
          {times.length > 1 ? (
            <button type="button" onClick={() => set(times.filter((_, i) => i !== index))} aria-label={t('triggersView.picker.removeTime', { n: index + 1 })} className="grid h-7 w-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </span>
      ))}
      {times.length < 6 ? (
        <button
          type="button"
          onClick={() => set([...times, { h: Math.min(23, (times[times.length - 1]?.h ?? 8) + 4), m: times[0]?.m ?? 0 }])}
          className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-[12.5px] text-primary hover:bg-muted"
          data-schedule-add-time=""
        >
          <Plus className="h-3.5 w-3.5" />{t('triggersView.picker.addTime')}
        </button>
      ) : null}
    </div>
  );
}

function NumberField({ value, min, max, label, onChange, testId }: { value: number; min: number; max: number; label: string; onChange: (n: number) => void; testId: string }): React.ReactElement {
  return (
    <input
      type="number" min={min} max={max} value={Number.isFinite(value) ? value : ''}
      onChange={(e) => onChange(e.target.value === '' ? Number.NaN : Number(e.target.value))}
      aria-label={label}
      className={cn(PICKER_INPUT, 'w-20')}
      data-schedule-number={testId}
    />
  );
}

export function SchedulePicker({ cron, tz, onChange, idPrefix }: {
  cron: string;
  tz?: string | null;
  onChange: (value: ScheduleValue) => void;
  idPrefix: string;
}): React.ReactElement {
  const [draft, setDraft] = useState<ScheduleDraft>(() => draftFromCron(cron));
  const built = cronFromDraft(draft);
  const problem = built.ok ? null : built.problem;

  function update(next: ScheduleDraft) {
    setDraft(next);
    const result = cronFromDraft(next);
    onChange(result.ok ? { cron: result.cron, problem: null } : { cron: null, problem: result.problem });
  }

  const now = Date.now();
  const runs = built.ok ? nextRuns(built.cron, { from: now, to: now + 62 * 24 * 3600_000, tz: tz || undefined, max: 3 }) : [];
  const modeId = `${idPrefix}-schedule-mode`;

  return (
    <div className="flex flex-col gap-2.5" data-schedule-picker="">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={modeId} className="sr-only">{t('triggersView.picker.mode')}</label>
        <select
          id={modeId}
          value={draft.mode}
          onChange={(e) => update(switchMode(draft, e.target.value as ScheduleMode))}
          className={PICKER_INPUT}
          data-schedule-mode=""
        >
          {SCHEDULE_MODES.map((mode) => <option key={mode} value={mode}>{t(`triggersView.picker.modes.${mode}`)}</option>)}
        </select>
        {draft.mode === 'minutes' ? (
          <>
            <NumberField testId="every" value={draft.every} min={1} max={59} label={t('triggersView.picker.everyMinutes')} onChange={(every) => update({ ...draft, every })} />
            <span className="text-[13px] text-muted-foreground">{t('triggersView.picker.minutes')}</span>
          </>
        ) : null}
        {draft.mode === 'hours' ? (
          <>
            <NumberField testId="every" value={draft.every} min={1} max={23} label={t('triggersView.picker.everyHours')} onChange={(every) => update({ ...draft, every })} />
            <span className="text-[13px] text-muted-foreground">{t('triggersView.picker.hoursAtMinute')}</span>
            <NumberField testId="minute" value={draft.minute} min={0} max={59} label={t('triggersView.picker.minute')} onChange={(minute) => update({ ...draft, minute: Number.isFinite(minute) ? Math.max(0, Math.min(59, minute)) : 0 })} />
          </>
        ) : null}
        {draft.mode === 'monthly' ? (
          <>
            <span className="text-[13px] text-muted-foreground">{t('triggersView.picker.onDay')}</span>
            <NumberField testId="day" value={draft.day} min={1} max={31} label={t('triggersView.picker.day')} onChange={(day) => update({ ...draft, day })} />
          </>
        ) : null}
      </div>

      {draft.mode === 'weekly' ? (
        <div className="flex flex-wrap gap-1" role="group" aria-label={t('triggersView.picker.days')}>
          {WEEK.map((day) => {
            const on = draft.days.includes(day);
            return (
              <button
                key={day}
                type="button"
                aria-pressed={on}
                aria-label={dayName(day)}
                onClick={() => update({ ...draft, days: on ? draft.days.filter((d) => d !== day) : [...draft.days, day] })}
                className={cn('h-8 min-w-10 rounded-lg px-2 text-[12.5px] capitalize', on ? 'bg-primary/15 font-medium text-foreground ring-1 ring-primary/50' : 'bg-background text-muted-foreground ring-1 ring-border hover:text-foreground')}
                data-schedule-day={day}
              >
                {dayName(day, 'short')}
              </button>
            );
          })}
        </div>
      ) : null}

      {draft.mode === 'daily' || draft.mode === 'weekly' || draft.mode === 'monthly' ? (
        <Times times={draft.times} set={(times) => update({ ...draft, times })} />
      ) : null}

      {draft.mode === 'cron' ? (
        <input
          value={draft.expr}
          onChange={(e) => update({ mode: 'cron', expr: e.target.value })}
          aria-label={t('triggersView.picker.cron')}
          placeholder="0 9 * * 1"
          // code-font: a cron expression
          className={cn(PICKER_INPUT, 'w-full font-mono')}
          data-schedule-cron=""
        />
      ) : null}

      {problem ? (
        <p role="alert" className="m-0 text-[12px] text-destructive" data-schedule-problem={problem}>{t(`triggersView.picker.problems.${problem}`)}</p>
      ) : (
        <p className="m-0 text-[12px] text-muted-foreground" data-schedule-next="">
          {runs.length
            ? t('triggersView.picker.next', { runs: formatList(runs.map((ms) => formatDateTime(ms, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }))) })
            : t('triggersView.picker.noNext')}
          {built.ok && draft.mode !== 'cron' ? (
            // code-font: the cron expression the picker wrote
            <span className="ml-1.5 font-mono text-[11.5px] opacity-80">({built.cron})</span>
          ) : null}
        </p>
      )}
    </div>
  );
}
