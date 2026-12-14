/**
 * The workspace wheel's arithmetic: an endless ring (index, neighbours,
 * direction), the fan, where a release comes to rest, and the keyboard.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cardOfSlot, chase, directTarget, fanDrop, fanExtent, fanPose, fanReach, fanSlots, MAX_REACH, neighbours, ringOffset, ringSize,
  snapTarget, targetFor, wheelCards, wheelKey, wrapIndex,
} from './workspace-wheel';

test('an index wraps around the ring in both directions', () => {
  assert.equal(wrapIndex(0, 5), 0);
  assert.equal(wrapIndex(5, 5), 0);
  assert.equal(wrapIndex(7, 5), 2);
  assert.equal(wrapIndex(-1, 5), 4);
  assert.equal(wrapIndex(-11, 5), 4);
  assert.equal(wrapIndex(3, 0), 0);
  // A position far along the endless line still names a card.
  assert.equal(cardOfSlot(1003, 5), 3);
  assert.equal(cardOfSlot(-1003, 5), 2);
});

test('after the last card comes the first, and before the first the last', () => {
  assert.deepEqual(neighbours(0, 5), { previous: 4, next: 1 });
  assert.deepEqual(neighbours(4, 5), { previous: 3, next: 0 });
  assert.deepEqual(neighbours(2, 5), { previous: 1, next: 3 });
  assert.deepEqual(neighbours(0, 1), { previous: 0, next: 0 });
});

test('a slot is offset along the shorter side of the ring, signed by direction', () => {
  assert.equal(ringOffset(1, 0, 6), 1);
  assert.equal(ringOffset(5, 0, 6), -1);
  assert.equal(ringOffset(0, 5, 6), 1);
  assert.equal(ringOffset(2, 0.5, 6), 1.5);
  assert.equal(ringOffset(0, 0.25, 6), -0.25);
  // The far side belongs to the left: one place only, never both.
  assert.equal(ringOffset(3, 0, 6), -3);
  // The same slots are found however many turns the wheel has made.
  assert.equal(ringOffset(1, 600, 6), 1);
  assert.equal(ringOffset(5, -600, 6), -1);
});

test('the fan mounts the centred card, its neighbours on both sides, and each slot once', () => {
  assert.deepEqual(fanSlots(0, 30, 3), [26, 27, 28, 29, 0, 1, 2, 3, 4]);
  assert.deepEqual(fanSlots(29, 30, 1), [27, 28, 29, 0, 1]);
  assert.deepEqual(fanSlots(1, 3, 1), [0, 1, 2]);
  assert.deepEqual(fanSlots(0, 4, 1).sort(), [0, 1, 2, 3]);
  assert.deepEqual(fanSlots(0, 1, 0), [0]);
  assert.deepEqual(fanSlots(0, 0, 3), []);
  // Thirty workspaces never mount more than the fan and its two entering cards.
  assert.equal(fanSlots(12, 30, MAX_REACH).length, 2 * MAX_REACH + 3);
});

test('two cards are shown twice so the wheel still turns both ways', () => {
  assert.equal(ringSize(2), 4);
  assert.equal(ringSize(1), 1);
  assert.equal(ringSize(3), 3);
  assert.equal(ringSize(30), 30);
  assert.deepEqual([0, 1, 2, 3].map((slot) => cardOfSlot(slot, 2)), [0, 1, 0, 1]);
});

test('the fan shows what the width allows and never more than the ring holds', () => {
  assert.equal(fanReach(576, 30), 3);
  assert.equal(fanReach(540, 30), 2);
  assert.equal(fanReach(420, 30), 2);
  assert.equal(fanReach(400, 30), 1);
  assert.equal(fanReach(300, 30), 1);
  assert.equal(fanReach(576, 3), 1);
  assert.equal(fanReach(576, 5), 2);
  assert.equal(fanReach(576, 1), 0);
  assert.equal(fanReach(120, 30), 0);
});

test('a fan stays inside the box its reach was measured for, leaning corners included', () => {
  for (const width of [260, 302, 420, 500, 576, 800]) {
    const reach = fanReach(width, 30);
    assert.ok(fanExtent(reach, 30) <= width / 2, `${width}px holds a fan of ${reach} a side`);
  }
  // The edge card leans outwards: its upper corner is further out than its foot.
  assert.ok(fanExtent(2, 30) > fanPose(2, 2, 30).x + 108 / 2 * fanPose(2, 2, 30).scale);
  assert.ok(fanExtent(1, 30) < fanExtent(2, 30) && fanExtent(2, 30) < fanExtent(3, 30));
});

test('the centred card is upright, in front and full size; the others fan out', () => {
  const centre = fanPose(0, 3, 30);
  assert.deepEqual(centre, { x: 0, y: 0, rotate: 0, scale: 1, opacity: 1, z: 100 });
  const right = fanPose(1, 3, 30);
  const left = fanPose(-1, 3, 30);
  assert.ok(right.x > 0 && left.x < 0 && right.x === -left.x);
  assert.ok(right.rotate > 0 && left.rotate < 0);
  assert.ok(right.y > 0 && right.y === left.y, 'both sides drop along the arc');
  assert.ok(right.scale < 1 && right.z < centre.z);
  assert.ok(fanPose(2, 3, 30).scale < right.scale);
  assert.equal(fanPose(3, 3, 30).opacity, 1);
  assert.equal(fanPose(3.5, 3, 30).opacity, 0);
  // A small ring hides a card where it wraps to the other side.
  assert.equal(fanPose(1, 1, 3).opacity, 1);
  assert.equal(fanPose(-1.5, 1, 3).opacity, 0);
  assert.equal(fanPose(0, 0, 1).opacity, 1);
});

test('the fan reaches lower than the centred card, the wider the lower, and a lone card not at all', () => {
  assert.equal(fanDrop(0, 1), 0);
  const narrow = fanDrop(1, 30);
  const wide = fanDrop(3, 30);
  assert.ok(narrow > 0 && narrow < wide);
  // The edge card's foot is lowered by the arc, and its outer corner by the tilt on top of it.
  assert.ok(wide > fanPose(3, 3, 30).y);
  assert.ok(wide < 60, 'the wheel is not lifted by more than a strip of the canvas');
});

test('a release comes to rest on a card: the nearest one, or further along with speed', () => {
  assert.equal(snapTarget(2.4, 0), 2);
  assert.equal(snapTarget(2.6, 0), 3);
  assert.equal(snapTarget(-0.4, 0), 0);
  // A flick carries the wheel on in its direction.
  assert.equal(snapTarget(2.1, 0.01), 5);
  assert.equal(snapTarget(2, -0.01), -1);
  // And never further than a few cards, however hard.
  assert.equal(snapTarget(0, 5), 6);
  assert.equal(snapTarget(0, -5), -6);
  for (const position of [0.01, 3.49, -7.5, 12.3]) {
    for (const velocity of [0, 0.004, -0.02]) assert.ok(Number.isInteger(snapTarget(position, velocity)));
  }
  assert.equal(directTarget(4.6), 5);
});

test('the wheel reaches a card by the shorter way round', () => {
  assert.equal(targetFor(1, 0, 6), 1);
  assert.equal(targetFor(5, 0, 6), -1);
  assert.equal(targetFor(0, 5, 6), 6);
  assert.equal(targetFor(2, 602, 6), 602);
  assert.equal(targetFor(4, 600, 6), 598);
  // Two cards shown twice: a copy one step away, never the one two steps off.
  assert.equal(Math.abs(targetFor(1, 0, 2)), 1);
  assert.equal(targetFor(1, 2, 2), 1);
  assert.equal(targetFor(0, 0, 1), 0);
});

test('a mouse notch turns one card, a trackpad by what it moved', () => {
  assert.equal(wheelCards(0, 100, 0), 1);
  assert.equal(wheelCards(0, -100, 0), -1);
  assert.equal(wheelCards(30, 4, 0), 0.3);
  assert.equal(wheelCards(0, 3, 1), 0.99);
  assert.equal(wheelCards(0, -1, 2), -1);
});

test('the arrows turn the wheel, Enter acts on the centred card', () => {
  assert.deepEqual(wheelKey('ArrowLeft'), { kind: 'turn', by: -1 });
  assert.deepEqual(wheelKey('ArrowRight'), { kind: 'turn', by: 1 });
  assert.deepEqual(wheelKey('ArrowLeft', true), { kind: 'turn', by: 1 });
  assert.deepEqual(wheelKey('Enter'), { kind: 'activate' });
  assert.deepEqual(wheelKey(' '), { kind: 'activate' });
  assert.deepEqual(wheelKey('Home'), { kind: 'first' });
  assert.deepEqual(wheelKey('End'), { kind: 'last' });
  assert.equal(wheelKey('a'), null);
  assert.equal(wheelKey('ArrowUp'), null);
});

test('the wheel slows as it arrives and lands exactly on its goal', () => {
  const first = chase(0, 1, 16);
  assert.ok(first > 0 && first < 1);
  assert.ok(chase(first, 1, 16) - first < first, 'each frame covers less than the one before');
  assert.equal(chase(0.999, 1, 16), 1);
  assert.equal(chase(3, 3, 16), 3);
  let position = 0;
  for (let frame = 0; frame < 120 && position !== 4; frame += 1) position = chase(position, 4, 16);
  assert.equal(position, 4);
});
