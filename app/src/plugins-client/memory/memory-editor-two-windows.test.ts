/**
 * The same project memory file open in two windows. Each window is one
 * `MemoryClient` root, as the browser would hold one per tab; both talk to a
 * daemon stand-in that keeps the file and its version the way the real route
 * does (an `ETag` on read and write, `If-Match` honoured on write, 409 when it
 * no longer matches). The last save must never erase the other window's text
 * without a word.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

const FILE = '/api/ui/projects/sable/memory/instructions.md';

async function mountTwo(ctx: TestContext, opts: { versioned?: boolean } = {}) {
  const versioned = opts.versioned ?? true;
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="a"></div><div id="b"></div>', { url: 'http://localhost/memory?project=sable', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('self', dom.window);
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent', 'MutationObserver', 'getComputedStyle', 'DocumentFragment', 'CustomEvent', 'KeyboardEvent', 'FocusEvent', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    install(key, key === 'window' ? dom.window : Reflect.get(dom.window, key));
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const puts: { url: string; body: string; ifMatch: string | null; status: number }[] = [];
  const disk = new Map<string, { text: string; version: number }>([
    [FILE, { text: 'Sable: initial', version: 1 }],
    ['/api/ui/projects/sable/memory/decisions.md', { text: '', version: 1 }],
  ]);
  const etag = (v: number) => `"v${v}"`;
  install('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.startsWith('/api/ui/projects/') && url.includes('/memory/')) {
      const file = disk.get(url) ?? { text: '', version: 0 };
      const tag: Record<string, string> = versioned ? { etag: etag(file.version) } : {};
      if (init?.method === 'PUT') {
        const ifMatch = new Headers(init.headers).get('if-match');
        if (versioned && ifMatch !== null && ifMatch !== etag(file.version)) {
          puts.push({ url, body: String(init.body), ifMatch, status: 409 });
          return new Response(JSON.stringify({ error: 'memory file changed since it was read', code: 'memory_file_conflict' }), { status: 409, headers: { 'content-type': 'application/json', ...tag } });
        }
        const next = { text: String(init.body), version: file.version + 1 };
        disk.set(url, next);
        puts.push({ url, body: next.text, ifMatch, status: 200 });
        return new Response('{}', { status: 200, headers: versioned ? { etag: etag(next.version) } : {} });
      }
      return new Response(file.text, { status: 200, headers: tag });
    }
    if (url.startsWith('/api/ui/projects')) return json({ projects: [{ slug: 'sable', name: 'Sable' }] });
    if (url.startsWith('/api/ui/agents')) return json({ agents: [] });
    return json({});
  });
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale } = await import('@/lib/i18n');
  setLocale('en');
  const { SearchParamsContext, PathnameContext } = await import('next/dist/shared/lib/hooks-client-context.shared-runtime');
  const { MemoryClient } = await import('./memory-page');
  const doc = dom.window.document;
  const roots = (['a', 'b'] as const).map((id) => createRoot(doc.getElementById(id)!));
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  ctx.after(async () => {
    for (const root of roots) await act(() => root.unmount());
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  const flush = () => act(async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0)); });
  await act(() => {
    for (const root of roots) {
      root.render(React.createElement(PathnameContext.Provider, { value: '/memory' },
        React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams('project=sable') as never },
          React.createElement(MemoryClient))));
    }
  });
  await flush();
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')?.set;
  const windowOf = (id: 'a' | 'b') => {
    const host = doc.getElementById(id)!;
    const editor = () => host.querySelector('textarea') as HTMLTextAreaElement;
    return {
      editor,
      type: async (value: string) => {
        await act(() => {
          setter?.call(editor(), value);
          editor().dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        });
        await flush();
      },
      /** The status line of the first editor (instructions.md). */
      status: () => host.querySelector('section section > div:first-child > span:nth-child(2)')?.textContent ?? '',
      alert: () => host.querySelector('section section [role="alert"]')?.textContent ?? '',
      button: (label: RegExp) => Array.from(host.querySelectorAll('section section button')).find((b) => label.test(b.textContent ?? '')) as HTMLButtonElement | undefined,
      click: async (button: HTMLButtonElement | undefined) => {
        await act(() => { button?.click(); });
        await flush();
      },
    };
  };
  return {
    a: windowOf('a'), b: windowOf('b'), puts, disk, flush,
    wait: (ms: number) => act(() => new Promise<void>((r) => { setTimeout(r, ms); })),
  };
}

