/**
 * Test harness of the Triggers page: a DOM, a fake daemon behind `fetch` that
 * answers the routines, the triggers and their journals, and the gestures the
 * page tests share (open a row, click, fill). Test-only: imported by
 * `*.test.ts` files.
 */
import assert from 'node:assert/strict';
import type { ReactElement } from 'react';

export type FetchCall = { url: string; method: string; body: unknown };
export type FakeRoute = (call: FetchCall) => Response | undefined;
type Row = Record<string, unknown>;

/** A trigger as the daemon lists it, every field filled; `fields` wins. */
export function triggerRow(fields: Row): Row {
  return {
    slug: null, enabled: true, config: {}, filter: null, actions: [{ type: 'notify', title: 'x' }],
    created_by: 'user', creator_agent: null, has_secret: false, url: null, last_run_at: null, next_run_at: null,
    created_at: 1, updated_at: 1, ...fields,
  };
}

const GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'FocusEvent', 'MouseEvent',
  'PointerEvent', 'CustomEvent', 'DocumentFragment', 'NodeFilter', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement',
  'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
];

export async function triggersDom(options: {
  url?: string;
  modules?: { routines: boolean; triggers: boolean };
  routines?: () => Row[];
  triggers?: () => Row[];
  /** The journal of a trigger, newest first; empty by default. */
  deliveries?: (id: string) => Row[];
  agents?: Row[];
  route?: FakeRoute;
  clipboard?: string[];
}) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: `http://localhost${options.url ?? '/triggers'}`, pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of GLOBALS) {
    const value = (dom.window as unknown as Record<string, unknown>)[key];
    install(key, key === 'window' ? dom.window : typeof value === 'function' && /^[a-z]/.test(key) ? value.bind(dom.window) : value);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  if (options.clipboard) {
    const copied = options.clipboard;
    Object.defineProperty(dom.window.navigator, 'clipboard', { value: { writeText: async (text: string) => { copied.push(text); } }, configurable: true });
  }
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { fetchCapabilities, resetCapabilitiesCacheForTests } = await import('./capabilities');
  const { TriggersPage } = await import('../plugins-client/triggers/triggers-page');

  const modules = options.modules ?? { routines: true, triggers: true };
  const calls: FetchCall[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const call = { url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) as unknown : undefined };
    calls.push(call);
    const answer = options.route?.(call);
    if (answer) return answer;
    if (call.method === 'GET') {
      if (call.url === '/api/ui/capabilities') {
        const mods = [['@timon/triggers', modules.triggers], ['@timon/routines', modules.routines]]
          .map(([id, active]) => ({ id, tier: 'std', active, reason: null, missing: [] }));
        return Response.json({ edition: 'expert', profile: 'host', capabilities: [], modules: mods, ui: { hidden: [], home: '/' }, kernel: true, developer: { unsignedPlugins: false } });
      }
      if (call.url === '/api/ui/agents') return Response.json({ agents: options.agents ?? [] });
      if (call.url === '/api/ui/routines') return Response.json({ routines: options.routines?.() ?? [] });
      if (call.url === '/api/ui/triggers') return Response.json({ triggers: options.triggers?.() ?? [] });
      const journal = /^\/api\/ui\/triggers\/([^/?]+)\/deliveries\?limit=(\d+)$/.exec(call.url);
      if (journal) return Response.json({ deliveries: (options.deliveries?.(decodeURIComponent(journal[1]!)) ?? []).slice(0, Number(journal[2])) });
    }
    assert.fail(`unexpected request: ${call.method} ${call.url}`);
  };

  const root = createRoot(document.getElementById('root')!);
  const settle = async () => { await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
  const render = async (element: ReactElement) => {
    await React.act(async () => root.render(React.createElement('div')));
    await React.act(async () => root.render(element));
    await settle();
    await settle();
  };
  const click = async (el: Element | undefined | null) => {
    assert.ok(el, 'element to click');
    await React.act(async () => { (el as HTMLElement).click(); });
    await settle();
  };
  const fill = async (selector: string, value: string) => {
    const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(selector);
    assert.ok(el, selector);
    const proto = el instanceof dom.window.HTMLSelectElement ? dom.window.HTMLSelectElement.prototype
      : el instanceof dom.window.HTMLTextAreaElement ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
    await React.act(async () => {
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
      el.dispatchEvent(new dom.window.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    });
    await settle();
  };
  const button = (label: RegExp, scope: ParentNode = document) =>
    Array.from(scope.querySelectorAll('button')).find((b) => label.test(b.textContent ?? '') || label.test(b.getAttribute('aria-label') ?? ''));
  const row = (name: string) => Array.from(document.querySelectorAll<HTMLElement>('[data-automation-name]')).find((el) => el.dataset.automationName === name) ?? null;
  const sheet = () => document.querySelector<HTMLElement>('[data-automation-sheet]');
  const dialogText = () => document.querySelector('[role="dialog"]')?.textContent ?? '';

  return {
    dom, React, root, calls, settle, render, click, fill, button, row, sheet, dialogText,
    /** The page as the catch-all paints it: once capabilities are known. */
    async renderPage(url?: string) {
      if (url) window.history.replaceState(null, '', url);
      resetCapabilitiesCacheForTests();
      await fetchCapabilities(true);
      await render(React.createElement(TriggersPage));
    },
    /** Opens a row's sheet, and checks it is that row's. */
    async open(name: string) {
      const line = row(name);
      await click(line);
      assert.equal(sheet()?.dataset.automationSheet, line?.dataset.automation, `the sheet of ${name}`);
    },
    async close() {
      await React.act(async () => root.unmount());
      // Radix tears its dialogs down on timers (focus return, presence): let
      // them run while jsdom and the globals they reach are still in place.
      for (let tick = 0; tick < 2; tick += 1) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      globalThis.fetch = original;
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
      }
      dom.window.close();
    },
  };
}
