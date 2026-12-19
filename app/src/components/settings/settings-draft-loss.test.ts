/**
 * Settings: saving one row must not wipe what was typed, and not yet saved, in
 * another row. Real `SettingsDialog`, jsdom, a fetch the test answers.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

type Row = { key: string; type: 'bool' | 'string'; value: boolean | string };

async function mount(ctx: TestContext) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/?settings=system/diagnostics', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('self', dom.window);
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'MutationObserver', 'getComputedStyle', 'DocumentFragment', 'CustomEvent', 'KeyboardEvent', 'FocusEvent', 'NodeFilter', 'ShadowRoot', 'requestAnimationFrame', 'cancelAnimationFrame', 'history', 'location']) {
    const value = Reflect.get(dom.window, key);
    install(key, key === 'window' ? dom.window : typeof value === 'function' && /^[a-z]/.test(key) ? (value as (...a: unknown[]) => unknown).bind(dom.window) : value);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const rows: Row[] = [
    { key: 'TIMON_ALPHA_LABEL', type: 'string', value: 'Sable' },
    { key: 'TIMON_BETA_SWITCH', type: 'bool', value: false },
  ];
  const puts: { key: string; value: unknown }[] = [];
  const shaped = () => rows.map((r) => ({
    key: r.key, type: r.type, group: 'Zz bench', label: r.key, description: null, unit: null, advanced: false,
    value: r.value, default: r.type === 'bool' ? false : 'Sable', source: 'db', overridden: false, owner: null,
  }));
  install('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.startsWith('/api/ui/settings')) {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { key: string; value: string | null };
        puts.push(body);
        const row = rows.find((r) => r.key === body.key)!;
        row.value = row.type === 'bool' ? body.value === 'true' : String(body.value);
        return json({ ok: true });
      }
      return json({ settings: shaped(), resourceMemory: null });
    }
    if (url.startsWith('/api/ui/capabilities')) return json({ edition: 'community', profile: 'full', capabilities: [], modules: [], ui: { hidden: [], home: '/' }, kernel: true, developer: { unsignedPlugins: false } });
    if (url.startsWith('/api/ui/plugins')) return json({ plugins: [] });
    if (url.startsWith('/api/ui/auth/me')) return json({ error: 'no' }, 401);
    return json({});
  });
  class NoEvents { addEventListener() {} removeEventListener() {} close() {} }
  install('EventSource', NoEvents);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale } = await import('@/lib/i18n');
  setLocale('en');
  const { SearchParamsContext, PathnameContext } = await import('next/dist/shared/lib/hooks-client-context.shared-runtime');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const router = { push() {}, replace() {}, prefetch() {}, back() {}, forward() {}, refresh() {}, hmrRefresh() {} };
  const { SettingsDialog } = await import('./settings-dialog');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  ctx.after(async () => {
    await act(() => root.unmount());
    await new Promise((r) => setTimeout(r, 20));
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  const flush = () => act(async () => { for (let i = 0; i < 12; i += 1) await new Promise((r) => setTimeout(r, 0)); });
  await act(() => {
    root.render(React.createElement(AppRouterContext.Provider, { value: router as never },
      React.createElement(PathnameContext.Provider, { value: '/' },
        React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams('settings=system/diagnostics') as never },
          React.createElement(SettingsDialog)))));
  });
  await flush();
  await flush();
  const doc = dom.window.document;
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')?.set;
  return {
    doc, puts, flush,
    field: () => doc.querySelector('input[aria-label="TIMON_ALPHA_LABEL"]') as HTMLInputElement | null,
    toggle: () => doc.querySelector('button[role="switch"][aria-label="TIMON_BETA_SWITCH"]') as HTMLButtonElement | null,
    type: async (field: HTMLInputElement | null, value: string) => {
      await act(() => {
        setter?.call(field, value);
        field?.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
      await flush();
    },
    click: async (el: HTMLElement | null) => { await act(() => { el?.click(); }); await flush(); },
  };
}

test('saving one row keeps what was typed and not yet saved in another row', async (t) => {
  const w = await mount(t);
  assert.ok(w.field(), 'the text row is on screen');
  assert.ok(w.toggle(), 'the switch row is on screen');
  await w.type(w.field(), 'Cannelle');
  assert.equal(w.field()!.value, 'Cannelle', 'the draft shows in the field');
  await w.click(w.toggle());
  await w.flush();
  assert.deepEqual(w.puts, [{ key: 'TIMON_BETA_SWITCH', value: 'true' }], 'only the switch was saved');
  assert.equal(w.field()!.value, 'Cannelle', `the unsaved draft of the other row was wiped: it shows ${JSON.stringify(w.field()!.value)}`);
});

test('saving a text row shows the saved value and leaves no draft behind', async (t) => {
  const w = await mount(t);
  await w.type(w.field(), 'Indigo');
  const saveButton = Array.from(w.doc.querySelectorAll('button')).find((b) => b.textContent === 'Save') as HTMLButtonElement | undefined;
  assert.ok(saveButton, 'a dirty row offers its Save button');
  await w.click(saveButton);
  await w.flush();
  assert.deepEqual(w.puts, [{ key: 'TIMON_ALPHA_LABEL', value: 'Indigo' }]);
  assert.equal(w.field()!.value, 'Indigo');
  assert.ok(!Array.from(w.doc.querySelectorAll('button')).some((b) => b.textContent === 'Save'), 'the saved row is no longer dirty');
});
