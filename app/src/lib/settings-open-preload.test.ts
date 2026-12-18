/**
 * Opening Settings starts the download of its dialog with the navigation,
 * not once the new address has rendered; nothing downloads it before a gesture.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

test('the opening gesture starts the dialog download before the address changes', async (t) => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/chat?mission=m1', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'KeyboardEvent', 'MouseEvent', 'Event', 'CustomEvent', 'NodeFilter', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLButtonElement', 'DocumentFragment']) {
    const value = (dom.window as unknown as Record<string, unknown>)[key];
    install(key, key === 'window' ? dom.window : typeof value === 'function' && /^[a-z]/.test(key) ? value.bind(dom.window) : value);
  }
  install('self', dom.window);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { useSettingsNavigation } = await import('./settings-navigation');
  const { loadSettingsDialog } = await import('@/components/settings/settings-dialog-load');

  const pushes: Array<{ path: string; loading: boolean }> = [];
  const router = {
    bfcacheId: 'test', back() {}, forward() {}, refresh() {}, prefetch() {},
    push(path: string) { pushes.push({ path, loading: loadSettingsDialog.requested }); },
    replace() {},
  };
  let open: (() => void) | null = null;
  function Gear() {
    const nav = useSettingsNavigation();
    open = () => nav.open();
    return null;
  }
  const root = createRoot(document.getElementById('root')!);
  t.after(async () => {
    await React.act(async () => { root.unmount(); });
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });

  await React.act(async () => { root.render(React.createElement(AppRouterContext.Provider, { value: router as never }, React.createElement(Gear))); });
  assert.equal(loadSettingsDialog.requested, false, 'a page that shows the gear downloads nothing');
  await React.act(async () => { open!(); });
  assert.equal(pushes.length, 1);
  assert.match(pushes[0]!.path, /[?&]settings=/);
  assert.equal(pushes[0]!.loading, true, 'the download left before the navigation');
  // The host awaits this same load: it resolves to the dialog.
  const mod = await loadSettingsDialog();
  assert.equal(typeof mod.SettingsDialog, 'function');
});
