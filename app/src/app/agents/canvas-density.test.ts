import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasDensity, captionRoom, DESKTOP_DENSITY, nodeGeometry, PHONE_CANVAS_WIDTH, PHONE_DENSITY } from './canvas-density';
import { arrangementScale } from './canvas-arrangements';
import { elbowPoints } from './canvas-elbow-links';

test('the phone density starts below the mobile bar breakpoint', () => {
  assert.equal(canvasDensity(1280), DESKTOP_DENSITY);
  assert.equal(canvasDensity(PHONE_CANVAS_WIDTH), DESKTOP_DENSITY);
  assert.equal(canvasDensity(PHONE_CANVAS_WIDTH - 1), PHONE_DENSITY);
  assert.equal(canvasDensity(390), PHONE_DENSITY);
});

test('a phone draws smaller discs without shortening the branches', () => {
  assert.ok(PHONE_DENSITY.node < 1);
  assert.ok(PHONE_DENSITY.spread >= DESKTOP_DENSITY.spread, 'the branches are as long as on a desktop');
  // The arrangements follow the same spread: the old 0.45 squeeze is gone.
  assert.equal(arrangementScale(390), PHONE_DENSITY.spread);
  assert.equal(arrangementScale(1280), 1);
});

test('the desktop geometry is the one the canvas always drew', () => {
  assert.deepEqual(nodeGeometry(true), { scale: 1, core: 30, ring: 34, captionTop: 40, captionBaseline: 52, captionBottom: 56, footprint: 46, fit: 56 });
  assert.deepEqual(nodeGeometry(false), { scale: 1, core: 20, ring: 22, captionTop: 26, captionBaseline: 36, captionBottom: 40, footprint: 34, fit: 38 });
});

test('a smaller disc keeps its caption the same distance under it', () => {
  const desk = nodeGeometry(false);
  const phone = nodeGeometry(false, PHONE_DENSITY.node);
  assert.ok(phone.core < desk.core && phone.ring < desk.ring);
  const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-9, what);
  near(phone.captionBaseline - phone.ring, desk.captionBaseline - desk.ring, 'the caption stays as far under the disc');
  near(phone.captionBottom - phone.captionTop, desk.captionBottom - desk.captionTop, 'the text keeps its height');
});

test('an org chart link reaches the smaller disc of a phone', () => {
  const boss = { x: 0, y: 0, isMain: true };
  const report = { x: 0, y: 128, isMain: false };
  const desk = elbowPoints(boss, report);
  const phone = elbowPoints(boss, report, undefined, PHONE_DENSITY.node);
  assert.equal(desk.at(-1)![1], 128 - 22 - 3);
  assert.ok(phone.at(-1)![1] > desk.at(-1)![1], 'it stops at the smaller ring');
  assert.ok(phone[0]![1] < desk[0]![1], 'it leaves from under the smaller caption');
});

test('two neighbours on one row share the room between them', () => {
  const room = captionRoom([
    { id: 'a', x: 0, y: 0, isMain: false },
    { id: 'b', x: 80, y: 4, isMain: false },
    { id: 'far', x: 0, y: 120, isMain: false },
  ], PHONE_DENSITY);
  assert.equal(room.get('a'), Math.floor((80 - 8) / 6.4));
  assert.equal(room.get('b'), room.get('a'));
  assert.equal(room.has('far'), false, 'alone on its row: no cut');
});

test('a cut caption never drops below a readable stem', () => {
  const room = captionRoom([
    { id: 'a', x: 0, y: 0, isMain: false },
    { id: 'b', x: 10, y: 0, isMain: false },
  ], PHONE_DENSITY);
  assert.equal(room.get('a'), 6);
});
