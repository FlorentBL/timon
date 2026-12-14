import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachRadius, nodeRing, regionRing, resolvePush, separation, type PushBody, type PushShape } from './canvas-drag';

const circle = (x: number, y: number, r: number): PushShape => ({ kind: 'circle', x, y, r });
const rect = (x: number, y: number, width: number, height: number): PushShape => ({ kind: 'rect', x, y, width, height });

function overlap(a: PushShape, b: PushShape): boolean {
  return separation(a, b, 0) !== null;
}

function placed(body: PushBody, offsets: Map<string, { dx: number; dy: number }>): PushShape[] {
  const o = offsets.get(body.id) ?? { dx: 0, dy: 0 };
  return body.shapes.map((s) => ({ ...s, x: s.x + o.dx, y: s.y + o.dy }));
}

test('the attach distance is the same number of screen pixels at every zoom', () => {
  for (const zoom of [0.2, 0.5, 1, 2, 6]) assert.equal(attachRadius(zoom) * zoom, 40);
  assert.equal(attachRadius(2, 30), 15);
  // A broken transform never makes every node a target.
  assert.equal(attachRadius(0), 40);
  assert.equal(attachRadius(Number.NaN), 40);
});

test('the attach ring is a circle: around an avatar, or centred in a region', () => {
  assert.deepEqual(nodeRing({ x: 40, y: -10 }, 20), { x: 40, y: -10, r: 31 });
  assert.deepEqual(nodeRing({ x: 0, y: 0 }, 30), { x: 0, y: 0, r: 41 });
  // A wide plate, a tall one, a square: the ring keeps to the short side.
  assert.deepEqual(regionRing({ x: 100, y: 50, width: 300, height: 80 }), { x: 250, y: 90, r: 45 });
  assert.deepEqual(regionRing({ x: 0, y: 0, width: 60, height: 200 }, 0), { x: 30, y: 100, r: 30 });
  assert.deepEqual(regionRing({ x: -50, y: -50, width: 100, height: 100 }), { x: 0, y: 0, r: 55 });
  assert.equal(regionRing({ x: 0, y: 0, width: -4, height: 10 }).r, 5, 'a broken region still draws a ring');
});

test('discs and boxes part along the shortest way, by the gap', () => {
  assert.deepEqual(separation(circle(0, 0, 10), circle(15, 0, 10), 5), { dx: 10, dy: 0 });
  assert.equal(separation(circle(0, 0, 10), circle(30, 0, 10), 5), null);
  assert.deepEqual(separation(rect(0, 0, 100, 50), rect(90, 10, 100, 50), 0), { dx: 10, dy: 0 });
  assert.deepEqual(separation(rect(0, 0, 100, 50), rect(10, 45, 50, 50), 0), { dx: 0, dy: 5 });
  // A disc beside a box, then a disc whose centre is inside it.
  assert.deepEqual(separation(circle(-5, 20, 10), rect(0, 0, 100, 50), 0), { dx: 5, dy: 0 });
  assert.deepEqual(separation(rect(0, 0, 100, 50), circle(95, 25, 10), 0), { dx: 15, dy: 0 });
  assert.deepEqual(separation(circle(5, 25, 10), rect(0, 0, 100, 50), 0), { dx: 15, dy: 0 });
});

test('a dragged group pushes what it touches, which pushes the next in turn', () => {
  const bodies: PushBody[] = [
    { id: 'near', shapes: [circle(50, 0, 20)] },
    { id: 'next', shapes: [circle(95, 0, 20)] },
    { id: 'zone', shapes: [rect(200, -40, 120, 80), circle(260, 0, 20)] },
    { id: 'far', shapes: [circle(0, 400, 20)] },
  ];
  const offsets = resolvePush([circle(20, 0, 20)], bodies, 10);
  assert.ok(!offsets.has('far'));
  assert.ok(offsets.get('near')!.dx > 0);
  assert.ok(offsets.get('next')!.dx > 0);
  const mover = circle(20, 0, 20);
  const after = bodies.map((body) => placed(body, offsets));
  for (const shapes of after) assert.ok(shapes.every((s) => !overlap(mover, s)));
  for (let i = 0; i < after.length; i++) {
    for (let j = i + 1; j < after.length; j++) {
      assert.ok(after[i]!.every((a) => after[j]!.every((b) => !overlap(a, b))), `${bodies[i]!.id} / ${bodies[j]!.id}`);
    }
  }
  // A body moves as one: its shapes keep their arrangement.
  assert.deepEqual(resolvePush([circle(20, 0, 20)], bodies, 10), offsets);
});

test('a box dragged across zones clears every zone it reaches', () => {
  const mover = [rect(0, 0, 200, 120)];
  const bodies: PushBody[] = [
    { id: 'a', shapes: [rect(150, 20, 160, 100)] },
    { id: 'b', shapes: [rect(330, 0, 160, 140)] },
  ];
  const offsets = resolvePush(mover, bodies, 16);
  const [a, b] = bodies.map((body) => placed(body, offsets));
  assert.ok(a!.every((s) => !overlap(mover[0]!, s)));
  assert.ok(a!.every((s) => b!.every((t) => !overlap(s, t))));
  assert.equal(offsets.get('a')!.dy, 0);
});
