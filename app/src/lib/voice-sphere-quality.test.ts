import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CALM_FRAME_MS, frameBudget, FULL_FRAME_MS, governFrame, isFrameDue, PIXEL_RATIOS, startGovernor, trackTick, type Governor,
} from './voice-sphere-quality';

/** Runs `seconds` of images whose pace depends on the rung; returns every rung seen. */
function run(pace: (rung: number) => number, seconds: number, rungs = 4, governor: Governor = startGovernor(0), allowedMs = FULL_FRAME_MS) {
  const seen = [governor.rung];
  let next = governor;
  for (let ms = 0; ms < seconds * 1000;) {
    const elapsedMs = pace(next.rung);
    next = governFrame(next, { elapsedMs, allowedMs }, rungs);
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

test('a slowness no rung can cure costs two rungs, not the whole look', () => {
  assert.deepEqual(run(() => 33.3, 120).seen, [0, 1, 2]);
});

test('a screen known to be capped at 30 costs nothing', () => {
  assert.deepEqual(run(() => 33.3, 60, 4, startGovernor(0), 33.3).seen, [0]);
});

test('a pause of the page is not slowness', () => {
  let governor = startGovernor(0);
  for (let i = 0; i < 40; i += 1) governor = governFrame(governor, { elapsedMs: 5000, allowedMs: FULL_FRAME_MS }, 4);
  assert.equal(governor.rung, 0);
});

test('half the images when little moves, all of them for a voice or a change', () => {
  const budget = (state: 'listening' | 'speaking' | 'thinking', level: number, sinceChangeMs = 5000) => frameBudget({ state, level, sinceChangeMs });
  assert.equal(budget('listening', 0), CALM_FRAME_MS);
  assert.equal(budget('listening', 0.3), FULL_FRAME_MS);
  assert.equal(budget('speaking', 0), FULL_FRAME_MS);
  assert.equal(budget('thinking', 0.3), CALM_FRAME_MS);
  assert.equal(budget('thinking', 0.3, 100), FULL_FRAME_MS);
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
  assert.deepEqual([30, 60, 90, 120].map((hz) => drawn(hz, CALM_FRAME_MS)), [[1], [2], [3], [4]]);
});

test('a screen that slows down from 120 to 60 Hz keeps every image', () => {
  let tick = 8.3;
  for (let i = 0; i < 12; i += 1) tick = trackTick(tick, 16.7);
  assert.ok(isFrameDue(16.7, FULL_FRAME_MS, tick));
});
