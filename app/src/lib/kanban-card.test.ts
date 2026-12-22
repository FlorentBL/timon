import assert from 'node:assert/strict';
import test from 'node:test';
import type { BackendCatalog } from './backends';
import {
  blockedForLine,
  formatRunningFor,
  formatSpan,
  formatWait,
  statusSince,
  pendingPermissionLine,
  parseDeps,
  priorityTone,
  taskModelMark,
  unblocksCount,
  waitingOnCount,
} from './kanban-card';

const board = new Map([
  ['pending', { status: 'PENDING' }],
  ['running', { status: 'IN_PROGRESS' }],
  ['blocked', { status: 'BLOCKED' }],
  ['done', { status: 'DONE' }],
]);

test('"waits on" counts only the dependencies still to finish', () => {
  assert.equal(waitingOnCount(['pending', 'running', 'blocked'], board), 3);
  assert.equal(waitingOnCount(['done'], board), 0, 'a finished dependency holds nothing back');
  // Only DONE tasks are windowed out of the board: a missing one is finished.
  assert.equal(waitingOnCount(['done', 'off-the-board'], board), 0);
  assert.equal(waitingOnCount([], board), 0);
});

test('"unblocks" counts the unfinished tasks waiting on this one, chain included', () => {
  assert.equal(unblocksCount([{ id: 'pending' }, { id: 'done' }, { id: 'blocked' }], board), 2);
  assert.equal(unblocksCount([{ id: 'off-the-board' }], board), 0);
  assert.equal(unblocksCount(undefined, board), 0);
});

test('a malformed deps column reads as no dependency', () => {
  assert.deepEqual(parseDeps('["a","b"]'), ['a', 'b']);
  assert.deepEqual(parseDeps('[1,"b",null]'), ['b']);
  assert.deepEqual(parseDeps('{oops'), []);
  assert.deepEqual(parseDeps('"a"'), []);
  assert.deepEqual(parseDeps(null), []);
});

test('the running time reads in minutes, then hours', () => {
  const start = 1_000_000;
  assert.equal(formatRunningFor(start, start + 20_000), 'just started');
  assert.equal(formatRunningFor(start, start + 26 * 60_000), '26m');
  assert.equal(formatRunningFor(start, start + 65 * 60_000), '1h 5m');
  assert.equal(formatRunningFor(start, start - 5_000), 'just started', 'a clock skew never shows a negative time');
});

const MIN = 60_000;

test('a span keeps its two largest units and no space between a number and its unit', () => {
  assert.equal(formatSpan(20_000), '<1m');
  assert.equal(formatSpan(-5_000), '<1m', 'a clock skew never shows a negative time');
  assert.equal(formatSpan(MIN), '1m');
  assert.equal(formatSpan(59 * MIN), '59m');
  assert.equal(formatSpan(60 * MIN), '1h');
  assert.equal(formatSpan(65 * MIN), '1h 5m');
  assert.equal(formatSpan((23 * 60 + 59) * MIN), '23h 59m');
  assert.equal(formatSpan(24 * 60 * MIN), '1d');
  assert.equal(formatSpan((28 * 60 + 40) * MIN), '1d 4h', 'minutes are dropped once there are days');
  assert.equal(formatSpan((7 * 24 * 60 + 61) * MIN), '7d 1h');
});

test('only a BLOCKED card says how long it has been blocked', () => {
  const now = 10_000_000_000;
  const since = now - (28 * 60 + 40) * MIN;
  assert.equal(blockedForLine({ status: 'BLOCKED', status_changed_at: since, updated_at: now }, now), 'Blocked for 1d 4h');
  for (const status of ['PENDING', 'IN_PROGRESS', 'DONE']) {
    assert.equal(blockedForLine({ status, status_changed_at: since, updated_at: now }, now), null, status);
  }
});

test('a blocked task with no recorded status time falls back to its last edit, then to nothing', () => {
  const now = 10_000_000_000;
  assert.equal(blockedForLine({ status: 'BLOCKED', status_changed_at: null, updated_at: now - 3 * 60 * MIN }, now), 'Blocked for 3h');
  assert.equal(blockedForLine({ status: 'BLOCKED' }, now), null);
  assert.equal(statusSince({ status_changed_at: 5, updated_at: 9 }), 5);
});

