/**
 * The search keys of the Agents page (the maintainer, 03/12/2026): F3, Ctrl/Cmd+F
 * and Ctrl/Cmd+K put the cursor in the search of the view on screen, in place
 * of the browser's find, on this page only; one handler answers, the mounted
 * view's, and none survives its view.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setLocale } from '@/lib/i18n';
import { viewSearchKey } from './view-search-shortcut';

setLocale('en');

const key = (k: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> = {}) =>
  ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });

test('the keys: F3, Ctrl/Cmd+F and Ctrl/Cmd+K find, `/` alone, the rest stays the browser\'s', () => {
  assert.equal(viewSearchKey(key('F3')), 'find');
  assert.equal(viewSearchKey(key('f', { ctrlKey: true })), 'find');
  assert.equal(viewSearchKey(key('F', { metaKey: true })), 'find');
  assert.equal(viewSearchKey(key('k', { ctrlKey: true })), 'find');
  assert.equal(viewSearchKey(key('k', { metaKey: true })), 'find');
  assert.equal(viewSearchKey(key('/')), 'slash');
  assert.equal(viewSearchKey(key('F3', { shiftKey: true })), null, 'Shift+F3 finds the previous match');
  assert.equal(viewSearchKey(key('f', { ctrlKey: true, shiftKey: true })), null);
  assert.equal(viewSearchKey(key('f', { altKey: true, ctrlKey: true })), null);
  assert.equal(viewSearchKey(key('F3', { ctrlKey: true })), null);
  assert.equal(viewSearchKey(key('f')), null);
  assert.equal(viewSearchKey(key('/', { ctrlKey: true })), null);
});

type Dom = { act: (fn: () => void | Promise<void>) => Promise<void>; React: typeof import('react'); render: (el: import('react').ReactElement) => Promise<void>; unmount: () => Promise<void> };

async function mount(ctx: TestContext): Promise<Dom> {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="page" data-agents-page><div id="root"></div></div><button id="outside">outside</button>', { url: 'http://localhost/agents', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (name: string, value: unknown) => {
    if (!saved.has(name)) saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  };
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'getComputedStyle', 'MutationObserver']) {
    install(name, name === 'window' ? dom.window : Reflect.get(dom.window, name));
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  install('fetch', async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const host = document.getElementById('root');
  assert.ok(host);
  const root = createRoot(host);
  let mounted = false;
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  ctx.after(async () => {
    if (mounted) await act(() => root.unmount());
    await new Promise((resolve) => setTimeout(resolve, 0));
    dom.window.close();
    for (const [name, d] of saved) { if (d) Object.defineProperty(globalThis, name, d); else Reflect.deleteProperty(globalThis, name); }
  });
  return {
    act,
    React,
    render: async (el) => { mounted = true; await act(() => root.render(el)); },
    unmount: async () => { mounted = false; await act(() => root.unmount()); },
  };
}

/** Presses a key on `target`; answers whether the page took it from the browser. */
function press(target: EventTarget, k: string, mods: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey', boolean>> = {}): boolean {
  const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...mods });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

/** A view with its own search field, as the Projects view holds one. */
async function projectsLikeView(React: typeof import('react'), calls: { count: number }) {
  const { useViewSearchShortcut } = await import('./view-search-shortcut');
  return function View() {
    const anchor = React.useRef<HTMLDivElement>(null);
    const field = React.useRef<HTMLInputElement>(null);
    useViewSearchShortcut({ anchor, field, onSearch: () => { calls.count += 1; field.current?.focus(); field.current?.select(); } });
    return React.createElement('div', { ref: anchor },
      React.createElement('input', { ref: field, 'data-field': '', defaultValue: 'acme' }),
      React.createElement('input', { 'data-other': '' }),
      React.createElement('button', { 'data-button': '' }, 'a button'));
  };
}

