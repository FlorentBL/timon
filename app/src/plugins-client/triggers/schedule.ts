/**
 * Schedules as a person reads them: a cron expression turned into "every
 * Monday at 8:00", the runs it makes over the next days (the agenda), and the
 * picker's draft turned back into cron.
 *
 * Kept free of React and of the translation catalogue so each part is tested on
 * its own: `describeCron` returns a shape, the page words it. The daemon stays
 * the judge of what runs (`cron-parser`); this side only reads the five fields
 * it is given, the same way, and says nothing it cannot read.
 */
import { dateTimeFormat } from '@/lib/intl';

/** One field of a cron expression: the values it allows, or null for `*` (any). */
export type CronFields = {
  minute: number[];
  hour: number[];
  dom: number[] | null;
  month: number[] | null;
  dow: number[] | null;
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function atom(text: string, names: readonly string[] | null, offset: number): number | null {
  if (/^\d+$/.test(text)) return Number(text);
  if (!names) return null;
  const index = names.indexOf(text.toLowerCase());
  return index < 0 ? null : index + offset;
}

/** `*`, `n`, `a-b`, `*\/s`, `a-b/s`, `n/s` and lists of them; null when a part is out of range or unknown. */
function field(text: string, min: number, max: number, names: readonly string[] | null = null, nameOffset = 0): number[] | null {
  const out = new Set<number>();
  for (const part of text.split(',')) {
    const [range, stepText, extra] = part.split('/');
    if (extra !== undefined || range === undefined || range === '') return null;
    const step = stepText === undefined ? 1 : /^\d+$/.test(stepText) ? Number(stepText) : 0;
    if (step < 1) return null;
    let from: number | null;
    let to: number | null;
    if (range === '*') { from = min; to = max; } else if (range.includes('-')) {
      const [a, b, more] = range.split('-');
      if (more !== undefined || a === undefined || b === undefined) return null;
      from = atom(a, names, nameOffset);
      to = atom(b, names, nameOffset);
    } else {
      from = atom(range, names, nameOffset);
      // `5/15` runs from 5 to the end, as cron reads it.
      to = stepText === undefined ? from : max;
    }
    if (from === null || to === null || from < min || to > max || from > to) return null;
    for (let value = from; value <= to; value += step) out.add(value);
  }
  return [...out].sort((a, b) => a - b);
}

/** The five fields, or null for anything else (six fields, `@daily`, a typo). */
export function parseCron(expr: string): CronFields | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [m, h, dom, mon, dow] = parts as [string, string, string, string, string];
  const minute = field(m, 0, 59);
  const hour = field(h, 0, 23);
  const days = dom === '*' ? null : field(dom, 1, 31);
  const months = mon === '*' ? null : field(mon, 1, 12, MONTHS, 1);
  // Sunday is 0 or 7.
  const weekdays = dow === '*' ? null : field(dow, 0, 7, DAYS, 0);
  if (!minute || !hour || (dom !== '*' && !days) || (mon !== '*' && !months) || (dow !== '*' && !weekdays)) return null;
  const dowSet = weekdays ? [...new Set(weekdays.map((d) => d % 7))].sort((a, b) => a - b) : null;
  return { minute, hour, dom: days, month: months, dow: dowSet };
}

export type Clock = { h: number; m: number };

/** What a schedule says, in a shape the page words; `custom` when nothing simpler reads it. */
export type ScheduleShape =
  | { kind: 'minutes'; every: number }
  | { kind: 'hourly'; minute: number }
  | { kind: 'hours'; every: number; minute: number }
  | { kind: 'daily'; times: Clock[] }
  | { kind: 'weekdays'; times: Clock[] }
  | { kind: 'weekends'; times: Clock[] }
  | { kind: 'weekly'; days: number[]; times: Clock[] }
  | { kind: 'monthly'; days: number[]; times: Clock[] }
  | { kind: 'custom'; expr: string };

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const same = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/** `*\/n` over a whole field: the step n, else null. */
function stepOf(values: readonly number[], min: number, max: number): number | null {
  if (values.length < 2 || values[0] !== min) return null;
  const step = values[1]! - values[0]!;
  return same(values, range(0, Math.floor((max - min) / step)).map((i) => min + i * step)) ? step : null;
}

