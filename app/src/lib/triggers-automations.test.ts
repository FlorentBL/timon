/**
 * The Triggers page's model: routines and triggers merged into one list, what
 * "needs a look", the filters in the address, the groups and the agenda.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  agendaRuns, countBy, filterFromSearch, filterToSearch, groupAutomations, matchesFilter, matchesQuery, mergeAutomations,
  type LastDelivery, type RoutineRow, type ViewFilter,
} from '../plugins-client/triggers/automations';
import type { TriggerPublic } from '../plugins-client/triggers/model';

const routine = (fields: Partial<RoutineRow>): RoutineRow => ({
  id: 'rt', name: 'Routine', agent_name: 'ops', prompt: 'Check the disk', task_type: 'other', cron_expr: '0 9 * * *',
  enabled: 1, project: null, last_run_at: null, next_run_at: null, created_at: 1, updated_at: 1, ...fields,
});
const trigger = (fields: Partial<TriggerPublic>): TriggerPublic => ({
  id: 'tr', name: 'Trigger', slug: null, source: 'webhook', enabled: true, config: null, filter: null,
  actions: [{ type: 'notify', title: 'x' }], created_by: 'user', creator_agent: null, has_secret: false, url: null,
  last_run_at: null, next_run_at: null, created_at: 1, updated_at: 1, ...fields,
} as TriggerPublic);

test('a routine is listed once, as a routine, with its trigger row behind it', () => {
  const items = mergeAutomations(
    [routine({ id: 'rt-1', name: 'Backup' })],
    [
      trigger({ id: 'rt-1', name: 'Backup', source: 'schedule', created_by: 'routine', config: { cron: '0 9 * * *', tz: 'Europe/Paris' } }),
      // A routine's row whose routine the list does not hold: still not a trigger of its own.
      trigger({ id: 'rt-orphan', source: 'schedule', created_by: 'routine' }),
      trigger({ id: 'tr-1', name: 'Hook' }),
    ],
  );
  assert.deepEqual(items.map((item) => [item.id, item.routine ? 'routine' : 'trigger']), [['rt-1', 'routine'], ['tr-1', 'trigger']]);
  const [backup] = items;
  assert.equal(backup?.tz, 'Europe/Paris');
  assert.deepEqual(backup?.actions, [{ type: 'task', agent: 'ops', prompt: 'Check the disk', task_type: 'other', project: null }]);
  // Without the routines module, their rows are not hidden: nothing else would show them.
  assert.equal(mergeAutomations(null, [trigger({ id: 'rt-1', source: 'schedule', created_by: 'routine' })]).length, 1);
  assert.deepEqual(mergeAutomations([routine({})], null).map((item) => item.id), ['rt']);
});

test('what needs a look, in the order a person should act', () => {
  const failed: LastDelivery = { at: 5, status: 'error', reason: '1 action(s) failed' };
  const attention = (fields: Partial<TriggerPublic>, last?: LastDelivery) =>
    mergeAutomations(null, [trigger({ id: 'x', ...fields })], new Map(last ? [['x', last]] : []))[0]!.attention;

  assert.deepEqual(attention({ script_approval: 'changed' }, failed), { kind: 'script', state: 'changed' });
  assert.deepEqual(attention({ unavailable: 'event_not_registered' }), { kind: 'unavailable', code: 'event_not_registered' });
  assert.equal(attention({ enabled: false, unavailable: 'event_not_registered' }), null, 'switched off, it is not expected to fire');
  assert.deepEqual(attention({ enabled: false, creator_agent: 'coder' }), { kind: 'waiting', agent: 'coder' });
  assert.equal(attention({ enabled: false, creator_agent: 'coder', updated_at: 9 }), null, 'its owner already touched it');
  assert.deepEqual(attention({}, failed), { kind: 'failed', ...failed });
  assert.deepEqual(attention({}, { at: 5, status: 'rejected', reason: null }), { kind: 'failed', at: 5, status: 'rejected', reason: null });
  for (const status of ['received', 'ignored', 'duplicate', 'coalesced', 'test'] as const) {
    assert.equal(attention({}, { at: 5, status, reason: null }), null, status);
  }
});

test('filters: in the address, the former tabs, and what each keeps', () => {
  const cases: [string, ViewFilter][] = [
    ['', { kind: 'all' }],
    ['?filter=attention', { kind: 'attention' }],
    ['?filter=webhook', { kind: 'source', source: 'webhook' }],
    ['?tab=routines', { kind: 'source', source: 'schedule' }],
    ['?tab=events', { kind: 'source', source: 'event' }],
    ['?filter=action:todo', { kind: 'action', action: 'todo' }],
    ['?filter=action:nope', { kind: 'all' }],
    ['?filter=nope', { kind: 'all' }],
  ];
  for (const [search, filter] of cases) assert.deepEqual(filterFromSearch(search), filter, search);
  for (const filter of [{ kind: 'attention' }, { kind: 'source', source: 'event' }, { kind: 'action', action: 'script' }] as ViewFilter[]) {
    assert.deepEqual(filterFromSearch(`?filter=${filterToSearch(filter)}`), filter);
  }
  assert.equal(filterToSearch({ kind: 'all' }), null);

  const [todo] = mergeAutomations(null, [trigger({ actions: [{ type: 'todo', text: 'a' }, { type: 'todo', text: 'b' }], slug: 'contact' })]);
  assert.ok(todo);
  assert.equal(matchesFilter(todo, { kind: 'action', action: 'todo' }), true);
  assert.equal(matchesFilter(todo, { kind: 'action', action: 'task' }), false);
  assert.equal(matchesFilter(todo, { kind: 'source', source: 'webhook' }), true);
  assert.equal(matchesFilter(todo, { kind: 'attention' }), false);
  assert.equal(countBy([todo]).action.todo, 1, 'two actions of a kind count the trigger once');
  assert.equal(matchesQuery(todo, '  CONTACT '), true, 'the route');
  assert.equal(matchesQuery(todo, 'b'), true, 'an action text');
  assert.equal(matchesQuery(todo, 'zzz'), false);
});

test('groups: what needs a look first, then by source, active first then by name', () => {
  const items = mergeAutomations(
    [routine({ id: 'r-b', name: 'b' }), routine({ id: 'r-a', name: 'a', enabled: 0 }), routine({ id: 'r-c', name: 'c' })],
    [trigger({ id: 'w', name: 'w' }), trigger({ id: 's', name: 's', script_approval: 'unapproved' })],
  );
  const groups = groupAutomations(items, (a, b) => a.localeCompare(b));
  assert.deepEqual(groups.map((g) => [g.key, g.items.map((item) => item.id)]), [
    ['attention', ['s']], ['schedule', ['r-b', 'r-c', 'r-a']], ['webhook', ['w']],
  ]);
});

test('agenda: the runs of the coming days in time order, schedules only', () => {
  const from = Date.UTC(2026, 11, 14, 0, 0); // a Monday
  const items = mergeAutomations(
    [routine({ id: 'daily', name: 'Daily', cron_expr: '0 9 * * *' })],
    [
      trigger({ id: 'monday', name: 'Monday', source: 'schedule', config: { cron: '30 8 * * 1', tz: 'UTC' } }),
      trigger({ id: 'hook', name: 'Hook' }),
      trigger({ id: 'broken', name: 'Broken', source: 'schedule', config: { cron: 'not a cron' } }),
    ],
  );
  // The routine has no trigger row here: it runs on the machine's zone; pin it to compare.
  const runs = agendaRuns(items.map((item) => ({ ...item, tz: 'UTC' })), { from, days: 2 });
  assert.deepEqual(runs.map((run) => [run.item.id, new Date(run.at).toISOString()]), [
    ['monday', '2026-12-14T08:30:00.000Z'],
    ['daily', '2026-12-14T09:00:00.000Z'],
    ['daily', '2026-12-15T09:00:00.000Z'],
  ]);
  assert.equal(agendaRuns(items.map((item) => ({ ...item, tz: 'UTC' })), { from, days: 2, max: 1 }).length, 1);
});