test('a waiting card reads as a line with its deadline, and the other cards in the tooltip', () => {
  assert.equal(formatWait(20_000), '< 1 min');
  assert.equal(formatWait(-5_000), '< 1 min', 'a clock skew never shows a negative time');
  assert.equal(formatWait(65 * 60_000), '1 h 05');
  const now = 1_000_000_000;
  assert.deepEqual(pendingPermissionLine({
    kind: 'permission', tool_name: 'Bash', since: now - 4 * 60_000, expires_at: now + 60_000, remaining_ms: 60_000, count: 3,
  }, now), {
    label: 'Waiting for a permission (Bash) for 4\u00a0min',
    deadline: 'auto-deny in 1\u00a0min',
    title: 'Waiting for a permission (Bash) for 4\u00a0min · auto-deny in 1\u00a0min · 2 more cards waiting',
  }, 'a duration never breaks across lines');
  const question = pendingPermissionLine({
    kind: 'question', tool_name: 'ask_user', since: now, expires_at: null, remaining_ms: null, count: 1,
  }, now);
  assert.equal(question.label, 'Waiting for an answer for <\u00a01\u00a0min');
  assert.equal(question.deadline, null);
  assert.equal(question.title, question.label);
});

test('P4 stands out, P5 alarms, below P3 fades', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map(priorityTone), ['low', 'low', 'normal', 'high', 'urgent']);
});

const CATALOG: BackendCatalog = {
  defaultBackend: 'claude',
  backends: [
    {
      id: 'claude', label: 'Claude', vendor: 'Anthropic', brand: 'anthropic', defaultModel: 'opus',
      models: [{ slug: 'opus', label: 'Opus', brand: 'claude' }, { slug: 'haiku', label: 'Haiku' }],
    },
    {
      id: 'claude@perso', label: 'Claude · Perso', instanceOf: 'claude', models: [],
      account: { id: 'perso', name: 'Perso', state: 'active' },
    },
    { id: 'custom', label: 'Custom', icon: '🦊', models: [{ slug: 'fox-1', label: 'Fox', icon: '/api/uploads/fox.png' }] },
  ],
} as BackendCatalog;

test('the model mark: the model\'s own brand, its backend\'s as the fallback', () => {
  const opus = taskModelMark(CATALOG, { effective_backend: 'claude', effective_model: 'opus' });
  assert.equal(opus.empty, false);
  assert.equal(opus.brand, 'claude');
  assert.equal(opus.fallbackBrand, 'anthropic');
  assert.equal(opus.inherited, true, 'no override: the role or the agent decides');

  const haiku = taskModelMark(CATALOG, { backend_override: 'claude', model_override: 'haiku', effective_backend: 'claude', effective_model: 'haiku' });
  assert.equal(haiku.brand, undefined, 'no brand of its own: BrandMark falls back on the backend');
  assert.equal(haiku.fallbackBrand, 'anthropic');
  assert.equal(haiku.inherited, false);

  const fox = taskModelMark(CATALOG, { effective_backend: 'custom', effective_model: 'fox-1' });
  assert.equal(fox.icon, '/api/uploads/fox.png', 'a picture a human chose wins');
  assert.equal(fox.fallbackIcon, '🦊');
});

test('an account instance carries its provider\'s logo; nothing known draws nothing', () => {
  const onAccount = taskModelMark(CATALOG, { effective_backend: 'claude@perso', effective_model: 'opus' });
  assert.equal(onAccount.fallbackBrand, 'anthropic');
  assert.equal(onAccount.brand, 'claude');
  const unlisted = taskModelMark(CATALOG, { effective_backend: 'claude@gone', effective_model: null });
  assert.equal(unlisted.fallbackBrand, 'anthropic', 'an account the catalogue no longer lists keeps its provider');
  assert.equal(taskModelMark(CATALOG, {}).empty, true);
});
