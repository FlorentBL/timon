/** The default series plan graft (issue #203): the daemon's answer is read defensively. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readSeriesPlanDefault } from './series-plan-default-settings';

test('a stored default is read as it is, a missing preset as null', () => {
  assert.deepEqual(
    readSeriesPlanDefault({ value: { mode: 'kanban-full', primaryPresetId: 'p1', skipDialog: true } }),
    { mode: 'kanban-full', primaryPresetId: 'p1', fallbackPresetId: null, skipDialog: true },
  );
});

test('no default, an unknown mode or a malformed answer is "no default", skip off', () => {
  assert.equal(readSeriesPlanDefault({ value: null }), null);
  assert.equal(readSeriesPlanDefault({ value: { mode: 'nope', skipDialog: true } }), null);
  assert.equal(readSeriesPlanDefault(null), null);
  assert.equal(readSeriesPlanDefault({ value: { mode: 'sequential-here', skipDialog: 'yes' } })?.skipDialog, false);
});
