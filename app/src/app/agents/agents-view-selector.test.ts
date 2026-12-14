/**
 * The view selector of `/agents`: one link per view of the slot, a picto and
 * a name each, the view on screen marked, at the top of the page in every
 * view, and nothing at all while there is no choice to offer.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { AgentsViewEntry } from '@/lib/agents-views';

async function mount(ctx: TestContext) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/agents', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent']) install(key, Reflect.get(dom.window, key));
  install('window', dom.window);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale } = await import('@/lib/i18n');
  setLocale('en');
  const { AgentsViewSelector } = await import('./agents-view-selector');
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  ctx.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  const picked: string[] = [];
  const render = (views: AgentsViewEntry[], active: string) => act(() => {
    root.render(React.createElement(AgentsViewSelector, { views, active, onSelect: (key: string) => { picked.push(key); } }));
  });
  const click = (el: Element, init: MouseEventInit = {}) => act(() => {
    el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }));
  });
  return { React, host, render, click, picked };
}

function view(key: string, extra: Partial<AgentsViewEntry> = {}): AgentsViewEntry {
  return { key, pluginId: 'p', label: key.toUpperCase(), icon: null, Icon: null, isDefault: false, Component: () => null, ...extra };
}

test('one link per view, a picto and a name each, the view on screen marked', async (t) => {
  const { React, host, render } = await mount(t);
  const Star = ({ className }: { className?: string }) => React.createElement('svg', { 'data-own-icon': true, className });
  await render([
    view('canvas', { isDefault: true, label: 'Canvas', Icon: Star }),
    view('projects', { label: 'Projects', icon: '<svg xmlns="http://www.w3.org/2000/svg"/>' }),
    view('space', { label: '3D space' }),
  ], 'projects');
  const nav = host.querySelector('nav[data-agents-view-selector]');
  assert.equal(nav?.getAttribute('aria-label'), 'Views of the Agents page');
  const links = Array.from(host.querySelectorAll<HTMLAnchorElement>('a[data-agents-view]'));
  assert.deepEqual(links.map((a) => [a.dataset.agentsView, a.textContent, a.getAttribute('href'), a.getAttribute('aria-current')]), [
    ['canvas', 'Canvas', '/agents', null],
    ['projects', 'Projects', '/agents?view=projects', 'page'],
    ['space', '3D space', '/agents?view=space', null],
  ]);
  // The product's component, a plugin's SVG painted as a mask, else a neutral picto: never a bare name.
  assert.ok(links[0]!.querySelector('[data-own-icon]'));
  assert.match(links[1]!.querySelector('span[aria-hidden]')?.getAttribute('style') ?? '', /mask-image/);
  assert.ok(links[2]!.querySelector('svg'));
});

test('a click picks the view; a modified click and the view on screen are left alone', async (t) => {
  const { host, render, click, picked } = await mount(t);
  await render([view('canvas', { isDefault: true }), view('projects'), view('company')], 'canvas');
  const link = (key: string) => host.querySelector(`a[data-agents-view="${key}"]`)!;
  await click(link('projects'));
  assert.deepEqual(picked, ['projects']);
  await click(link('canvas'));
  assert.deepEqual(picked, ['projects'], 'already on screen');
  // The browser's own gesture (new tab) is not taken over.
  await click(link('company'), { ctrlKey: true });
  await click(link('company'), { metaKey: true });
  assert.deepEqual(picked, ['projects']);
  await click(link('company'));
  assert.deepEqual(picked, ['projects', 'company']);
});

test('the selector stands at the top, in the middle of the canvas, whatever the view on screen', async (t) => {
  const { host, render } = await mount(t);
  const two = [view('canvas', { isDefault: true }), view('projects')];
  const place = () => host.querySelector('[data-agents-view-selector]')!.className;
  await render(two, 'canvas');
  const onCanvas = place();
  assert.match(onCanvas, /\bfixed\b/);
  assert.match(onCanvas, /\btop-\[calc\(var\(--timon-topbar-h\)/, 'under the top bar');
  assert.match(onCanvas, /-translate-x-1\/2/, 'centred on its left edge');
  assert.doesNotMatch(onCanvas, /\bbottom-/, 'no longer at the foot');
  await render(two, 'projects');
  assert.equal(place(), onCanvas, 'it does not move with the view');
  // It no longer stands in the notice cards' corner: they keep their own place.
  assert.equal(document.documentElement.style.getPropertyValue('--timon-notices-bottom'), '');
});

test('a single view leaves no choice to offer: nothing is painted', async (t) => {
  const { host, render } = await mount(t);
  await render([view('canvas', { isDefault: true })], 'canvas');
  assert.ok(!host.querySelector('[data-agents-view-selector]'));
  await render([], '');
  assert.ok(!host.querySelector('[data-agents-view-selector]'));
});
