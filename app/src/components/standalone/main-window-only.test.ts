/**
 * A standalone app's window shows its app alone: the computer-use banner, the
 * update preview and the openers of Timon's browser and terminal, all mounted
 * by the root layout, stay out of it. Timon's own windows keep them.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import React from 'react';

Object.defineProperty(globalThis, 'React', { value: React, configurable: true, writable: true });

async function renderAt(t: test.TestContext, pathname: string): Promise<Document> {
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
  const { MainWindowOnly } = await import('./main-window-only');
  const root = createRoot(dom.window.document.getElementById('root')!);
  t.after(async () => {
    await React.act(async () => { root.unmount(); });
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  await React.act(async () => {
    root.render(React.createElement(PathnameContext.Provider, { value: pathname },
      React.createElement(MainWindowOnly, null, React.createElement('p', { 'data-probe': '' }, 'Timon only'))));
  });
  return dom.window.document;
}

test("a standalone app's window mounts none of Timon's own surfaces", async (t) => {
  const doc = await renderAt(t, '/standalone/app_0123456789abcdef');
  assert.ok(!doc.querySelector('[data-probe]'));
});

test('a malformed standalone address is no main window either', async (t) => {
  const doc = await renderAt(t, '/standalone/not-an-app');
  assert.ok(!doc.querySelector('[data-probe]'));
});

for (const pathname of ['/chat', '/', '/standalone-notes']) {
  test(`Timon's own windows keep them (${pathname})`, async (t) => {
    const doc = await renderAt(t, pathname);
    assert.ok(doc.querySelector('[data-probe]'));
  });
}

test('the root layout puts the four surfaces behind the gate', () => {
  const source = readFileSync(fileURLToPath(new URL('../../app/layout.tsx', import.meta.url)), 'utf8');
  const gated = [...source.matchAll(/<MainWindowOnly>([\s\S]*?)<\/MainWindowOnly>/g)].map((m) => m[1]).join('\n');
  for (const name of ['ComputerUseIndicator', 'UpdatePreviewHost', 'BrowserOpener', 'TerminalOpener']) {
    assert.match(gated, new RegExp(`<${name} />`), `${name} sits behind MainWindowOnly`);
    const everywhere = source.match(new RegExp(`<${name} />`, 'g')) ?? [];
    assert.equal(everywhere.length, 1, `${name} is mounted once, behind the gate`);
  }
});