export function describeCron(expr: string): ScheduleShape {
  const custom: ScheduleShape = { kind: 'custom', expr: expr.trim() };
  const f = parseCron(expr);
  if (!f || f.month) return custom;
  const everyHour = same(f.hour, range(0, 23));
  if (!f.dom && !f.dow && everyHour) {
    if (f.minute.length === 1) return { kind: 'hourly', minute: f.minute[0]! };
    const every = stepOf(f.minute, 0, 59);
    if (every) return { kind: 'minutes', every };
    return custom;
  }
  if (f.minute.length !== 1) return custom;
  const minute = f.minute[0]!;
  if (!f.dom && !f.dow && f.hour.length > 1) {
    // "Every 6 hours" reads better than four times from midnight.
    const every = stepOf(f.hour, 0, 23);
    if (every) return { kind: 'hours', every, minute };
  }
  const times = f.hour.map((h) => ({ h, m: minute }));
  if (times.length > 6) return custom;
  if (f.dom && f.dow) return custom;
  if (f.dom) return { kind: 'monthly', days: f.dom, times };
  if (!f.dow || f.dow.length === 7) return { kind: 'daily', times };
  if (same(f.dow, [1, 2, 3, 4, 5])) return { kind: 'weekdays', times };
  if (same(f.dow, [0, 6])) return { kind: 'weekends', times };
  return { kind: 'weekly', days: f.dow, times };
}

// ── The runs to come ────────────────────────────────────────────────────

type LocalParts = { month: number; day: number; weekday: number; hour: number; minute: number };
const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
function partsIn(ms: number, tz: string | undefined): LocalParts | null {
  let format: Intl.DateTimeFormat;
  try {
    // en-US whatever the interface language: these parts are read as numbers and
    // English weekday names, never shown. An unknown zone throws: no run to list.
    format = dateTimeFormat({
      timeZone: tz, hourCycle: 'h23', month: 'numeric', day: 'numeric', weekday: 'short', hour: 'numeric', minute: 'numeric',
    }, 'en-US');
  } catch { return null; }
  const parts: Record<string, string> = {};
  for (const part of format.formatToParts(ms)) parts[part.type] = part.value;
  const weekday = WEEKDAY_INDEX[parts.weekday ?? ''];
  if (weekday === undefined) return null;
  return { month: Number(parts.month), day: Number(parts.day), weekday, hour: Number(parts.hour) % 24, minute: Number(parts.minute) };
}

