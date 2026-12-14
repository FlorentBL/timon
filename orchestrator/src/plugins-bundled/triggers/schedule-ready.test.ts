/** #290: the schedule source fires nothing until the HTTP API listens. */
import '../../test-home.js';
import '../../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { startScheduleSource } = await import('./index.js');
const ready = await import('../../http-ready.js');

test('no tick before the API listens, first tick right after, then the interval', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  ready.resetHttpListeningForTests();
  let ticks = 0;
  const stop = startScheduleSource(ready.whenHttpListening, () => { ticks++; });
  t.mock.timers.tick(120_000);
  assert.equal(ticks, 0, 'a missed occurrence must not fire before the server listens');
  ready.markHttpListening();
  assert.equal(ticks, 1, 'the catch-up tick runs as soon as the server listens');
  t.mock.timers.tick(30_000);
  assert.equal(ticks, 2, 'normal cadence resumes');
  stop();
  t.mock.timers.tick(60_000);
  assert.equal(ticks, 2, 'stopped');
  ready.resetHttpListeningForTests();
});

test('stopping before the API listens never fires a tick', () => {
  ready.resetHttpListeningForTests();
  let ticks = 0;
  const stop = startScheduleSource(ready.whenHttpListening, () => { ticks++; });
  stop();
  ready.markHttpListening();
  assert.equal(ticks, 0);
  ready.resetHttpListeningForTests();
});

test('an API already listening ticks at once', () => {
  ready.resetHttpListeningForTests();
  ready.markHttpListening();
  let ticks = 0;
  const stop = startScheduleSource(ready.whenHttpListening, () => { ticks++; });
  assert.equal(ticks, 1);
  stop();
  ready.resetHttpListeningForTests();
});
