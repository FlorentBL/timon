/**
 * "Opened after the launch" on the mission's Secrets card: which secrets are
 * listed, when a `secret exec` is said to have followed, and the strings in
 * every language.
 */
import { strict as assert } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { openedAfterLaunch, openedPhrase, type JournalLine } from './secrets-effective';

const line = (over: Partial<JournalLine>): JournalLine => ({
  id: 1, secret_id: 's1', name: 'API_KEY', mission_id: 'm', agent: 'a', at: 0, kind: 'exec', outcome: 'ok', detail: null, ...over,
});

const START = 1_000;

test('only a secret opened after the mission began is listed; undated, earlier and equal ones are not', () => {
  const granted = [
    { secret_id: 'late', name: 'LATE', granted_at: 2_000 },
    { secret_id: 'early', name: 'EARLY', granted_at: 500 },
    { secret_id: 'same', name: 'SAME', granted_at: START },
    { secret_id: 'none', name: 'NONE', granted_at: null },
  ];
  assert.deepEqual(openedAfterLaunch(START, granted, []).map((o) => o.name), ['LATE']);
});

test('no launch time, no list: nothing is guessed', () => {
  assert.deepEqual(openedAfterLaunch(null, [{ secret_id: 's', name: 'S', granted_at: 9 }], []), []);
  assert.deepEqual(openedAfterLaunch(undefined, undefined, []), []);
});

test('exec: a successful secret exec of that secret after the opening is flagged, nothing else is', () => {
  const granted = [{ secret_id: 's1', name: 'API_KEY', granted_at: 2_000 }];
  const flag = (access: JournalLine[]) => openedAfterLaunch(START, granted, access)[0]!.exec;
  assert.equal(flag([line({ at: 3_000 })]), true);
  assert.equal(flag([line({ at: 1_500 })]), false, 'an exec before the opening is not "followed"');
  assert.equal(flag([line({ at: 3_000, outcome: 'denied' })]), false, 'a refused exec ran nothing');
  assert.equal(flag([line({ at: 3_000, secret_id: 's2' })]), false, 'another secret');
  assert.equal(flag([line({ at: 3_000, kind: 'broker' })]), false, 'another kind of use');
});

test('openings come oldest first', () => {
  const out = openedAfterLaunch(START, [
    { secret_id: 'b', name: 'B', granted_at: 3_000 },
    { secret_id: 'a', name: 'A', granted_at: 2_000 },
  ], []);
  assert.deepEqual(out.map((o) => o.name), ['A', 'B']);
});

test('the phrase is the exec one only after an exec, and carries the time (the name is the row title)', () => {
  const base = { secret_id: 's', name: 'API_KEY', at: 2_000 };
  assert.deepEqual(openedPhrase({ ...base, exec: false }, '14:02'), { key: 'secretsViews.opened.line', vars: { name: 'API_KEY', time: '14:02' } });
  assert.equal(openedPhrase({ ...base, exec: true }, '14:02').key, 'secretsViews.opened.lineExec');
});

test('every language has the opened-after-launch strings, with their variables', () => {
  const localesDir = new URL('../locales/', import.meta.url);
  for (const tag of readdirSync(localesDir).filter((n) => !n.includes('.'))) {
    const opened = JSON.parse(readFileSync(new URL(`${tag}/secretsViewsOpened.json`, localesDir), 'utf8')).secretsViews.opened as Record<string, string>;
    assert.deepEqual(Object.keys(opened).sort(), ['line', 'lineExec', 'title'], tag);
    for (const key of ['line', 'lineExec']) assert.ok(opened[key]!.includes('{time}') && !opened[key]!.includes('{name}'), `${tag}.${key}`);
  }
});
