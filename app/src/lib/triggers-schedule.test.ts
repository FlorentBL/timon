/**
 * Schedules read by a person: a cron expression described, its next runs
 * walked in a time zone, and the picker's draft turned back into cron.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { cronFromDraft, describeCron, draftFromCron, nextRuns, parseCron, switchMode, type ScheduleDraft } from '../plugins-client/triggers/schedule';

test('the five fields are read as cron reads them, anything else is refused', () => {
  assert.deepEqual(parseCron('*/15 9-17 * * 1-5'), {
    minute: [0, 15, 30, 45], hour: [9, 10, 11, 12, 13, 14, 15, 16, 17], dom: null, month: null, dow: [1, 2, 3, 4, 5],
  });
  assert.deepEqual(parseCron('0 9 * jan,jul sun,7')?.dow, [0], 'Sunday is 0 or 7');
  assert.deepEqual(parseCron('0 9 * jan,jul *')?.month, [1, 7]);
  assert.deepEqual(parseCron('5/20 * * * *')?.minute, [5, 25, 45]);
  for (const bad of ['', '@daily', '0 9 * *', '0 9 * * * *', '60 9 * * *', '0 24 * * *', '0 9 0 * *', '0 9 * * 8', '*/0 * * * *', '5-1 * * * *', 'a b c d e']) {
    assert.equal(parseCron(bad), null, bad);
  }
});

test('a schedule is described in the simplest shape that says it all', () => {
  assert.deepEqual(describeCron('*/5 * * * *'), { kind: 'minutes', every: 5 });
  assert.deepEqual(describeCron('0 * * * *'), { kind: 'hourly', minute: 0 });
  assert.deepEqual(describeCron('0 */6 * * *'), { kind: 'hours', every: 6, minute: 0 });
  assert.deepEqual(describeCron('30 3 * * *'), { kind: 'daily', times: [{ h: 3, m: 30 }] });
  assert.deepEqual(describeCron('0 9,13,17,21 * * *'), { kind: 'daily', times: [9, 13, 17, 21].map((h) => ({ h, m: 0 })) });
  assert.deepEqual(describeCron('0 18 * * 1-5'), { kind: 'weekdays', times: [{ h: 18, m: 0 }] });
  assert.deepEqual(describeCron('0 10 * * 6,0'), { kind: 'weekends', times: [{ h: 10, m: 0 }] });
  assert.deepEqual(describeCron('0 8 * * 1'), { kind: 'weekly', days: [1], times: [{ h: 8, m: 0 }] });
  assert.deepEqual(describeCron('0 9 1,15 * *'), { kind: 'monthly', days: [1, 15], times: [{ h: 9, m: 0 }] });
  // What a sentence would get wrong stays the expression.
  for (const expr of ['0 9 * 1 *', '0 9 1 * 1', '0,30 9 * * *', '7 1,2,3,4,5,6,7 * * *', 'nonsense']) {
    assert.equal(describeCron(expr).kind, 'custom', expr);
  }
});

test('the next runs are walked on the wall clock of the zone', () => {
  const from = Date.UTC(2026, 11, 16, 12, 0); // Wednesday 16 December 2026, 12:00 UTC
  const week = { from, to: from + 7 * 24 * 3600_000 };
  const iso = (list: number[]) => list.map((ms) => new Date(ms).toISOString().slice(0, 16));
  assert.deepEqual(iso(nextRuns('0 8 * * 1', { ...week, tz: 'Europe/Paris' })), ['2026-12-21T07:00'], 'Monday 8:00 in Paris is 7:00 UTC in winter');
  assert.deepEqual(iso(nextRuns('30 3 * * *', { ...week, tz: 'UTC', max: 2 })), ['2026-12-17T03:30', '2026-12-18T03:30']);
  assert.deepEqual(iso(nextRuns('0 9 * * *', { ...week, tz: 'Asia/Kolkata', max: 1 })), ['2026-12-17T03:30'], 'a zone half an hour off UTC');
  assert.equal(nextRuns('*/5 * * * *', { from, to: from + 3600_000, tz: 'UTC' }).length, 12);
  assert.deepEqual(nextRuns('0 9 * * *', { ...week, tz: 'Not/AZone' }), [], 'an unknown zone answers nothing rather than a wrong hour');
  assert.deepEqual(nextRuns('bad', week), []);
  // Both a day of month and a weekday: either one is enough, as cron reads it.
  assert.deepEqual(iso(nextRuns('0 12 17 * 1', { ...week, tz: 'UTC' })), ['2026-12-17T12:00', '2026-12-21T12:00']);
});

test('the picker keeps the simple form when it reads the expression, and writes it back', () => {
  for (const expr of ['*/15 * * * *', '0 * * * *', '0 */6 * * *', '30 3 * * *', '0 9,13 * * *', '0 18 * * 1-5', '0 8 * * 1', '0 9 1 * *']) {
    const draft = draftFromCron(expr);
    assert.notEqual(draft.mode, 'cron', expr);
    assert.deepEqual(cronFromDraft(draft), { ok: true, cron: expr }, expr);
  }
  assert.deepEqual(draftFromCron('0 9 1,15 * *'), { mode: 'cron', expr: '0 9 1,15 * *' }, 'two days of the month: the field');
  assert.deepEqual(cronFromDraft({ mode: 'cron', expr: '  0  9 * * 1 ' }), { ok: true, cron: '0 9 * * 1' });
  assert.deepEqual(cronFromDraft({ mode: 'cron', expr: '0 9 * *' }), { ok: false, problem: 'cron_invalid' });
  assert.deepEqual(cronFromDraft({ mode: 'daily', times: [{ h: 9, m: 0 }, { h: 13, m: 30 }] }), { ok: false, problem: 'times_minutes' });
  assert.deepEqual(cronFromDraft({ mode: 'weekly', days: [], times: [{ h: 9, m: 0 }] }), { ok: false, problem: 'days_empty' });
  assert.deepEqual(cronFromDraft({ mode: 'daily', times: [] }), { ok: false, problem: 'times_empty' });
  assert.deepEqual(cronFromDraft({ mode: 'minutes', every: 0 }), { ok: false, problem: 'every_range' });
  assert.deepEqual(cronFromDraft({ mode: 'weekly', days: [0, 1, 2, 3, 4, 5, 6], times: [{ h: 7, m: 5 }] }), { ok: true, cron: '5 7 * * *' });
});

test('changing mode keeps the times and turns the draft into cron for the field', () => {
  const daily: ScheduleDraft = { mode: 'daily', times: [{ h: 8, m: 30 }] };
  assert.deepEqual(switchMode(daily, 'weekly'), { mode: 'weekly', days: [1], times: [{ h: 8, m: 30 }] });
  assert.deepEqual(switchMode(daily, 'cron'), { mode: 'cron', expr: '30 8 * * *' });
  assert.deepEqual(switchMode({ mode: 'minutes', every: 5 }, 'daily'), { mode: 'daily', times: [{ h: 9, m: 0 }] });
});
