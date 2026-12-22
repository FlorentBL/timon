/**
 * The overlay slot used to paint only inside `AppFrame` (`(main)` routes):
 * `/agents`, `/agents-grid`, `/chat`, `/multichat`, `/notifications`,
 * `/events` and `/projects` render their own chrome and never mounted it, so
 * an overlay plugin with no route filtering of its own (a mascot) never
 * showed there. `OverlayLayer`, mounted once on the root layout, fixes that;
 * `isOverlayGatedPath` keeps it off the surfaces nobody is signed into the
 * workspace on.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import React from 'react';
import { isOverlayGatedPath } from './ui-layout';
import { declareSlot, register, resetSlotsForTests } from './slots';

Object.defineProperty(globalThis, 'React', { value: React, configurable: true, writable: true });

for (const pathname of ['/agents', '/agents-grid', '/chat', '/multichat', '/notifications', '/events', '/projects', '/', '/kanban']) {
  test(`isOverlayGatedPath lets the workspace routes through (${pathname})`, () => {
    assert.equal(isOverlayGatedPath(pathname), false);
  });
}

for (const pathname of [
  '/login', '/login/', '/invite', '/invite/abc', '/setup', '/setup/team', '/onboarding', '/onboarding/llm',
  '/confirm-email', '/confirm-email/abc', '/verify-email', '/oauth', '/oauth/authorize',
  '/standalone', '/standalone/app_0123456789abcdef',
]) {
  test(`isOverlayGatedPath keeps the unauthenticated/standalone surfaces empty (${pathname})`, () => {
    assert.equal(isOverlayGatedPath(pathname), true);
  });
}

async function renderOverlayAt(t: test.TestContext, pathname: string): Promise<Document> {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: `http://localhost${pathname}`, pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['window', 'document', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT']) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === 'window' ? dom.window : key === 'IS_REACT_ACT_ENVIRONMENT' ? true : Reflect.get(dom.window, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const { createRoot } = await import('react-dom/client');
  const { PathnameContext } = await import('next/dist/shared/lib/hooks-client-context.shared-runtime');
  const { OverlayLayer } = await import('./ui-layout');
  const root = createRoot(dom.window.document.getElementById('root')!);
  t.after(async () => {
    await React.act(async () => { root.unmount(); });
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  await React.act(async () => {
    root.render(React.createElement(PathnameContext.Provider, { value: pathname }, React.createElement(OverlayLayer)));
  });
  return dom.window.document;
}

test('the overlay plugin renders on a non-(main) route', async (t) => {
  resetSlotsForTests();
  declareSlot('overlay', 'list');
  register({ slot: 'overlay', pluginId: 'mascot' }, () => React.createElement('div', { 'data-probe': '' }, 'suricate'));
  const doc = await renderOverlayAt(t, '/chat');
  assert.ok(doc.querySelector('[data-probe]'), 'the overlay slot paints outside AppFrame too');
});

test('the overlay plugin does not render on the login page', async (t) => {
  resetSlotsForTests();
  declareSlot('overlay', 'list');
  register({ slot: 'overlay', pluginId: 'mascot' }, () => React.createElement('div', { 'data-probe': '' }, 'suricate'));
  const doc = await renderOverlayAt(t, '/login');
  assert.ok(!doc.querySelector('[data-probe]'), 'the overlay slot stays empty while nobody is signed in');
});

test('the overlay plugin does not render on a standalone app window', async (t) => {
  resetSlotsForTests();
  declareSlot('overlay', 'list');
  register({ slot: 'overlay', pluginId: 'mascot' }, () => React.createElement('div', { 'data-probe': '' }, 'suricate'));
  const doc = await renderOverlayAt(t, '/standalone/app_0123456789abcdef');
  assert.ok(!doc.querySelector('[data-probe]'));
});

test('an empty overlay slot paints nothing, gated path or not', async (t) => {
  resetSlotsForTests();
  declareSlot('overlay', 'list');
  const doc = await renderOverlayAt(t, '/chat');
  assert.equal(doc.getElementById('root')!.innerHTML, '');
});

test('the root layout mounts the overlay layer exactly once, outside AppFrame', () => {
  const layoutSource = readFileSync(fileURLToPath(new URL('../../app/layout.tsx', import.meta.url)), 'utf8');
  const layoutMounts = layoutSource.match(/<OverlayLayer\s*\/>/g) ?? [];
  assert.equal(layoutMounts.length, 1, 'OverlayLayer is mounted exactly once on the root layout');

  const uiLayoutSource = readFileSync(fileURLToPath(new URL('./ui-layout.tsx', import.meta.url)), 'utf8');
  assert.doesNotMatch(
    uiLayoutSource.split('export function AppFrame')[1] ?? '',
    /SlotRegion name="overlay"/,
    'AppFrame no longer mounts the overlay region itself: a second mount would double-paint it',
  );
});
