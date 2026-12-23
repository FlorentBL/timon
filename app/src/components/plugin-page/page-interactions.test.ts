/**
 * What answers a click on a plugin's page: its declared settings, the way to
 * uninstall it and the app it offers to install. Components are imported once
 * the DOM is there: Radix decides at load time whether layout effects run.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { createElement } from 'react';

(globalThis as { React?: typeof React }).React = React;

type Call = { url: string; method: string; body: unknown };

/** The page of `acme-mail`, its daemon answered by `answers` (by path). */
async function mount(t: test.TestContext, query: string, answers: Record<string, unknown>) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/plugins', pretendToBeVisual: true });
  Object.defineProperty(dom.window, 'matchMedia', {
    value: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }), configurable: true,
  });
  const calls: Call[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url === '/api/ui/auth/me') return Response.json({ user: { id: 'viewer', is_superadmin: true } });
    return url in answers ? Response.json(answers[url]) : new Response('{}', { status: 404 });
  };
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const elementClasses = Object.getOwnPropertyNames(dom.window).filter((key) => /^(HTML|SVG)\w*Element$/.test(key));
  for (const key of [...elementClasses, 'window', 'self', 'document', 'navigator', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'PointerEvent', 'CustomEvent', 'NodeFilter', 'MutationObserver', 'ResizeObserver', 'DocumentFragment', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'IS_REACT_ACT_ENVIRONMENT', 'fetch']) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === 'fetch' ? fetch : key === 'window' || key === 'self' ? dom.window : key === 'IS_REACT_ACT_ENVIRONMENT' ? true : Reflect.get(dom.window, key);
    Object.defineProperty(globalThis, key, { value: value ?? class {}, configurable: true, writable: true });
  }

  const { createRoot } = await import('react-dom/client');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { PathnameContext, SearchParamsContext } = await import('next/dist/shared/lib/hooks-client-context.shared-runtime');
  const { PluginsAreaProvider } = await import('@/components/plugins-area/area-data');
  const { PluginScreen } = await import('@/components/plugins-area/screens/plugin-screen');
  const { installedPlugin } = await import('@/components/marketplace/marketplace-fixture');
  const { setLocale } = await import('@/lib/i18n');
  const { pluginViews } = await import('@/lib/plugin-view');

  const installed = [{
    ...installedPlugin('acme-mail', '1.0.0'), kind: ['page'], slots: ['page'], route: '/mail',
    settings: [{ key: 'folder', type: 'string', label: 'Folder. Where to look.' }, { key: 'token', type: 'secret', label: 'API token' }],
  }];
  const views = pluginViews(installed, []);
  const area = {
    installed, views, cards: views.map((v) => v.card), catalogOn: false,
    catalog: { items: [], status: null, error: null, loading: false },
    retryCatalog: () => {}, canInstall: true, fixed: false, busy: null, failure: null,
    toggle: () => {}, install: () => {}, update: () => {}, staging: null, reload: async () => {},
  };
  const router = { push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} } as never;

  const root = createRoot(dom.window.document.getElementById('root')!);
  const settle = async (fn: () => unknown = () => {}) => {
    await React.act(async () => { await fn(); });
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  t.after(async () => {
    await React.act(async () => root.unmount());
    await new Promise((resolve) => setTimeout(resolve, 20));
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  setLocale('en');
  await settle(() => root.render(
    createElement(AppRouterContext.Provider, { value: router },
      createElement(PathnameContext.Provider, { value: '/plugins/catalog/acme-mail' },
        createElement(SearchParamsContext.Provider, { value: new URLSearchParams(query) },
          createElement(PluginsAreaProvider, { value: area }, createElement(PluginScreen, { id: 'acme-mail' })))))));
  const doc = dom.window.document;
  const button = (label: string) => Array.from(doc.querySelectorAll('button')).find((b) => b.textContent === label) ?? null;
  return { doc, settle, button, calls };
}

const SETTINGS = '/api/ui/plugins/acme-mail/settings';

test('settings are rows: the value shown, no field until "Change", a secret never read back', async (t) => {
  const { doc, settle, calls } = await mount(t, 'tab=settings', {
    [SETTINGS]: {
      settings: [
        { key: 'folder', type: 'string', label: 'Folder. Where to look.', value: 'inbox', configured: true },
        { key: 'token', type: 'secret', label: 'API token', value: '', configured: true },
      ],
    },
  });
  const tab = doc.querySelector('[data-testid="page-tab-settings"]')!;
  assert.match(tab.querySelector('[data-setting="folder"]')!.textContent!, /Folderinbox/);
  assert.match(tab.querySelector('[data-setting="token"]')!.textContent!, /API tokenSet/);
  assert.equal(tab.querySelector('input'), null);

  await settle(() => (tab.querySelector('[aria-label="Change Folder"]') as HTMLButtonElement).click());
  const form = doc.querySelector('[role="dialog"] form')!;
  assert.equal(form.querySelector('input')!.value, 'inbox');
  await settle(() => form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })));
  assert.deepEqual(calls.find((call) => call.method === 'PUT'), { url: SETTINGS, method: 'PUT', body: { key: 'folder', value: 'inbox' } });
});

test('uninstalling asks the daemon what would go, and confirms in its words', async (t) => {
  const { doc, settle, button, calls } = await mount(t, 'tab=settings', {
    '/api/ui/plugin-uninstall/preview': { id: 'acme-mail', pkg: '@acme/mail', label: 'Mail', children: [], dataKept: true },
  });
  await settle(() => button('Uninstall')!.click());
  const dialog = doc.querySelector('[role="dialog"]')!;
  const { t: words } = await import('@/lib/i18n');
  assert.ok(dialog.textContent!.includes(words('pluginsPage.uninstall.title', { name: 'Mail' })));
  assert.ok(dialog.textContent!.includes(words('pluginsPage.uninstall.kept')));
  assert.equal(calls.some((call) => call.url === '/api/ui/plugin-uninstall'), false, 'nothing goes before the confirmation');
});

test('"Install as an app" opens from the settings, and Escape closes it', async (t) => {
  const { doc, settle, button } = await mount(t, 'tab=settings', {
    '/api/ui/standalone-apps': { eligible: [{ pluginId: 'acme-mail', label: 'Mail', defaultName: 'Acme Mail', icon: 'data:image/svg+xml;base64,PHN2Zy8+' }], apps: [] },
  });
  assert.ok(doc.querySelector('[data-standalone-row="offer"]'));
  await settle(() => button('Install as an app')!.click());
  assert.ok(doc.querySelector('[role="dialog"] [data-standalone-install]'));
  await settle(() => doc.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  assert.equal(doc.querySelector('[role="dialog"]'), null);
});
