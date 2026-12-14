import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ECHO_MS, HOLD_SLOP, LONG_PRESS_MS, dragsAtOnce, touchPress, zoomTakes } from './canvas-touch-press';

/** A clock the test turns by hand. */
function clock() {
  let now = 0;
  let next = 1;
  const pending = new Map<number, { at: number; run: () => void }>();
  return {
    timers: {
      set: (run: () => void, ms: number) => { const id = next++; pending.set(id, { at: now + ms, run }); return id; },
      clear: (id: number) => { pending.delete(id); },
      now: () => now,
    },
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...pending]) {
        if (timer.at <= now) { pending.delete(id); timer.run(); }
      }
    },
  };
}

function setup() {
  const time = clock();
  let lifts = 0;
  const press = touchPress(() => { lifts += 1; }, time.timers);
  return { press, time, lifts: () => lifts };
}

test('a finger held still on a node lifts it, and the drag follows the finger', () => {
  const { press, time, lifts } = setup();
  assert.equal(press.start(7, 100, 100, 1), true);
  time.advance(LONG_PRESS_MS - 1);
  assert.equal(lifts(), 0);
  time.advance(1);
  assert.equal(lifts(), 1);
  assert.equal(press.phase, 'lifted');
  assert.equal(press.move(7, 160, 130, 1), 'drag');
  assert.equal(press.end(7, 160, 130), 'drop');
});

test("Android's own long press and click after a lift are swallowed, not a menu or a card", () => {
  const { press, time } = setup();
  press.start(1, 0, 0, 1);
  assert.equal(press.echoes(), true, 'the contextmenu that arrives during the press');
  time.advance(LONG_PRESS_MS);
  press.move(1, 40, 0, 1);
  press.end(1, 40, 0);
  assert.equal(press.echoes(), true);
  time.advance(ECHO_MS);
  assert.equal(press.echoes(), false);
});

test('a finger that moves past the slop lifts the node at once and drags it', () => {
  const { press, time, lifts } = setup();
  press.start(3, 100, 100, 1);
  assert.equal(press.move(3, 100 + HOLD_SLOP + 1, 100, 1), 'drag');
  assert.equal(lifts(), 1);
  assert.equal(press.phase, 'lifted');
  time.advance(LONG_PRESS_MS * 2);
  assert.equal(lifts(), 1, 'the long press does not lift it twice');
  assert.equal(press.end(3, 140, 100), 'drop');
});

test('a drift inside the slop is still a press', () => {
  const { press, time, lifts } = setup();
  press.start(3, 100, 100, 1);
  assert.equal(press.move(3, 104, 103, 1), 'wait');
  assert.equal(lifts(), 0);
  time.advance(LONG_PRESS_MS);
  assert.equal(lifts(), 1);
});

test('a second finger drops the press, waiting or lifted, for a pinch', () => {
  const { press, time, lifts } = setup();
  press.start(1, 100, 100, 1);
  assert.equal(press.extraFinger(), 'pressing');
  time.advance(LONG_PRESS_MS);
  assert.equal(lifts(), 0);
  assert.equal(press.start(2, 200, 200, 2), false, 'a finger landing beside another is a pinch, not a press');
  press.start(3, 100, 100, 1);
  press.move(3, 150, 100, 1);
  assert.equal(press.extraFinger(), 'lifted');
  assert.equal(press.phase, null);
  assert.equal(press.end(3, 150, 100), null);
});

test('a quick tap is a tap: the card opens', () => {
  const { press, time, lifts } = setup();
  press.start(5, 10, 10, 1);
  time.advance(120);
  assert.equal(press.end(5, 10, 10), 'tap');
  time.advance(LONG_PRESS_MS);
  assert.equal(lifts(), 0);
  assert.equal(press.echoes(), false, 'the click of a tap reaches the node');
});

test('a node held and let go where it was opens its menu; a cancelled one keeps nothing', () => {
  const { press, time } = setup();
  press.start(5, 10, 10, 1);
  time.advance(LONG_PRESS_MS);
  press.move(5, 12, 11, 1);
  assert.equal(press.end(5, 12, 11), 'hold');
  press.start(6, 10, 10, 1);
  time.advance(LONG_PRESS_MS);
  press.move(6, 80, 10, 1);
  assert.equal(press.end(6, 80, 10, true), 'cancel');
});

test("a touch never starts d3.drag's immediate drag; the mouse and the pen still do", () => {
  const touch = { type: 'touchstart' } as Event;
  assert.equal(dragsAtOnce(touch), false);
  assert.equal(dragsAtOnce({ type: 'mousedown', button: 0, ctrlKey: false } as MouseEvent), true);
  assert.equal(dragsAtOnce({ type: 'mousedown', button: 2, ctrlKey: false } as MouseEvent), false);
  assert.equal(dragsAtOnce({ type: 'mousedown', button: 0, ctrlKey: true } as MouseEvent), false);
});

test("a lone finger on a node is never the canvas's pan; a second finger pinches", () => {
  const onNode = (target: EventTarget | null) => target === node;
  const node = {} as EventTarget;
  const touch = (count: number, target: EventTarget | null) => ({ type: 'touchstart', touches: { length: count }, target }) as unknown as Event;
  assert.equal(zoomTakes(touch(1, node), onNode), false);
  assert.equal(zoomTakes(touch(1, null), onNode), true);
  assert.equal(zoomTakes(touch(2, node), onNode), true);
  assert.equal(zoomTakes({ type: 'wheel', ctrlKey: true, button: 0 } as unknown as Event, onNode), true);
  assert.equal(zoomTakes({ type: 'mousedown', ctrlKey: false, button: 2 } as unknown as Event, onNode), false);
});
