import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BRIDGE_SLACK, CARD_GAP, inCardBridge, placeNodeCard, type CardRect } from './node-card-placement';

const bounds: CardRect = { left: 0, top: 60, right: 1200, bottom: 800 };
const card = { width: 280, height: 300 };
const disc = (cx: number, cy: number, r = 20): CardRect => ({ left: cx - r, top: cy - r, right: cx + r, bottom: cy + r });
const rectOf = (p: { left: number; top: number }): CardRect => ({ left: p.left, top: p.top, right: p.left + card.width, bottom: p.top + card.height });
const intersects = (a: CardRect, b: CardRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const inside = (r: CardRect, b: CardRect) => r.left >= b.left && r.right <= b.right && r.top >= b.top && r.bottom <= b.bottom;

test('a node in the open gets its card at its top right', () => {
  const node = disc(500, 500);
  const at = placeNodeCard({ node, card, bounds });
  assert.equal(at.side, 'top-right');
  assert.equal(at.left, node.right + CARD_GAP);
  // The card rises from the node: its bottom at the node's centre.
  assert.equal(at.top + card.height, 500);
});

test('near the right edge the card moves to the left of the node', () => {
  const node = disc(1100, 500);
  const at = placeNodeCard({ node, card, bounds });
  assert.equal(at.side, 'top-left');
  assert.equal(at.left + card.width, node.left - CARD_GAP);
});

test('near the top bar the card slides down beside the node', () => {
  const node = disc(500, 120);
  const at = placeNodeCard({ node, card, bounds });
  assert.equal(at.side, 'bottom-right');
  assert.equal(at.top, bounds.top);
  assert.ok(at.left >= node.right);
});

test('a widget rail counts as an edge', () => {
  const rail: CardRect = { left: 880, top: 76, right: 1180, bottom: 720 };
  const node = disc(700, 500);
  const at = placeNodeCard({ node, card, bounds, obstacles: [rail] });
  assert.equal(at.side, 'top-left');
  assert.ok(!intersects(rectOf(at), rail));
});

test('with no room on either side, the card goes above or below', () => {
  const narrow: CardRect = { left: 0, top: 0, right: 360, bottom: 900 };
  assert.equal(placeNodeCard({ node: disc(180, 600), card, bounds: narrow }).side, 'above');
  assert.equal(placeNodeCard({ node: disc(180, 200), card, bounds: narrow }).side, 'below');
});

test('wherever the node is, the card never covers it and stays on screen when it can', () => {
  const rail: CardRect = { left: 900, top: 76, right: 1180, bottom: 720 };
  for (let x = 10; x <= 1190; x += 37) {
    for (let y = 70; y <= 790; y += 29) {
      for (const r of [20, 30, 60]) {
        const node = disc(x, y, r);
        const at = placeNodeCard({ node, card, bounds, obstacles: [rail] });
        assert.ok(!intersects(rectOf(at), node), `card over the node at ${x},${y}`);
      }
    }
  }
  // Away from the rail, a card always finds a place that fits.
  for (let x = 30; x <= 860; x += 41) {
    for (let y = 80; y <= 780; y += 31) {
      const at = placeNodeCard({ node: disc(x, y), card, bounds, obstacles: [rail] });
      assert.ok(inside(rectOf(at), bounds), `card off screen at ${x},${y}`);
      assert.ok(!intersects(rectOf(at), rail), `card over the rail at ${x},${y}`);
    }
  }
});

test('the way from a node to its card on the right keeps the card, a slant under it included', () => {
  const node = disc(500, 500);
  const at = placeNodeCard({ node, card, bounds });
  const placed = rectOf(at);
  // Straight out of the node into the gap, then a hand that slants below the
  // card's bottom (which sits at the node's centre) before rising into it.
  for (const x of [node.right + 2, node.right + 6, node.right + 40, node.right + 120]) {
    assert.ok(inCardBridge({ x, y: 505 }, node, placed), `x=${x}`);
  }
  assert.ok(inCardBridge({ x: placed.left + 20, y: placed.bottom - 20 }, node, placed));
  // Away from the card: out of the way at once.
  assert.ok(!inCardBridge({ x: node.left - BRIDGE_SLACK - 2, y: 500 }, node, placed));
  assert.ok(!inCardBridge({ x: 500, y: node.bottom + BRIDGE_SLACK + 2 }, node, placed));
  assert.ok(!inCardBridge({ x: placed.right + 40, y: 400 }, node, placed));
});

test('the way works the same for a card on the left, above or below the node', () => {
  const right = disc(1100, 500);
  const left = rectOf(placeNodeCard({ node: right, card, bounds }));
  assert.ok(left.right <= right.left);
  assert.ok(inCardBridge({ x: right.left - 5, y: 505 }, right, left));
  assert.ok(!inCardBridge({ x: right.right + BRIDGE_SLACK + 2, y: 500 }, right, left));

  const narrow: CardRect = { left: 0, top: 60, right: 300, bottom: 800 };
  const middle = disc(150, 600);
  const above = placeNodeCard({ node: middle, card, bounds: narrow });
  assert.equal(above.side, 'above');
  assert.ok(inCardBridge({ x: 150, y: middle.top - 5 }, middle, rectOf(above)));
  assert.ok(!inCardBridge({ x: 150, y: middle.bottom + BRIDGE_SLACK + 2 }, middle, rectOf(above)));
});

test('a node pressed against the top bar keeps its way to a card that slid down', () => {
  const node = disc(500, 90);
  const at = placeNodeCard({ node, card, bounds });
  const placed = rectOf(at);
  assert.ok(placed.bottom > node.bottom);
  assert.ok(inCardBridge({ x: node.right + 4, y: 90 }, node, placed));
});
