/**
 * The navigation pilot graft of Settings › Access & network › Browser: off by
 * default, the daemon's list as the shared ModelPicker's filter, a pick
 * written as the body the daemon expects, the provider named before anything
 * is sent to it, a choice that survives a reload, and a refusal that keeps
 * the stored choice.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { BackendCatalog, CatalogBackend } from '@/lib/backends';
import { waitUntil } from '@/lib/test-wait';

// The daemon labels a model by its slug; the status line must use the picker's name.
const VIEW_BACKENDS = [
  { id: 'claude', label: 'Claude', models: [{ slug: 'haiku', label: 'haiku', tier: 'small' }, { slug: 'opus', label: 'opus' }] },
];

const CATALOG: BackendCatalog = {
  defaultBackend: 'claude',
  backends: [
    { id: 'claude', label: 'Claude', vendor: 'Anthropic', defaultModel: 'opus', models: [{ slug: 'opus', label: 'Opus' }, { slug: 'haiku', label: 'Haiku' }, { slug: 'fresh', label: 'Fresh' }] },
    { id: 'faraway', label: 'Far away', vendor: 'Far away', defaultModel: 'm', models: [{ slug: 'm', label: 'M' }] },
  ],
};

test('the pilot graft is off by default, picks through the ModelPicker and keeps its choice across a reload', async (suite) => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/settings', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'NodeFilter',
    'MutationObserver', 'CustomEvent', 'Event', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'FocusEvent', 'DocumentFragment']) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
  install('requestAnimationFrame', dom.window.requestAnimationFrame.bind(dom.window));
  install('cancelAnimationFrame', dom.window.cancelAnimationFrame.bind(dom.window));
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale, getLocale } = await import('@/lib/i18n');
  const previousLocale = getLocale();
  setLocale('en');
  const { invalidateBackendCatalog } = await import('@/lib/backends');
  const { resetModelFavoritesForTest } = await import('@/hooks/use-model-favorites');
  invalidateBackendCatalog();
  resetModelFavoritesForTest();
  const { BrowserPilotSettings } = await import('./pilot-model-settings');
  const originalFetch = globalThis.fetch;

  // The daemon's side, held across mounts: what a reload reads back.
  let stored: unknown = 'off';
  const posts: unknown[] = [];
  let refuse = false;
  let getStatus = 200;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/api/ui/backends/catalog')) return Response.json(CATALOG);
    if (url.endsWith('/api/ui/prefs/model-favorites')) return Response.json({ favorites: [] });
    if (url !== '/api/ui/native-browser/pilot-model') throw new Error(`unexpected fetch ${url}`);
    if (init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { value: unknown };
      posts.push(body.value);
      if (refuse) return Response.json({ error: 'Choose an available browser model, inherit or off.', code: 'invalid_request' }, { status: 400 });
      stored = body.value;
    }
    return Response.json({ value: stored, backends: VIEW_BACKENDS }, { status: init?.method === 'POST' ? 200 : getStatus });
  };
  let root = createRoot(document.getElementById('root')!);
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const option = (id: string) => document.querySelector<HTMLButtonElement>(`[data-choice="browser-pilot"] [data-option="${id}"]`);
  const pressed = () => document.querySelector<HTMLButtonElement>('[data-choice="browser-pilot"] [aria-pressed="true"]')?.dataset.option;
  const chip = () => document.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]');
  const rows = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[data-picker-row]'));
  const row = (text: string) => rows().find((el) => el.textContent?.includes(text));
  const status = () => document.querySelector('[data-browser-pilot] [role="status"]')?.textContent ?? '';
  const settle = () => React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const click = async (el: Element | null | undefined) => {
    assert.ok(el, 'element to click');
    await React.act(async () => { (el as HTMLElement).click(); });
    await settle();
  };
  const mount = async () => {
    root = createRoot(document.getElementById('root')!);
    await React.act(async () => root.render(React.createElement(BrowserPilotSettings)));
    await until(() => !!option('off'), 'the setting to load');
  };

  try {
    await suite.test('off by default, scoped to links and tabs, no picker', async () => {
      await mount();
      assert.equal(pressed(), 'off');
      assert.ok(!chip());
      const section = document.querySelector('[data-browser-pilot]')!;
      assert.equal(section.getAttribute('aria-label'), 'Navigation pilot');
      assert.equal(document.querySelector('[data-choice="browser-pilot"]')?.getAttribute('aria-label'), 'Navigation pilot');
      assert.match(section.textContent!, /Links and tabs only/);
      assert.match(status(), /Your agent chooses every link itself/);
      assert.doesNotMatch(section.textContent!, /Default:/, 'the default line waits for a change');
    });

    await suite.test('the mission account names no other provider and falls back to the agent', async () => {
      await click(option('inherit'));
      assert.deepEqual(posts, ['inherit']);
      assert.equal(pressed(), 'inherit');
      assert.match(status(), /mission's own account.*your agent chooses/);
      assert.match(document.body.textContent!, /Default: Off/);
    });

    await suite.test('"Other model" opens the picker on the daemon\'s list and warns before any pick', async () => {
      await click(option('model'));
      assert.equal(posts.length, 1, 'nothing is written before a pick');
      await until(() => rows().length > 0, 'the picker to open on the catalogue');
      assert.ok(row('Haiku'));
      assert.ok(!row('Fresh'), 'a model the daemon does not list is left out');
      assert.ok(!document.querySelector('nav button[aria-label="Far away"]'), 'a backend the daemon does not offer is not in the rail');
      assert.match(status(), /target and the link and tab labels will be sent to its provider/);
    });

    await suite.test('a pick writes the exact pair and names the provider that receives the labels', async () => {
      await click(row('Haiku'));
      assert.deepEqual(posts.at(-1), { backend: 'claude', model: 'haiku' });
      await until(() => !document.querySelector('[role="dialog"]'), 'the popover to close');
      assert.equal(pressed(), 'model');
      assert.match(chip()!.textContent!, /Haiku/);
      assert.match(status(), /sent to Claude \(Haiku\).*your agent chooses/);
    });

    await suite.test('the choice survives a reload', async () => {
      await React.act(async () => root.unmount());
      await mount();
      assert.equal(pressed(), 'model');
      assert.match(chip()!.textContent!, /Haiku/);
      assert.deepEqual(stored, { backend: 'claude', model: 'haiku' });
    });

    await suite.test('a refusal keeps the stored choice', async () => {
      refuse = true;
      await click(option('off'));
      await until(() => pressed() === 'model', 'the choice to come back');
      refuse = false;
      await click(option('off'));
      assert.equal(pressed(), 'off');
      assert.equal(stored, 'off');
      assert.ok(!chip());
    });

    await suite.test('closing the picker without a pick goes back to what is stored', async () => {
      const before = posts.length;
      await click(option('model'));
      await until(() => !!document.querySelector('[role="dialog"]'), 'the popover');
      await React.act(async () => {
        document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      await until(() => pressed() === 'off', 'the choice to go back');
      assert.equal(posts.length, before);
    });

    await suite.test('the French copy says the same', async () => {
      await import('@/lib/i18n-test-locales');
      setLocale('fr');
      await React.act(async () => root.unmount());
      await mount();
      assert.equal(option('inherit')?.textContent, 'Compte de la mission');
      assert.match(document.body.textContent!, /Liens et onglets uniquement/);
      setLocale('en');
    });

    await suite.test('without an account behind the request, nothing is painted', async () => {
      await React.act(async () => root.unmount());
      getStatus = 403;
      const again = createRoot(document.getElementById('root')!);
      await React.act(async () => again.render(React.createElement(BrowserPilotSettings)));
      await settle();
      assert.equal(document.getElementById('root')!.textContent, '');
      await React.act(async () => again.unmount());
    });
  } finally {
    globalThis.fetch = originalFetch;
    setLocale(previousLocale);
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

// After the DOM test: the module loads react-dom, which must first see a document.
test('the filter keeps only the models the daemon lists', async () => {
  const { pilotModelFilter, pilotMode } = await import('./pilot-model-settings');
  const filter = pilotModelFilter(VIEW_BACKENDS);
  const [claude, faraway] = CATALOG.backends as [CatalogBackend, CatalogBackend];
  assert.equal(filter(claude, claude.models[1]!), true);
  assert.equal(filter(claude, claude.models[2]!), false, 'a model the daemon does not list');
  assert.equal(filter(faraway, faraway.models[0]!), false, 'a backend the daemon does not offer');
  assert.equal(pilotMode('off'), 'off');
  assert.equal(pilotMode('inherit'), 'inherit');
  assert.equal(pilotMode({ backend: 'claude', model: 'haiku' }), 'model');
});

test('a stored model the daemon no longer offers hands the choice back to the agent', async () => {
  const { pilotStatus } = await import('./pilot-model-settings');
  assert.match(pilotStatus({ backend: 'gone', model: 'old' }, VIEW_BACKENDS, false), /old is no longer available: your agent chooses/);
});
