/**
 * The sort of the Projects view, third pass (the maintainer, 03/12/2026): a
 * funnel whose tooltip names the order in force, opening a menu of the three
 * orders with a check on the current one, in place of three segments.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setLocale } from '@/lib/i18n';
import type { SortMode } from './todo-band';

setLocale('en');

async function mount(ctx: TestContext, value: SortMode, chosen: SortMode[]) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/agents?view=projects', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, v: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value: v, configurable: true, writable: true });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'getComputedStyle', 'MutationObserver']) {
    install(key, key === 'window' ? dom.window : Reflect.get(dom.window, key));
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { SortMenu } = await import('./todo-band-view');
  const host = document.getElementById('root');
  assert.ok(host);
  const root = createRoot(host);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  await act(() => { root.render(React.createElement(SortMenu, { value, onChange: (mode: SortMode) => { chosen.push(mode); } })); });
  ctx.after(async () => {
    await act(() => root.unmount());
    // Radix returns the focus of the unmounted menu on a timer: let it run on this window.
    await new Promise((resolve) => setTimeout(resolve, 0));
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  return { act };
}

test('the funnel names the sort in force and opens the three orders, the current one checked', async (t) => {
  const chosen: SortMode[] = [];
  const { act } = await mount(t, 'urgency', chosen);
  const trigger = document.querySelector<HTMLButtonElement>('[data-sort-menu]');
  assert.ok(trigger);
  assert.equal(trigger.getAttribute('aria-label'), 'Sort: Urgency');
  assert.equal(trigger.hasAttribute('title'), false, 'a real tooltip, not a title');
  assert.equal(document.querySelectorAll('[aria-pressed]').length, 0, 'no segment left');

  await act(() => {
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  });
  const items = Array.from(document.querySelectorAll<HTMLElement>('[data-sort-mode]'));
  assert.deepEqual(items.map((item) => item.getAttribute('data-sort-mode')), ['activity', 'urgency', 'name']);
  assert.deepEqual(items.map((item) => item.textContent), ['Activity', 'Urgency', 'Name']);
  assert.deepEqual(items.map((item) => item.getAttribute('aria-checked')), ['false', 'true', 'false']);
  assert.deepEqual(items.map((item) => item.getAttribute('role')), ['menuitemradio', 'menuitemradio', 'menuitemradio']);
  assert.deepEqual(
    items.map((item) => item.querySelector('svg')?.getAttribute('class')?.includes('invisible') ?? null),
    [true, false, true],
    'the check shows on the current order only, the others keep its room',
  );

  await act(() => { items[2]?.click(); });
  assert.deepEqual(chosen, ['name']);
});
