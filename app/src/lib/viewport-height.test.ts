/**
 * Issue #546: in the iOS home-screen app the chat shell, sized in `100dvh`,
 * ran past the bottom edge and clipped the composer's control row. Full-page
 * shells read the visible viewport (`--timon-vvh`) instead.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  trackViewportHeight,
  visibleViewportHeight,
  viewportOffsetTop,
  VIEWPORT_HEIGHT_VAR,
  VIEWPORT_TOP_VAR,
} from './viewport-height';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

test('the visible height is the visualViewport height, rounded', () => {
  assert.equal(visibleViewportHeight({ height: 751.4, scale: 1, offsetTop: 0 }), 751);
});

test('no measure without a visualViewport, or from a zoomed or degenerate one', () => {
  assert.equal(visibleViewportHeight(null), null);
  assert.equal(visibleViewportHeight({ height: 400, scale: 2, offsetTop: 0 }), null);
  assert.equal(visibleViewportHeight({ height: 0, scale: 1, offsetTop: 0 }), null);
  assert.equal(visibleViewportHeight({ height: Number.NaN, scale: 1, offsetTop: 0 }), null);
});

test('the variable follows the viewport and is removed on stop', () => {
  const vv = Object.assign(new EventTarget(), { height: 800, scale: 1, offsetTop: 0 });
  const win = new EventTarget();
  const props = new Map<string, string>();
  const root = {
    style: {
      setProperty: (k: string, v: string) => void props.set(k, v),
      removeProperty: (k: string) => void props.delete(k),
    },
  } as unknown as HTMLElement;
  const stop = trackViewportHeight(root, vv, win);
  assert.equal(props.get(VIEWPORT_HEIGHT_VAR), '800px');
  vv.height = 480; // keyboard open
  vv.dispatchEvent(new Event('resize'));
  assert.equal(props.get(VIEWPORT_HEIGHT_VAR), '480px');
  vv.scale = 2; // pinch zoom: keeps the last real measure
  vv.height = 240;
  vv.dispatchEvent(new Event('resize'));
  assert.equal(props.get(VIEWPORT_HEIGHT_VAR), '480px');
  stop();
  assert.equal(props.has(VIEWPORT_HEIGHT_VAR), false);
  vv.scale = 1;
  vv.dispatchEvent(new Event('resize'));
  assert.equal(props.has(VIEWPORT_HEIGHT_VAR), false, 'listeners are gone');
});

test('no visualViewport: nothing is written, dvh stays in charge', () => {
  const stop = trackViewportHeight({} as HTMLElement, null, new EventTarget());
  stop();
});

test('full-page shells are sized on the visible viewport, never on bare 100dvh', () => {
  for (const file of [
    '../app/chat/chat-chrome.tsx',
    '../app/chat/chat-client.tsx',
    '../app/agents/agents-route.tsx',
    '../app/setup/agent/page.tsx',
    '../components/settings/settings-dialog-frame.tsx',
  ]) {
    const source = read(file);
    assert.match(source, /h-\[var\(--timon-vvh,100dvh\)\]/, `${file} reads --timon-vvh`);
    assert.doesNotMatch(source, /[\s"'`]h-\[100dvh\]/, `${file} keeps no bare h-[100dvh]`);
  }
});

test('the root layout mounts the sync', () => {
  assert.match(read('../app/layout.tsx'), /<ViewportHeightSync \/>/);
});

test('the keyboard pan (visualViewport.offsetTop) is kept in --timon-vvt, on scroll too', () => {
  const vv = Object.assign(new EventTarget(), { height: 800, scale: 1, offsetTop: 0 });
  const props = new Map<string, string>();
  const root = {
    style: {
      setProperty: (k: string, v: string) => void props.set(k, v),
      removeProperty: (k: string) => void props.delete(k),
    },
  } as unknown as HTMLElement;
  const stop = trackViewportHeight(root, vv, new EventTarget());
  assert.equal(props.get(VIEWPORT_TOP_VAR), '0px');
  vv.height = 480;
  vv.offsetTop = 320.4; // iOS pans the visual viewport down to show the field
  vv.dispatchEvent(new Event('resize'));
  assert.equal(props.get(VIEWPORT_TOP_VAR), '320px');
  vv.offsetTop = 0; // keyboard closes: only a scroll event may come
  vv.dispatchEvent(new Event('scroll'));
  assert.equal(props.get(VIEWPORT_TOP_VAR), '0px');
  stop();
  assert.equal(props.has(VIEWPORT_TOP_VAR), false);
});

test('a negative or invalid pan counts as none', () => {
  assert.equal(viewportOffsetTop({ height: 1, scale: 1, offsetTop: -12 }), 0);
  assert.equal(viewportOffsetTop({ height: 1, scale: 1, offsetTop: Number.NaN }), 0);
  assert.equal(viewportOffsetTop(null), 0);
});

test('full-page shells shift by the keyboard pan', () => {
  for (const file of [
    '../app/chat/chat-chrome.tsx',
    '../app/chat/chat-client.tsx',
    '../app/agents/agents-route.tsx',
    '../app/setup/agent/page.tsx',
    '../components/settings/settings-dialog-frame.tsx',
  ]) {
    assert.match(read(file), /top-\[(calc\(50%\+)?var\(--timon-vvt,0px\)/, `${file} reads --timon-vvt`);
  }
});