test('on the page, each key puts the cursor in the view\'s search, its text selected; elsewhere the browser keeps it', async (t) => {
  const w = await mount(t);
  const calls = { count: 0 };
  const View = await projectsLikeView(w.React, calls);
  await w.render(w.React.createElement(View));
  const field = document.querySelector<HTMLInputElement>('[data-field]');
  const button = document.querySelector<HTMLButtonElement>('[data-button]');
  const other = document.querySelector<HTMLInputElement>('[data-other]');
  const outside = document.getElementById('outside');
  assert.ok(field && button && other && outside);

  for (const [k, mods] of [['F3', {}], ['f', { ctrlKey: true }], ['f', { metaKey: true }], ['k', { ctrlKey: true }], ['k', { metaKey: true }], ['/', {}]] as const) {
    button.focus();
    assert.equal(press(button, k, mods), true, `${k} ${JSON.stringify(mods)} is taken from the browser`);
    assert.equal(document.activeElement === field, true, `${k} focuses the search`);
    assert.equal(field.selectionStart === 0 && field.selectionEnd === field.value.length, true, 'its text is selected');
  }
  assert.equal(calls.count, 6);

  assert.equal(press(document.body, 'f', { ctrlKey: true }), true, 'nothing focused: the page is the one on screen');
  assert.equal(press(field, 'f', { ctrlKey: true }), true, 'in its own field, Ctrl+F selects it again');
  assert.equal(press(field, '/'), false, 'in its own field, `/` is a character');
  assert.equal(press(other, 'f', { ctrlKey: true }), false, 'another field keeps its keys');
  assert.equal(press(outside, 'f', { ctrlKey: true }), false, 'outside the page, the browser keeps Ctrl+F');
  assert.equal(press(button, 'F3', { shiftKey: true }), false);
  assert.equal(calls.count, 8);

  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  document.body.append(dialog);
  assert.equal(press(button, 'f', { ctrlKey: true }), false, 'not under an open dialog');
  dialog.remove();
  assert.equal(calls.count, 8);

  await w.unmount();
  assert.equal(press(document.body, 'f', { ctrlKey: true }), false, 'the view gone, its listener is gone: the browser finds again');
  assert.equal(press(document.body, 'F3'), false);
  assert.equal(calls.count, 8);
});

test('one handler at a time: on the Projects view the agent search yields, on the canvas it opens', async (t) => {
  const w = await mount(t);
  const { AgentsViewContext } = await import('@/lib/agents-views');
  const { AgentsSearch } = await import('./agents-search');
  const calls = { count: 0 };
  const View = await projectsLikeView(w.React, calls);
  const h = w.React.createElement;
  const page = (active: string, view: boolean) => h(AgentsViewContext.Provider, { value: { active, views: [], select: () => {} } },
    view ? h(View) : null,
    h(AgentsSearch, { onChoose: () => {} }));
  const popup = () => document.querySelector('[data-agents-search-popup]');

  await w.render(page('projects', true));
  assert.equal(press(document.body, 'f', { ctrlKey: true }), true);
  assert.equal(calls.count, 1, 'the Projects view answered');
  assert.equal(popup(), null, 'the agent search did not open over it');
  assert.equal(document.activeElement === document.querySelector('[data-field]'), true, 'a single focus');

  // The decisive case: the Projects view on screen, its handler out of the
  // way, the agent search still answers nothing (it does not merely lose a race).
  await w.render(page('projects', false));
  assert.equal(press(document.body, 'f', { ctrlKey: true }), false);
  assert.equal(popup(), null);

  await w.render(page('canvas', false));
  await w.act(() => { press(document.body, 'F3'); });
  assert.ok(popup(), 'on the canvas, F3 opens the agent search');
  assert.equal(calls.count, 1, 'the unmounted Projects view no longer listens');
  assert.equal(document.querySelector('[data-agents-search-trigger]')?.getAttribute('aria-keyshortcuts'), '/ F3 Control+F Meta+F Control+K Meta+K');
});
