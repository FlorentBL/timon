/**
 * The frame the Agents page's phone surfaces are placed in: the page's own
 * box, less the nav rail and the top bar when they stand over it, and a card
 * that stands above the bar inside it, whatever the viewport around it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { placeAbove } from './page-frame';

const CARD = { maxWidth: 384, edge: 12, gap: 12, top: 24 };

test('a card above the bar stays in a page box smaller than the viewport', () => {
  // A 390 x 400 island at the bottom of an 844 px screen, its bar's top at 772.
  const island = { left: 0, top: 444, width: 390, height: 400 };
  const pos = placeAbove(island, 772, 844, CARD);
  assert.equal(pos.width, 366);
  assert.equal(pos.left, 12);
  assert.equal(844 - pos.bottom, 760, 'its foot 12 px above the bar');
  assert.equal(844 - pos.bottom - pos.maxHeight, 444 + 24, 'its ceiling 24 px under the island\'s top, not the screen\'s');
});

test('on a wide page the card keeps its width and stands in the middle', () => {
  const page = { left: 200, top: 68, width: 800, height: 700 };
  const pos = placeAbove(page, 700, 768, CARD);
  assert.equal(pos.width, 384);
  assert.equal(pos.left, 200 + (800 - 384) / 2);
});

test('a page too short for the card gives it no room rather than a negative one', () => {
  const pos = placeAbove({ left: 0, top: 500, width: 300, height: 80 }, 520, 600, CARD);
  assert.equal(pos.maxHeight, 0);
  assert.equal(pos.width, 276);
});

test('with no bar in the page box, the foot keeps clear of the box\'s edge', () => {
  const box = { left: 0, top: 0, width: 390, height: 600 };
  const pos = placeAbove(box, 10_000, 844, CARD);
  assert.equal(844 - pos.bottom, 588);
});

test('the frame reads the nav rail and the top bar off the probe: 0 in an island', async (t) => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<span id="alone" style="--timon-topbar-h: 68px; --timon-nav-w: 56px"></span><span id="island" style="--timon-topbar-h: 0px; --timon-nav-w: 0px"></span>');
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: dom.window });
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'window', saved);
    else Reflect.deleteProperty(globalThis, 'window');
    dom.window.close();
  });
  const { readPageFrame } = await import('./page-frame');
  const at = (id: string, box: { left: number; top: number; width: number; height: number }) => {
    const el = dom.window.document.getElementById(id)!;
    el.getBoundingClientRect = () => ({ ...box, x: box.left, y: box.top, right: box.left + box.width, bottom: box.top + box.height, toJSON: () => ({}) }) as DOMRect;
    return readPageFrame(el);
  };
  assert.deepEqual(at('alone', { left: 0, top: 0, width: 1024, height: 768 }).content, { left: 56, top: 68, width: 968, height: 700 });
  assert.deepEqual(at('island', { left: 520, top: 76, width: 496, height: 684 }).content, { left: 520, top: 76, width: 496, height: 684 });
});
