import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  FULL_FRAME_MS, governFrame, HALF_FRAME_MS, isFrameDue, PIXEL_RATIOS, startGovernor, trackTick, type Governor,
} from './voice-sphere-quality';

/** Runs `seconds` of images whose pace depends on the rung; returns every rung seen. */
function run(pace: (rung: number) => number, seconds: number, rungs = 4, governor: Governor = startGovernor(0), screenMs = FULL_FRAME_MS) {
  const seen = [governor.rung];
  let next = governor;
  for (let ms = 0; ms < seconds * 1000;) {
    const elapsedMs = pace(next.rung);
    next = governFrame(next, { elapsedMs, screenMs }, rungs);
    if (next.rung !== seen.at(-1)) seen.push(next.rung);
    ms += elapsedMs;
  }
  return { governor: next, seen };
}

test('every screen starts at the finest rendering, each rung below is cheaper', () => {
  assert.equal(PIXEL_RATIOS[0], 2);
  PIXEL_RATIOS.slice(1).forEach((ratio, i) => assert.ok(ratio < PIXEL_RATIOS[i]! && ratio >= 1));
});

test('a fast enough device never loses anything, a stutter included', () => {
  assert.deepEqual(run(() => 17, 60).seen, [0]);
  let i = 0;
  assert.deepEqual(run(() => ((i += 1) % 200 === 0 ? 180 : 17), 60).seen, [0]);
});

test('one slow moment is not enough, a lasting one steps down', () => {
  assert.deepEqual(run(() => 30, 2.9).seen, [0]);
  assert.deepEqual(run(() => 30, 3.5).seen, [0, 1]);
});

test('it stops at the first rung that holds, and never climbs back', () => {
  const { governor, seen } = run((rung) => [40, 30, 17, 10][rung]!, 60);
  assert.deepEqual(seen, [0, 1, 2]);
  assert.deepEqual(run(() => 8, 60, 4, governor).seen, [2]);
});

test('a slowness no rung can cure costs two rungs, then half the rhythm', () => {
  const { governor, seen } = run(() => 33.3, 120);
  assert.deepEqual(seen, [0, 1, 2]);
  assert.equal(governor.frameMs, HALF_FRAME_MS);
});

test('a device short of the full rhythm at the coarsest rung draws half as often, for good', () => {
  const { governor, seen } = run((rung) => [48, 40, 32, 24][rung]!, 60);
  assert.deepEqual(seen, [0, 1, 2, 3]);
  assert.equal(governor.frameMs, HALF_FRAME_MS);
  const later = run(() => 33.3, 60, 4, governor).governor;
  assert.deepEqual([later.rung, later.frameMs], [3, HALF_FRAME_MS]);
});

test('a screen known to be capped at 30 costs nothing', () => {
  const { governor, seen } = run(() => 33.3, 60, 4, startGovernor(0), 33.3);
  assert.deepEqual([seen, governor.frameMs], [[0], FULL_FRAME_MS]);
});

test('very slow images are the reason to act, not a reason to look away', () => {
  /** Time until a rung is reached, at a steady pace. */
  const until = (rung: number, fps: number) => {
    let governor = startGovernor(0);
    for (let ms = 0; ms < 60_000; ms += 1000 / fps) {
      governor = governFrame(governor, { elapsedMs: 1000 / fps, screenMs: FULL_FRAME_MS }, 4);
      if (governor.rung >= rung) return ms + 1000 / fps;
    }
    return Infinity;
  };
  for (const [fps, first, bottom] of [[2, 2_000, 3_600], [4, 1_300, 2_600], [10, 1_100, 2_200], [30, 3_100, 60_000]] as const) {
    assert.ok(until(1, fps) <= first, `${fps} images a second: first step after ${until(1, fps)} ms`);
    if (fps < 30) assert.ok(until(3, fps) <= bottom, `${fps} images a second: coarsest after ${until(3, fps)} ms`);
  }
});

test('one hitch, however long, changes nothing; the same every second does', () => {
  for (const hitch of [210, 700, 3_000]) {
    let since = 0;
    const once = run(() => (since++ === 100 ? hitch : 17), 30);
    assert.deepEqual([once.seen, once.governor.frameMs], [[0], FULL_FRAME_MS], `${hitch} ms`);
    let i = 0;
    assert.deepEqual(run(() => ((i += 1) % 600 === 0 ? hitch : 17), 60).seen, [0], `${hitch} ms every ten seconds`);
  }
  let i = 0;
  assert.ok(run(() => ((i += 1) % 30 === 0 ? 700 : 17), 30).seen.length > 1);
});

test('images are evenly spaced on every kind of screen', () => {
  const drawn = (hz: number, budgetMs: number) => {
    let last = 0;
    let tick = 1000;
    const gaps = new Set<number>();
    for (let i = 1; i <= hz * 2; i += 1) {
      tick = trackTick(tick, 1000 / hz);
      const now = (i * 1000) / hz;
      if (!isFrameDue(now - last, budgetMs, tick)) continue;
      if (last > 0) gaps.add(Math.round(((now - last) * hz) / 1000));
      last = now;
    }
    return [...gaps];
  };
  assert.deepEqual([30, 60, 90, 120, 144, 240].map((hz) => drawn(hz, FULL_FRAME_MS)), [[1], [1], [1], [2], [2], [4]]);
  assert.deepEqual([30, 60, 90, 120].map((hz) => drawn(hz, HALF_FRAME_MS)), [[1], [2], [3], [4]]);
});

test('a screen that slows down from 120 to 60 Hz keeps every image', () => {
  let tick = 8.3;
  for (let i = 0; i < 12; i += 1) tick = trackTick(tick, 16.7);
  assert.ok(isFrameDue(16.7, FULL_FRAME_MS, tick));
});
