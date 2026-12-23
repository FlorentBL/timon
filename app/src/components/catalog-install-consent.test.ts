/**
 * The consent sheet of a catalog UPDATE, driven from the button that opens it:
 * it says who publishes the plugin and how far Timon vouches for them, names
 * permissions in words, and gives the keyboard back when it closes.
 */
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import test from 'node:test';
import React, { createElement, useState } from 'react';

(globalThis as { React?: typeof React }).React = React;

const PREPARED = {
  id: 'acme-notes', from: '1.0.0', to: '1.1.0',
  diff: {
    added: { permissions: ['http:public', 'missions:read'], hosts: [], binaries: [], secrets: [], slots: [], publicRoutes: [], webhooks: [] },
    removed: { permissions: [], hosts: [], binaries: [], secrets: [], slots: [], publicRoutes: [], webhooks: [] },
    requiresConsent: true,
  },
  preview: {
    token: 'a'.repeat(48), origin: 'catalog', format: 'archive', pkg: '@acme/notes', version: '1.1.0', id: 'acme-notes',
    label: 'Acme notes', description: null, author: 'Acme', kind: ['widget'], permissions: ['http:public', 'missions:read'],
    slots: [], route: null, declares: {}, modifies: [], contains: [], settings: [], webhooks: [], licenseRequired: false,
    provider: null, icon: null, cover: null, signature: { state: 'signed', keyId: 'timon-marketplace-test' }, manifestError: null,
    installed: { version: '1.0.0' }, installable: true, blocked: null,
  },
  standing: { publisher: 'acme', trust: 'verified', sensitive: ['http:public'] },
};

/** The update button in the app's main area, its sheet open. */
async function mount(t: test.TestContext) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/plugins', pretendToBeVisual: true });
  const fetch = async (url: string) => (url.endsWith('/prepare') ? Response.json(PREPARED) : new Response('{}', { status: 404 }));
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const elementClasses = Object.getOwnPropertyNames(dom.window).filter((key) => /^(HTML|SVG)\w*Element$/.test(key));
  for (const key of [...elementClasses, 'window', 'self', 'document', 'navigator', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'CustomEvent', 'NodeFilter', 'MutationObserver', 'DocumentFragment', 'getComputedStyle', 'ResizeObserver', 'AsyncLocalStorage', 'IS_REACT_ACT_ENVIRONMENT', 'fetch']) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === 'fetch' ? fetch
      : key === 'window' || key === 'self' ? dom.window
        : key === 'IS_REACT_ACT_ENVIRONMENT' ? true
          : key === 'AsyncLocalStorage' ? AsyncLocalStorage
            : Reflect.get(dom.window, key) ?? class { observe() {} unobserve() {} disconnect() {} };
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }

  const { createRoot } = await import('react-dom/client');
  const { useCatalogInstall } = await import('./catalog-install');
  const { setLocale } = await import('@/lib/i18n');

  let removeButton = () => {};
  function Screen() {
    const { startUpdate, dialog } = useCatalogInstall();
    const [shown, setShown] = useState(true);
    removeButton = () => setShown(false);
    return createElement('main', null,
      shown ? createElement('button', { type: 'button', onClick: () => void startUpdate('acme-notes') }, 'Update') : null,
      dialog);
  }

  const doc = dom.window.document;
  const root = createRoot(doc.getElementById('root')!);
  // Radix hands focus over on a timer.
  const settle = async (fn: () => unknown = () => {}) => {
    await React.act(async () => { await fn(); });
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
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
  await settle(() => root.render(createElement(Screen)));
  const button = doc.querySelector('button')!;
  await settle(() => { button.focus(); button.click(); });
  const escape = () => settle(() => doc.activeElement!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  return { doc, button, settle, escape, removeButton: () => removeButton() };
}

test('the sheet of an update follows the publisher\'s standing', async (t) => {
  const { doc } = await mount(t);
  const dialog = doc.querySelector('[role="dialog"]')!;
  assert.match(dialog.textContent!, /Published by acme/);
  assert.equal(dialog.querySelector('[data-testid="catalog-publisher"] [data-trust]')?.textContent, 'Verified');
  assert.match(dialog.textContent!, /A person reviewed this plugin before it entered the catalog, but Timon does not guarantee what it does/);
  assert.ok(!/not made, reviewed or guaranteed/.test(dialog.textContent!), 'not the sentence of an unknown third party');
});

test('the sheet of an update names permissions in words, its notice included', async (t) => {
  const { doc } = await mount(t);
  const text = doc.querySelector('[role="dialog"]')!.textContent!;
  assert.match(text, /asks for more than what was granted: Open pages anyone can reach, without signing in; Start, read or steer agent missions\./);
  assert.match(text, /Open pages anyone can reach, without signing in\(sensitive\)/);
  assert.ok(!/http:public|missions:read/.test(text), 'no raw permission id');
});

test('closing the sheet with the keyboard goes back to the button that opened it', async (t) => {
  const { doc, button, escape } = await mount(t);
  await escape();
  assert.ok(!doc.querySelector('[role="dialog"]'));
  assert.ok(doc.activeElement === button);
});

test('with that button gone, closing the sheet lands on the page', async (t) => {
  const { doc, settle, escape, removeButton } = await mount(t);
  await settle(removeButton);
  await escape();
  assert.ok(doc.activeElement === doc.querySelector('main'));
});
