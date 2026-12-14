/**
 * The style of the Agents canvas: Constellation and the three arrangements in
 * the product, a menu only once a plugin adds another style, and a remembered
 * choice that names a style no longer there landing on Constellation.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { agentsViews, resolveAgentsView } from '@/lib/agents-views';
import '@/lib/i18n-test-locales';
import { declareLayoutSlots } from '@/lib/plugin-host/client-plugin-host';
import { clientContext } from '@/lib/plugin-host/loader';
import { AGENTS_CANVAS_STYLE_SLOT, resetSlotsForTests, slotEntries } from '@/lib/plugin-host/slots';
import { mountBundledClients } from '@/plugins-client/mount';

/** The styles Timon shipped before Constellation was kept alone. */
const REMOVED = ['islands', 'territories', 'orbits', 'shapes'];

function product(): void {
  resetSlotsForTests();
  declareLayoutSlots();
  mountBundledClients(null);
}

async function mount(ctx: TestContext, owner: string | null) {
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
  // The owner of the choice is the account `/api/ui/auth/me` names.
  install('fetch', async () => new Response(JSON.stringify({ user: owner ? { id: owner } : null }), { headers: { 'content-type': 'application/json' } }));
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale } = await import('@/lib/i18n');
  setLocale('en');
  const { canvasStyleStorageKey, useCanvasStyleChoice } = await import('./canvas-style-choice');
  const { CanvasStyleMenu } = await import('./canvas-style-menu');
  const picked: { selectStyle: (key: string) => void } = { selectStyle: () => {} };
  function Canvas() {
    const { styles, selected, entry, selectStyle } = useCanvasStyleChoice();
    picked.selectStyle = selectStyle;
    return React.createElement('div', { 'data-style': selected?.key ?? '', 'data-plugin': entry?.pluginId ?? '' },
      selected && React.createElement(CanvasStyleMenu, { styles, active: selected, select: selectStyle }));
  }
  const host = dom.window.document.getElementById('root')!;
  const root = createRoot(host);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  ctx.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  const storage = dom.window.localStorage;
  return {
    act,
    storage,
    storageKey: owner ? canvasStyleStorageKey(owner) : '',
    render: () => act(() => { root.render(React.createElement(Canvas)); }),
    // The account answers after the first paint: let the read and its render settle.
    settle: () => act(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); })),
    select: (key: string) => act(() => { picked.selectStyle(key); }),
    style: () => host.firstElementChild?.getAttribute('data-style'),
    plugin: () => host.firstElementChild?.getAttribute('data-plugin'),
    menu: () => host.querySelector('button[aria-label="Canvas style"]'),
  };
}

test('the product holds Constellation as the slot\'s fallback, and the three arrangements beside it', () => {
  product();
  const entries = slotEntries(AGENTS_CANVAS_STYLE_SLOT);
  assert.deepEqual(entries.map((entry) => [entry.key, entry.pluginId, !!entry.fallback]).sort((a, b) => Number(b[2]) - Number(a[2])), [
    ['constellation', '@timon/agents', true],
    ['circle', '@timon/agents', false],
    ['line', '@timon/agents', false],
    ['orgchart', '@timon/agents', false],
  ]);
  const styles = agentsViews(entries);
  assert.deepEqual(styles.map((style) => [style.key, style.label]), [
    ['constellation', 'Constellation'], ['circle', 'Circle'], ['line', 'Line'], ['orgchart', 'Org chart'],
  ]);
  assert.equal(resolveAgentsView(styles, null)?.key, 'constellation');
  for (const key of REMOVED) assert.equal(resolveAgentsView(styles, key)?.key, 'constellation', key);
});

test('a remembered style that no longer exists lands on Constellation, and one style paints no menu', async (t) => {
  product();
  for (const key of REMOVED) {
    await t.test(key, async (sub) => {
      const page = await mount(sub, 'u1');
      page.storage.setItem(page.storageKey, key);
      await page.render();
      await page.settle();
      assert.equal(page.style(), 'constellation');
      assert.equal(page.plugin(), '@timon/agents');
      assert.equal(page.menu(), null, 'no choice to offer');
    });
  }
});

test('the menu comes back with a plugin\'s style, remembers it, and leaves with it', async (t) => {
  product();
  const page = await mount(t, 'u1');
  await page.render();
  await page.settle();
  // Four styles, but the three arrangements have their buttons beside the wheel: no menu for the reporting graph alone.
  assert.equal(page.menu(), null);

  const ctx = clientContext('acme-rows', [AGENTS_CANVAS_STYLE_SLOT]);
  let leave = () => {};
  await page.act(() => { leave = ctx.slots.register({ slot: AGENTS_CANVAS_STYLE_SLOT, key: 'rows', view: { label: 'Rows', order: 100 } }, () => null); });
  assert.ok(page.menu(), 'two styles: a choice to offer');
  assert.equal(page.style(), 'constellation', 'the product\'s style stays the default');

  await page.select('rows');
  assert.equal(page.style(), 'rows');
  assert.equal(page.plugin(), 'acme-rows');
  assert.equal(page.storage.getItem(page.storageKey), 'rows');

  await page.act(() => leave());
  assert.equal(page.style(), 'constellation', 'its style gone, the canvas falls back');
  assert.equal(page.menu(), null);
  // Kept: the plugin's style is the one on screen again once it is back.
  assert.equal(page.storage.getItem(page.storageKey), 'rows');
});

test('a remembered plugin style is on screen as soon as its plugin loads, even after the page', async (t) => {
  product();
  const page = await mount(t, 'u1');
  page.storage.setItem(page.storageKey, 'rows');
  await page.render();
  await page.settle();
  assert.equal(page.style(), 'constellation', 'until the plugin is there');
  const ctx = clientContext('acme-rows', [AGENTS_CANVAS_STYLE_SLOT]);
  await page.act(() => { ctx.slots.register({ slot: AGENTS_CANVAS_STYLE_SLOT, key: 'rows', view: { label: 'Rows' } }, () => null); });
  assert.equal(page.style(), 'rows');
  assert.equal(page.storage.getItem(page.storageKey), 'rows');
});

test('without an account nothing is read nor written, and the canvas still has its style', async (t) => {
  product();
  const page = await mount(t, null);
  page.storage.setItem('timon:agents-canvas-style:u1', 'rows');
  await page.render();
  await page.settle();
  assert.equal(page.style(), 'constellation');
  assert.equal(page.storage.length, 1);
});
