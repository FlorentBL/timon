import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createPace, type Image, type Pace } from './voice-sphere-pace';
import { FULL_FRAME_MS, HALF_FRAME_MS } from './voice-sphere-quality';

/** Plays ticks of a display; `gap` gives the time to the next one. */
function play(pace: Pace, from: number, ms: number, gap: (i: number) => number) {
  const images: Image[] = [];
  let now = from;
  for (let i = 0; now < from + ms; i += 1) {
    now += gap(i);
    const image = pace.tick(now);
    if (image) images.push(image);
  }
  return { images, now };
}
const opened = (gap = 1000 / 60, rung = 0) => {
  const pace = createPace(rung);
  return { pace, now: play(pace, 0, 400, () => gap).now };
};

test('one rhythm for the whole call: nothing but the device can change it', () => {
  const { pace, now } = opened();
  const { images } = play(pace, now, 30_000, () => 1000 / 60);
  const gaps = new Set(images.map((image) => Math.round(image.elapsedMs)));
  assert.deepEqual([...gaps], [17]);
  assert.equal(pace.frameMs, FULL_FRAME_MS);
});

test('a page that comes back is not a slow device, however long and often it left', () => {
  const { pace, now } = opened();
  let at = now;
  for (const away of [300, 5_000, 600_000, 900, 900, 900]) {
    at = play(pace, at, 1_000, () => 1000 / 60).now;
    pace.rest();
    const back = play(pace, at + away, 200, () => 1000 / 60);
    assert.equal(back.images[0]?.elapsedMs, 0, 'the time away is no motion');
    assert.ok(back.images.slice(1).every((image) => image.elapsedMs < 20));
    at = back.now;
  }
  assert.deepEqual([pace.rung, pace.frameMs], [0, FULL_FRAME_MS]);
});

test('a phone at 2 images a second, page in sight, gives up pixels then half the rhythm', () => {
  const { pace, now } = opened();
  const { images } = play(pace, now, 8_000, () => 500);
  assert.deepEqual([pace.rung, pace.frameMs], [3, HALF_FRAME_MS]);
  assert.equal(images.filter((image) => image.lowered).length, 2);
});

test('half the rhythm is even on a 60 Hz and on a 120 Hz screen', () => {
  for (const hz of [60, 120]) {
    const { pace, now } = opened(1000 / hz);
    const slow = play(pace, now, 20_000, () => 40);
    assert.equal(pace.frameMs, HALF_FRAME_MS);
    const { images } = play(pace, slow.now, 2_000, () => 1000 / hz);
    const gaps = new Set(images.slice(10).map((image) => Math.round(image.elapsedMs)));
    assert.deepEqual([...gaps], [33], `${hz} Hz`);
  }
});

test('a page busy while the call opens is not taken for a 20 Hz screen', () => {
  const pace = createPace(0);
  const busy = play(pace, 0, 1_000, () => 90);
  const { images } = play(pace, busy.now, 500, () => 1000 / 60);
  assert.ok(Math.abs(images.at(-1)!.allowedMs - FULL_FRAME_MS) < 0.01, String(images.at(-1)!.allowedMs));
});

test('a screen capped at 30 keeps its quality', () => {
  const { pace, now } = opened(1000 / 30);
  play(pace, now, 30_000, () => 1000 / 30);
  assert.equal(pace.rung, 0);
});
