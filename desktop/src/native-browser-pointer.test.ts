import assert from 'node:assert/strict';
import test from 'node:test';
import { clickHoldMs, fittsDurationMs, glideParams, minimumJerk, naturalPointerEnabled, pointerPath } from './native-browser-pointer.js';

/** A small deterministic generator (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('takes longer for a far or small target (Fitts)', () => {
  assert.ok(fittsDurationMs(800, 24) > fittsDurationMs(100, 24));
  assert.ok(fittsDurationMs(300, 8) > fittsDurationMs(300, 200));
  assert.ok(fittsDurationMs(1, 24) >= 90);
  assert.ok(fittsDurationMs(100000, 1) <= 800);
});

test('accelerates then decelerates', () => {
  assert.equal(minimumJerk(0), 0);
  assert.ok(Math.abs(minimumJerk(1) - 1) < 1e-9);
  assert.ok(Math.abs(minimumJerk(0.5) - 0.5) < 1e-9);
  assert.ok(minimumJerk(0.1) < 0.1);
  assert.ok(minimumJerk(0.9) > 0.9);
});

test('ends exactly on the target and bows off the straight line', () => {
  const path = pointerPath({ x: 10, y: 10 }, { x: 410, y: 210 }, { random: seeded(7) });
  assert.ok(path.length > 4);
  assert.equal(path[path.length - 1].x, 410);
  assert.equal(path[path.length - 1].y, 210);
  const off = path.slice(0, -1).some((p) => Math.abs((p.x - 10) * 200 - (p.y - 10) * 400) / Math.hypot(400, 200) > 3);
  assert.ok(off);
});

test('varies from one trip to the next', () => {
  const a = pointerPath({ x: 0, y: 0 }, { x: 300, y: 300 }, { random: seeded(1) });
  const b = pointerPath({ x: 0, y: 0 }, { x: 300, y: 300 }, { random: seeded(2) });
  assert.notDeepEqual(a, b);
});

test('bunches points at both ends and keeps the viewport', () => {
  const path = pointerPath({ x: 0, y: 0 }, { x: 600, y: 0 }, { random: seeded(3), viewport: { width: 700, height: 400 } });
  const gaps = path.map((p, i) => Math.abs(p.x - (i ? path[i - 1].x : 0)));
  assert.ok(gaps[0] < Math.max(...gaps));
  assert.ok(gaps[gaps.length - 1] < Math.max(...gaps));
  for (const p of path) {
    assert.ok(p.x >= 0);
    assert.ok(p.y >= 0);
    assert.ok(p.y < 400);
  }
  assert.ok(path.reduce((sum, p) => sum + p.delayMs, 0) <= 800);
});

test('sends nothing when the pointer is already there', () => {
  assert.deepEqual(pointerPath({ x: 5, y: 5 }, { x: 6, y: 6 }), []);
});

test('holds a click for a short, human time', () => {
  assert.equal(clickHoldMs(() => 0), 40);
  assert.ok(clickHoldMs(() => 0.999) <= 100);
});

test('can be turned off from the environment', () => {
  assert.equal(naturalPointerEnabled({}), true);
  assert.equal(naturalPointerEnabled({ TIMON_BROWSER_NATURAL_POINTER: '0' }), false);
  assert.equal(naturalPointerEnabled({ TIMON_BROWSER_NATURAL_POINTER: 'off' }), false);
  assert.equal(naturalPointerEnabled({ TIMON_BROWSER_NATURAL_POINTER: '1' }), true);
});

test('a glide never announces a button before the press', () => {
  const base = { x: 1, y: 2, modifiers: 8 };
  assert.deepEqual(glideParams({ type: 'click', button: 'left', buttons: 0 }, base), { ...base, button: 'none', buttons: 0 });
  assert.deepEqual(glideParams({ type: 'down', button: 'left', buttons: 1 }, base), { ...base, button: 'none', buttons: 0 });
  assert.deepEqual(glideParams({ type: 'move', button: 'none', buttons: 0 }, base), { ...base, button: 'none', buttons: 0 });
  assert.deepEqual(glideParams({ type: 'move', button: 'left', buttons: 1 }, base), { ...base, button: 'left', buttons: 1 });
});
