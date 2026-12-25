import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isThreadEnd, nextHeaderScrollState, threadUpTravel, topbarSlideFrames, TOPBAR_SLIDE, LOCK_MS, REVEAL_TRAVEL, type HeaderScrollState } from './header-scroll';

const start: HeaderScrollState = { hidden: false, lockUntil: 0, lastY: 0, upTravel: 0 };

test('hides when scrolling down past the threshold on a long page', () => {
  const s = nextHeaderScrollState(start, { y: 100, range: 2000, now: 1000 });
  assert.equal(s.hidden, true);
});

test('does not hide on a page that would barely scroll without the bar', () => {
  const s = nextHeaderScrollState(start, { y: 100, range: 120, now: 1000 });
  assert.equal(s.hidden, false);
});

test('layout shift right after hiding does not bring the bar back (TIM-0060)', () => {
  const hidden = nextHeaderScrollState(start, { y: 100, range: 2000, now: 1000 });
  // The browser clamps scrollTop up as the range shrinks: a big negative delta.
  const clamped = nextHeaderScrollState(hidden, { y: 60, range: 1900, now: 1000 + LOCK_MS - 10 });
  assert.equal(clamped.hidden, true);
});

test('small scroll-up jitter keeps the bar hidden, a real scroll-up reveals it', () => {
  let s = nextHeaderScrollState(start, { y: 300, range: 2000, now: 1000 });
  s = nextHeaderScrollState(s, { y: 290, range: 2000, now: 2000 });
  assert.equal(s.hidden, true);
  s = nextHeaderScrollState(s, { y: 300, range: 2000, now: 2100 });
  s = nextHeaderScrollState(s, { y: 285, range: 2000, now: 2200 });
  s = nextHeaderScrollState(s, { y: 265, range: 2000, now: 2300 });
  assert.equal(s.hidden, false);
});

test('back near the top always reveals', () => {
  const hidden = nextHeaderScrollState(start, { y: 300, range: 2000, now: 1000 });
  const s = nextHeaderScrollState(hidden, { y: 10, range: 2000, now: 2000 });
  assert.equal(s.hidden, false);
});

test('the phone header slides the bar and what follows it by the same distance, from where they were painted', () => {
  const fold = topbarSlideFrames(true, 44);
  assert.deepEqual(fold.bar.map((k) => k.transform), ['translateY(0)', 'translateY(-100%)']);
  assert.deepEqual(fold.follower.map((k) => k.transform), ['translateY(44px)', 'translateY(0)']);
  const open = topbarSlideFrames(false, 44);
  assert.deepEqual(open.bar.map((k) => k.transform), ['translateY(-100%)', 'translateY(0)']);
  assert.deepEqual(open.follower.map((k) => k.transform), ['translateY(-44px)', 'translateY(0)']);
  assert.ok(Number(TOPBAR_SLIDE.duration) < LOCK_MS, 'the slide ends inside the scroll lock');
});

test('a thread that gets shorter under a reader at its end does not count as a scroll-up', () => {
  // 3000 px of thread, read at the end: the answer replaces its streamed text, 200 px shorter.
  assert.equal(threadUpTravel(0, -200, 0), 0);
  assert.equal(threadUpTravel(20, -200, 0.6), 0, 'a fraction of a pixel is still the end');
  assert.equal(isThreadEnd(0.6), true);
  assert.equal(isThreadEnd(12), false);
});

test('pulling a thread up from its end still adds up to the distance that brings the bar back', () => {
  let travel = 0;
  let fromEnd = 0;
  for (let i = 0; i < 4; i += 1) { fromEnd += 10; travel = threadUpTravel(travel, -10, fromEnd); }
  assert.ok(travel >= REVEAL_TRAVEL);
  assert.equal(threadUpTravel(travel, 5, fromEnd), 0, 'and any move down starts it over');
});
