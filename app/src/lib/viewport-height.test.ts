/**
 * Issue #546: in the iOS home-screen app the chat shell, sized in `100dvh`,
 * ran past the bottom edge and clipped the composer's control row. Full-page
 * shells read the visible viewport (`--timon-vvh`) instead.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { trackViewportHeight, visibleViewportHeight, VIEWPORT_HEIGHT_VAR } from './viewport-height';

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

test('the visible height is the visualViewport height, rounded', () => {
  assert.equal(visibleViewportHeight({ height: 751.4, scale: 1 }), 751);
});

test('no measure without a visualViewport, or from a zoomed or degenerate one', () => {
  assert.equal(visibleViewportHeight(null), null);
  assert.equal(visibleViewportHeight({ height: 400, scale: 2 }), null);
  assert.equal(visibleViewportHeight({ height: 0, scale: 1 }), null);
  assert.equal(visibleViewportHeight({ height: Number.NaN, scale: 1 }), null);
});

test('the variable follows the viewport and is removed on stop', () => {
  const vv = Object.assign(new EventTarget(), { height: 800, scale: 1 });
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
