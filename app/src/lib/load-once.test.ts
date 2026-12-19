/**
 * A code split started at a gesture and awaited later is downloaded once,
 * and a failed download is tried again by the next caller.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadOnce } from './load-once';

test('every caller shares one load, started by the first', async () => {
  let started = 0;
  const load = loadOnce(async () => { started += 1; return 'module'; });
  assert.equal(load.requested, false, 'nothing loads before a call');
  const first = load();
  assert.equal(load.requested, true);
  assert.equal(load(), first, 'a second caller gets the same promise');
  assert.equal(await first, 'module');
  assert.equal(await load(), 'module');
  assert.equal(started, 1, 'downloaded once');
});

test('a failed load is forgotten: the next call tries again', async () => {
  let started = 0;
  const load = loadOnce(async () => {
    started += 1;
    if (started === 1) throw new Error('offline');
    return 'module';
  });
  await assert.rejects(load(), /offline/);
  assert.equal(load.requested, false, 'the failure is not kept');
  assert.equal(await load(), 'module', 'the network came back');
  assert.equal(started, 2);
});