test('a stale save from the second window does not erase the first window\'s text', async (t) => {
  const w = await mountTwo(t);
  assert.equal(w.a.editor().value, 'Sable: initial');
  assert.equal(w.b.editor().value, 'Sable: initial');
  await w.a.type('Sable: initial + a line from Alex');
  await w.wait(1400);
  assert.equal(w.disk.get(FILE)?.text, 'Sable: initial + a line from Alex', 'window A saved');
  await w.b.type('Sable: initial + a line from Mousse');
  await w.wait(1400);
  assert.equal(w.disk.get(FILE)?.text, 'Sable: initial + a line from Alex', `window B's older read overwrote A's text: ${JSON.stringify(w.puts)}`);
  assert.equal(w.b.editor().value, 'Sable: initial + a line from Mousse', 'window B keeps what was typed there');
  assert.match(w.b.alert(), /changed elsewhere/i, `window B says the file changed elsewhere; it says ${JSON.stringify(w.b.alert())}`);
  assert.ok(w.b.button(/load the other version/i), 'window B offers to load the other version');
  assert.ok(w.b.button(/overwrite/i), 'window B offers to overwrite it');
});

test('after a refused save, typing more sends nothing until the person chooses', async (t) => {
  const w = await mountTwo(t);
  await w.a.type('Sable: Alex');
  await w.wait(1400);
  await w.b.type('Sable: Mousse');
  await w.wait(1400);
  const before = w.puts.length;
  await w.b.type('Sable: Mousse, then Prune');
  await w.wait(1600);
  assert.equal(w.puts.length, before, `no save goes out while the conflict is open: ${JSON.stringify(w.puts.slice(before))}`);
  assert.equal(w.disk.get(FILE)?.text, 'Sable: Alex');
  assert.equal(w.b.editor().value, 'Sable: Mousse, then Prune');
});

test('Overwrite writes this window\'s text over the other version', async (t) => {
  const w = await mountTwo(t);
  await w.a.type('Sable: Alex');
  await w.wait(1400);
  await w.b.type('Sable: Mousse');
  await w.wait(1400);
  await w.b.click(w.b.button(/overwrite/i));
  assert.equal(w.disk.get(FILE)?.text, 'Sable: Mousse');
  assert.equal(w.b.alert(), '', 'the conflict message leaves');
  assert.match(w.b.status(), /saved/i);
  // And the window goes on saving normally afterwards.
  await w.b.type('Sable: Mousse + Indigo');
  await w.wait(1400);
  assert.equal(w.disk.get(FILE)?.text, 'Sable: Mousse + Indigo');
});

test('Overwrite is refused again when a third save landed meanwhile', async (t) => {
  const w = await mountTwo(t);
  await w.a.type('Sable: Alex');
  await w.wait(1400);
  await w.b.type('Sable: Mousse');
  await w.wait(1400);
  await w.a.type('Sable: Alex + Cannelle');
  await w.wait(1400);
  await w.b.click(w.b.button(/overwrite/i));
  assert.equal(w.disk.get(FILE)?.text, 'Sable: Alex + Cannelle', 'the overwrite only replaces the version it was shown');
  assert.match(w.b.alert(), /changed elsewhere/i);
  assert.equal(w.b.editor().value, 'Sable: Mousse');
});

test('Load the other version shows the file as saved elsewhere', async (t) => {
  const w = await mountTwo(t);
  await w.a.type('Sable: Alex');
  await w.wait(1400);
  await w.b.type('Sable: Mousse');
  await w.wait(1400);
  const before = w.puts.length;
  await w.b.click(w.b.button(/load the other version/i));
  assert.equal(w.b.editor().value, 'Sable: Alex');
  assert.equal(w.b.alert(), '');
  await w.wait(1400);
  assert.equal(w.puts.length, before, 'loading saves nothing');
  // From there, the window saves over the version it now holds.
  await w.b.type('Sable: Alex + Sable');
  await w.wait(1400);
  assert.equal(w.disk.get(FILE)?.text, 'Sable: Alex + Sable');
});

test('a daemon that sends no version keeps today\'s behaviour: no version sent, last save wins', async (t) => {
  const w = await mountTwo(t, { versioned: false });
  await w.a.type('Sable: Alex');
  await w.wait(1400);
  await w.b.type('Sable: Mousse');
  await w.wait(1400);
  assert.deepEqual(w.puts.map((p) => p.ifMatch), [null, null]);
  assert.equal(w.disk.get(FILE)?.text, 'Sable: Mousse');
  assert.equal(w.b.alert(), '');
});