/** Cron's day rule: with both a day of month and a weekday set, either one is enough. */
function dayMatches(f: CronFields, p: LocalParts): boolean {
  if (f.month && !f.month.includes(p.month)) return false;
  if (f.dom && f.dow) return f.dom.includes(p.day) || f.dow.includes(p.weekday);
  if (f.dom) return f.dom.includes(p.day);
  if (f.dow) return f.dow.includes(p.weekday);
  return true;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * The runs of `expr` in `[from, to)`, read in `tz` (the machine's zone when
 * absent), at most `max`. Walks hour by hour, so a zone half an hour off UTC
 * and a change of time are read as the clock on the wall reads them.
 */
export function nextRuns(expr: string, opts: { from: number; to: number; tz?: string; max?: number }): number[] {
  const f = parseCron(expr);
  if (!f) return [];
  const max = opts.max ?? 50;
  const out: number[] = [];
  const minutes = new Set(f.minute);
  for (let start = Math.floor(opts.from / HOUR) * HOUR; start < opts.to && out.length < max; start += HOUR) {
    const first = partsIn(start, opts.tz);
    if (!first) return [];
    // The local hour turns where the local minute reaches 60 again.
    const cuts = first.minute === 0 ? [start] : [start, start + (60 - first.minute) * MINUTE];
    for (let i = 0; i < cuts.length; i++) {
      const at = cuts[i]!;
      const p = i === 0 ? first : partsIn(at, opts.tz);
      if (!p || !f.hour.includes(p.hour) || !dayMatches(f, p)) continue;
      const end = cuts[i + 1] ?? start + HOUR;
      for (let ms = at; ms < end; ms += MINUTE) {
        const minute = p.minute + (ms - at) / MINUTE;
        if (minutes.has(minute) && ms >= opts.from && ms < opts.to) out.push(ms);
      }
    }
  }
  return out.sort((a, b) => a - b).slice(0, max);
}

// ── The picker ──────────────────────────────────────────────────────────

export type ScheduleDraft =
  | { mode: 'minutes'; every: number }
  | { mode: 'hours'; every: number; minute: number }
  | { mode: 'daily'; times: Clock[] }
  | { mode: 'weekly'; days: number[]; times: Clock[] }
  | { mode: 'monthly'; day: number; times: Clock[] }
  | { mode: 'cron'; expr: string };

export const SCHEDULE_MODES = ['minutes', 'hours', 'daily', 'weekly', 'monthly', 'cron'] as const;
export type ScheduleMode = (typeof SCHEDULE_MODES)[number];

export type ScheduleProblem = 'times_minutes' | 'times_empty' | 'days_empty' | 'cron_invalid' | 'every_range';

/** The picker's view of an expression: the simple form when it reads it, the cron field otherwise. */
export function draftFromCron(expr: string): ScheduleDraft {
  const shape = describeCron(expr);
  switch (shape.kind) {
    case 'minutes': return { mode: 'minutes', every: shape.every };
    case 'hourly': return { mode: 'hours', every: 1, minute: shape.minute };
    case 'hours': return { mode: 'hours', every: shape.every, minute: shape.minute };
    case 'daily': return { mode: 'daily', times: shape.times };
    case 'weekdays': return { mode: 'weekly', days: [1, 2, 3, 4, 5], times: shape.times };
    case 'weekends': return { mode: 'weekly', days: [0, 6], times: shape.times };
    case 'weekly': return { mode: 'weekly', days: shape.days, times: shape.times };
    case 'monthly': return shape.days.length === 1 ? { mode: 'monthly', day: shape.days[0]!, times: shape.times } : { mode: 'cron', expr: expr.trim() };
    default: return { mode: 'cron', expr: expr.trim() };
  }
}

/** Several times share one minute field: 9:00 and 13:00 are one expression, 9:00 and 13:30 are not. */
function timeFields(times: readonly Clock[]): { ok: true; minute: number; hours: string } | { ok: false; problem: ScheduleProblem } {
  if (times.length === 0) return { ok: false, problem: 'times_empty' };
  const minute = times[0]!.m;
  if (times.some((time) => time.m !== minute)) return { ok: false, problem: 'times_minutes' };
  const hours = [...new Set(times.map((time) => time.h))].sort((a, b) => a - b);
  return { ok: true, minute, hours: hours.join(',') };
}

function compactDays(days: readonly number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  if (same(sorted, [1, 2, 3, 4, 5])) return '1-5';
  return sorted.join(',');
}

export function cronFromDraft(draft: ScheduleDraft): { ok: true; cron: string } | { ok: false; problem: ScheduleProblem } {
  switch (draft.mode) {
    case 'minutes':
      if (!Number.isInteger(draft.every) || draft.every < 1 || draft.every > 59) return { ok: false, problem: 'every_range' };
      return { ok: true, cron: draft.every === 1 ? '* * * * *' : `*/${draft.every} * * * *` };
    case 'hours':
      if (!Number.isInteger(draft.every) || draft.every < 1 || draft.every > 23) return { ok: false, problem: 'every_range' };
      return { ok: true, cron: `${draft.minute} ${draft.every === 1 ? '*' : `*/${draft.every}`} * * *` };
    case 'daily': {
      const t = timeFields(draft.times);
      return t.ok ? { ok: true, cron: `${t.minute} ${t.hours} * * *` } : t;
    }
    case 'weekly': {
      if (draft.days.length === 0) return { ok: false, problem: 'days_empty' };
      const t = timeFields(draft.times);
      return t.ok ? { ok: true, cron: `${t.minute} ${t.hours} * * ${draft.days.length === 7 ? '*' : compactDays(draft.days)}` } : t;
    }
    case 'monthly': {
      if (!Number.isInteger(draft.day) || draft.day < 1 || draft.day > 31) return { ok: false, problem: 'every_range' };
      const t = timeFields(draft.times);
      return t.ok ? { ok: true, cron: `${t.minute} ${t.hours} ${draft.day} * *` } : t;
    }
    case 'cron':
      return parseCron(draft.expr) ? { ok: true, cron: draft.expr.trim().split(/\s+/).join(' ') } : { ok: false, problem: 'cron_invalid' };
  }
}

/** A new draft in another mode keeps what it can: the times, the days. */
export function switchMode(draft: ScheduleDraft, mode: ScheduleMode): ScheduleDraft {
  if (draft.mode === mode) return draft;
  const times = 'times' in draft && draft.times.length ? draft.times : [{ h: 9, m: 0 }];
  switch (mode) {
    case 'minutes': return { mode, every: 15 };
    case 'hours': return { mode, every: 1, minute: 0 };
    case 'daily': return { mode, times };
    case 'weekly': return { mode, days: draft.mode === 'weekly' ? draft.days : [1], times };
    case 'monthly': return { mode, day: 1, times };
    case 'cron': {
      const built = cronFromDraft(draft);
      return { mode, expr: built.ok ? built.cron : '0 9 * * *' };
    }
  }
}
