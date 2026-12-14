/**
 * Where the workspace selector sits at the bottom of the Agents canvas: in
 * the middle when it fits, never over the canvas's style buttons, the page's
 * buttons or a widget rail.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { DOCK_GAP, DOCK_MAX_WIDTH, DOCK_MIN_WIDTH, dockPlacement, type DockSurroundings } from './workspace-dock';

const page = (over: Partial<DockSurroundings>): DockSurroundings => ({
  width: 1440, navEnd: 56, corner: { right: 380, rise: 52 }, actionsStart: 1376, railEnd: null, railStart: null, ...over,
});

function clear(around: DockSurroundings) {
  const box = dockPlacement(around);
  const right = box.left + box.width;
  if (!box.raised && around.corner) assert.ok(box.left >= around.corner.right + DOCK_GAP, 'clear of the style buttons');
  if (around.actionsStart !== null) assert.ok(right <= around.actionsStart - DOCK_GAP, 'clear of the page buttons');
  if (around.railEnd !== null) assert.ok(box.left >= around.railEnd + DOCK_GAP, 'clear of the left rail');
  if (around.railStart !== null) assert.ok(right <= around.railStart - DOCK_GAP, 'clear of the right rail');
  assert.ok(box.left >= around.navEnd, 'clear of the menu');
  return box;
}

test('on a wide page the selector is centred on the canvas, beside the bottom row', () => {
  const box = clear(page({}));
  assert.equal(box.raised, false);
  assert.equal(box.width, DOCK_MAX_WIDTH);
  assert.equal(box.left + box.width / 2, (56 + 1440) / 2);
  assert.equal(box.bottom, 16);
});

test('the widget rails bound it on both sides', () => {
  const box = clear(page({ railEnd: 352, railStart: 1144 }));
  assert.equal(box.raised, false);
  assert.equal(box.left + box.width / 2, 748);
  // Between two rails the row above holds no more cards: it stays down, however narrow.
  const tight = clear(page({ width: 1024, railEnd: 352, railStart: 728, actionsStart: 960 }));
  assert.equal(tight.raised, false);
  assert.equal(tight.width, 728 - DOCK_GAP - (380 + DOCK_GAP));
});

test('off centre when only one side has room', () => {
  const box = clear(page({ width: 1100, corner: { right: 560, rise: 52 }, actionsStart: 1036 }));
  assert.equal(box.raised, false);
  assert.ok(box.width >= DOCK_MIN_WIDTH);
  assert.ok(box.left + box.width / 2 > (56 + 1100) / 2, 'pushed right of the centre by the style buttons');
});

test('without room for five cards beside the row it rises above it, still clear of the buttons', () => {
  const tablet = clear(page({ width: 820, corner: { right: 352, rise: 52 }, actionsStart: 756 }));
  assert.equal(tablet.raised, true);
  assert.equal(tablet.bottom, 52 + DOCK_GAP);
  assert.equal(tablet.width, DOCK_MAX_WIDTH, 'above the row the whole fan fits');
  const phone = clear(page({ width: 390, navEnd: 0, corner: { right: 226, rise: 52 }, actionsStart: 326 }));
  assert.equal(phone.raised, true);
  assert.equal(phone.bottom, 52 + DOCK_GAP);
  assert.equal(phone.width, 326 - 2 * DOCK_GAP);
  assert.equal(phone.left, DOCK_GAP);
});

test('a page with no style button and no page button gives it the whole row', () => {
  const box = clear(page({ width: 600, corner: null, actionsStart: null }));
  assert.equal(box.raised, false);
  assert.equal(box.left + box.width / 2, (56 + 600) / 2);
});

test('a box too narrow for the selector is still returned, never negative', () => {
  const box = dockPlacement(page({ width: 200, navEnd: 0, corner: { right: 150, rise: 52 }, actionsStart: 140 }));
  assert.equal(box.raised, true);
  assert.ok(box.width >= 0);
});
