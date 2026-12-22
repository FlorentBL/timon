/**
 * The composer's image thumbnails fold into a stack past three (TIM-0125).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PendingImage } from './chat-types';

const env = makeEnv();

async function makeEnv() {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="outside"></div><div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const install = (key: string, value: unknown) => {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of [
    'window', 'self', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent',
    'NodeFilter', 'HTMLInputElement', 'CustomEvent', 'MouseEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'SVGElement',
  ] as const) install(key, key === 'self' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { PendingImageStack } = await import('./pending-image-stack');
  const root = createRoot(document.getElementById('root')!);
  const render = async (images: PendingImage[], onRemove: (image: PendingImage) => void = () => {}) => {
    await React.act(async () => {
      root.render(React.createElement(PendingImageStack, { images, onRemove }));
    });
  };
  const act = (fn: () => void) => React.act(async () => { fn(); });
  const wait = (ms: number) => React.act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
  return { dom, render, act, wait };
}

const images = (count: number): PendingImage[] => Array.from({ length: count }, (_, i) => ({
  id: `img-${i}`,
  mediaType: 'image/jpeg',
  base64: '',
  previewUrl: `blob:http://localhost/${i}`,
  size: 1000,
}));

const thumbnails = () => document.querySelectorAll('#root [aria-label="Remove attachment"]').length;
const toggle = () => document.querySelector<HTMLButtonElement>('#root button[aria-expanded]');

test('up to three images stay a plain row, each removable', async () => {
  const { render } = await env;
  await render(images(3));
  assert.equal(thumbnails(), 3);
  assert.equal(toggle(), null);
});

test('past three they fold into one button that says how many, and a click unfolds them', async () => {
  const { render, act } = await env;
  await render(images(10));
  const folded = toggle()!;
  assert.equal(folded.getAttribute('aria-label'), '10 images');
  assert.equal(folded.getAttribute('aria-expanded'), 'false');
  assert.equal(document.querySelector('[data-testid="image-stack-count"]')!.textContent, '10');
  // Only the top three cards are drawn, and nothing can be removed while folded.
  assert.equal(folded.querySelectorAll('img').length, 3);
  assert.equal(thumbnails(), 0);

  await act(() => folded.click());
  assert.equal(thumbnails(), 10);
  assert.equal(toggle()!.getAttribute('aria-expanded'), 'true');

  // A second click folds it back.
  await act(() => toggle()!.click());
  assert.equal(thumbnails(), 0);
});

test('a click outside or Escape folds the stack; a click inside does not', async () => {
  const { render, act, dom } = await env;
  await render(images(5));
  await act(() => toggle()!.click());
  const inside = document.querySelector('#root img')!;
  await act(() => { inside.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true })); });
  assert.equal(thumbnails(), 5, 'a click on a thumbnail keeps it open');

  const outside = document.getElementById('outside')!;
  // Stopped propagation does not keep it open: the listener captures.
  outside.addEventListener('pointerdown', (event) => event.stopPropagation(), { once: true });
  await act(() => { outside.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true })); });
  assert.equal(thumbnails(), 0);

  await act(() => toggle()!.click());
  await act(() => { document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  assert.equal(thumbnails(), 0);
});

test('removing from the unfolded stack calls back with that image, and the row returns at three', async () => {
  const { render, act } = await env;
  let list = images(4);
  const removed: string[] = [];
  const onRemove = (image: PendingImage) => { removed.push(image.id); list = list.filter((x) => x.id !== image.id); };
  await render(list, onRemove);
  await act(() => toggle()!.click());
  const buttons = document.querySelectorAll<HTMLButtonElement>('#root [aria-label="Remove attachment"]');
  await act(() => buttons[1]!.click());
  assert.deepEqual(removed, ['img-1']);
  await render(list, onRemove);
  assert.equal(toggle(), null);
  assert.equal(thumbnails(), 3);
  // Growing again starts folded.
  await render(images(6), onRemove);
  assert.equal(toggle()!.getAttribute('aria-expanded'), 'false');
});

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const inDialog = <T extends Element>(selector: string) => dialog()!.querySelector<T & HTMLElement>(selector)!;
const enlarge = () => Array.from(document.querySelectorAll<HTMLButtonElement>('#root [aria-haspopup="dialog"]'));
const named = (count: number): PendingImage[] => images(count).map((image, i) => ({ ...image, name: `photo-${i}.jpg` }));
const key = async (dom: Awaited<typeof env>['dom'], act: Awaited<typeof env>['act'], value: string) => {
  await act(() => {
    dialog()!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
  });
};

test('a thumbnail opens its image enlarged, with its file name; the cross only removes', async () => {
  const { render, act } = await env;
  await render([]);
  const removed: string[] = [];
  await render(named(2), (image) => removed.push(image.id));
  assert.equal(enlarge()[1]!.getAttribute('aria-label'), 'Enlarge · photo-1.jpg');

  await act(() => document.querySelector<HTMLButtonElement>('#root [aria-label="Remove attachment"]')!.click());
  assert.deepEqual(removed, ['img-0']);
  assert.equal(dialog(), null);

  // A native button: Enter and Space click it too.
  assert.equal(enlarge()[1]!.tagName, 'BUTTON');
  await act(() => enlarge()[1]!.click());
  assert.equal(inDialog<HTMLImageElement>('img').getAttribute('src'), 'blob:http://localhost/1');
  assert.match(dialog()!.textContent ?? '', /photo-1\.jpg/);
});

test('closing the enlarged view gives the focus back to its thumbnail', async () => {
  const { render, act, dom, wait } = await env;
  await render([]);
  await render(named(2));
  const thumbnail = enlarge()[1]!;
  await act(() => thumbnail.focus());
  await act(() => thumbnail.click());
  assert.ok(dialog()!.contains(document.activeElement));
  await act(() => { document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  // Radix's FocusScope restores the focus in a timeout.
  await wait(50);
  assert.equal(dialog(), null);
  assert.equal(document.activeElement, thumbnail);
});

test('zooming waits for the image to have a size', async () => {
  const { render, act, dom } = await env;
  await render([]);
  await render(named(1));
  await act(() => enlarge()[0]!.click());
  await key(dom, act, '+');
  assert.equal(inDialog<HTMLImageElement>('img').style.width, '');
});

test('the enlarged image zooms in, out and back to fit, by button and by key', async () => {
  const { render, act, dom } = await env;
  await render([]);
  await render(named(1));
  await act(() => enlarge()[0]!.click());
  const image = inDialog<HTMLImageElement>('img');
  // jsdom lays nothing out: the fitted size is given.
  Object.defineProperty(image, 'offsetWidth', { value: 400, configurable: true });
  Object.defineProperty(image, 'offsetHeight', { value: 200, configurable: true });
  const button = (label: string) => inDialog<HTMLButtonElement>(`button[aria-label="${label}"]`);
  assert.equal(button('Zoom out').getAttribute('aria-disabled'), 'true');

  await act(() => button('Zoom in').click());
  assert.equal(image.style.width, '600px');
  assert.equal(image.style.height, '300px');
  await key(dom, act, '+');
  assert.equal(image.style.width, '900px');
  await key(dom, act, '-');
  assert.equal(image.style.width, '600px');
  await act(() => button('Fit to window').click());
  assert.equal(image.style.width, '');
  await key(dom, act, '+');
  await key(dom, act, '0');
  assert.equal(image.style.width, '');
});

test('a zoomed image is dragged with the mouse', async () => {
  const { render, act, dom } = await env;
  await render([]);
  await render(named(1));
  await act(() => enlarge()[0]!.click());
  const image = inDialog<HTMLImageElement>('img');
  Object.defineProperty(image, 'offsetWidth', { value: 400, configurable: true });
  await act(() => inDialog<HTMLButtonElement>('button[aria-label="Zoom in"]').click());
  const view = image.parentElement!;
  view.scrollLeft = 100;
  view.scrollTop = 100;
  const pointer = (type: string, x: number, y: number) => act(() => {
    view.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y }));
  });
  await pointer('pointerdown', 50, 50);
  await pointer('pointermove', 30, 70);
  assert.deepEqual([view.scrollLeft, view.scrollTop], [120, 80]);
  await pointer('pointerup', 30, 70);
  await pointer('pointermove', 0, 0);
  assert.deepEqual([view.scrollLeft, view.scrollTop], [120, 80]);
});

test('in a folded stack the first click unfolds; the enlarged view keeps it unfolded', async () => {
  const { render, act, dom } = await env;
  await render([]);
  await render(named(5));
  await act(() => toggle()!.click());
  assert.equal(dialog(), null);
  await act(() => enlarge()[2]!.click());
  await act(() => { inDialog<HTMLImageElement>('img').dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true })); });
  await act(() => { document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  assert.equal(dialog(), null, 'Escape closes the view');
  assert.equal(enlarge().length, 5, 'and only the view');
});

test('an image removed or sent while enlarged closes the view for good', async () => {
  const { render, act } = await env;
  await render([]);
  const list = named(2);
  await render(list);
  await act(() => enlarge()[0]!.click());
  await render(list.slice(1));
  assert.equal(dialog(), null);
  await render(list);
  assert.equal(dialog(), null);
  await act(() => enlarge()[0]!.click());
  await render([]);
  assert.equal(dialog(), null);
});
