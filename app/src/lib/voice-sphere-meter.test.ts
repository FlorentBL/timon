import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createSphereMeter } from './voice-sphere-meter';

const FULL = { allowedMs: 1000 / 60, rung: 0, frameMs: 1000 / 60 };

test('a call without a sphere has nothing to tell', () => {
  assert.equal(createSphereMeter().read(), null);
});

test('rhythm, worst gap and late images are those of the images in sight', () => {
  const meter = createSphereMeter();
  meter.image({ ...FULL, elapsedMs: 0 });
  // The first drawing sets the GPU up: neither it nor the gap behind it counts.
  meter.drawn(200);
  meter.image({ ...FULL, elapsedMs: 266 });
  for (let i = 0; i < 97; i += 1) meter.image({ ...FULL, elapsedMs: 17 });
  // Back from the background: no gap is known, none is counted.
  meter.image({ ...FULL, elapsedMs: 0 });
  meter.image({ ...FULL, elapsedMs: 250.4, rung: 1 });
  meter.image({ allowedMs: 1000 / 30, frameMs: 1000 / 30, rung: 3, elapsedMs: 33.3 });
  meter.drawn(1);
  meter.drawn(2);
  const report = meter.read();
  assert.deepEqual(report, {
    images: 102, fps: round(99_000 / (97 * 17 + 250.4 + 33.3)), worstMs: 250, slowShare: 0.01, rung: 3, targetFps: 30, drawMs: 1.5,
    longTasks: null, longTaskMs: null,
  });
});

test('no long task is told apart from a browser that does not say', () => {
  const meter = createSphereMeter();
  meter.image({ ...FULL, elapsedMs: 0 });
  assert.equal(meter.read()?.longTasks, null);
  meter.watching();
  assert.equal(meter.read()?.longTasks, 0);
  meter.longTask(80.6);
  meter.longTask(60);
  assert.deepEqual([meter.read()?.longTasks, meter.read()?.longTaskMs], [2, 141]);
  meter.begin();
  assert.equal(meter.read(), null);
  // The sphere was on the page before this call: it is still watching.
  meter.image({ ...FULL, elapsedMs: 0 });
  assert.equal(meter.read()?.longTasks, 0);
});

function round(value: number): number {
  return Math.round(value * 10) / 10;
}
