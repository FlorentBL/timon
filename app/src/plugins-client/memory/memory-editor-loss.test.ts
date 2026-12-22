/**
 * The project memory editor (`MarkdownEditor` in memory-page.tsx) must never
 * lose what the person typed, nor save over a file it could not read. Each
 * gesture runs the real component under jsdom, with no signed-in account and
 * a fetch the test controls:
 *  1. typing while the file is still being read;
 *  2. leaving the project less than 1.2 s after typing;
 *  3. typing then erasing back to the saved text;
 *  4. typing after the file could not be read.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

type Pending = { resolve: (body: string) => void };

async function mount(ctx: TestContext, opts: { slowFirstRead?: boolean; failRead?: boolean; holdPuts?: boolean } = {}) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/memory?project=sable', pretendToBeVisual: true });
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
  const puts: { url: string; body: string }[] = [];
  const held: Pending[] = [];
  /** With `holdPuts`, each save waits here until the test lets it land. */
  const heldPuts: (() => void)[] = [];
  let firstRead = true;
  const disk = new Map<string, string>([
    ['/api/ui/projects/sable/memory/instructions.md', 'Sable: initial'],
    ['/api/ui/projects/sable/memory/decisions.md', ''],
    ['/api/ui/projects/cannelle/memory/instructions.md', 'Cannelle: initial'],
    ['/api/ui/projects/cannelle/memory/decisions.md', ''],
  ]);
  install('fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.startsWith('/api/ui/projects/') && url.includes('/memory/')) {
      if (init?.method === 'PUT') {
        puts.push({ url, body: String(init.body) });
        const write = () => { disk.set(url, String(init.body)); return new Response('{}', { status: 200 }); };
        if (opts.holdPuts) return new Promise<Response>((resolve) => { heldPuts.push(() => resolve(write())); });
        return write();
      }
      const text = disk.get(url) ?? '';
      if (opts.failRead && url.endsWith('instructions.md')) return new Response('{"error":"busy"}', { status: 503 });
      if (opts.slowFirstRead && firstRead && url.endsWith('instructions.md')) {
        firstRead = false;
        return new Promise<Response>((resolve) => { held.push({ resolve: (body) => resolve(new Response(body, { status: 200 })) }); });
      }
      return new Response(text, { status: 200 });
    }
    if (url.startsWith('/api/ui/projects')) return json({ projects: [{ slug: 'sable', name: 'Sable' }, { slug: 'cannelle', name: 'Cannelle' }] });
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
  const root = createRoot(dom.window.document.getElementById('root')!);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  ctx.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  const flush = () => act(async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0)); });
  await act(() => {
    root.render(React.createElement(PathnameContext.Provider, { value: '/memory' },
      React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams('project=sable') as never },
        React.createElement(MemoryClient))));
  });
  await flush();
  const doc = dom.window.document;
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')?.set;
  const editor = () => doc.querySelector('textarea') as HTMLTextAreaElement | null;
  return {
    doc, puts, held, heldPuts, disk, flush,
    editor,
    type: async (value: string) => {
      const field = editor();
      await act(() => {
        setter?.call(field, value);
        field?.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
      await flush();
    },
    wait: (ms: number) => act(() => new Promise<void>((r) => { setTimeout(r, ms); })),
    pick: async (label: string) => {
      const button = Array.from(doc.querySelectorAll('aside button')).find((b) => b.textContent?.includes(label)) as HTMLElement | undefined;
      await act(() => { button?.click(); });
      await flush();
    },
    /** The status line beside each editor's title. */
    statusLines: () => Array.from(doc.querySelectorAll('section > div:first-child > span:nth-child(2)')) as HTMLElement[],
    status: () => Array.from(doc.querySelectorAll('section > div:first-child > span:nth-child(2)')).map((s) => s.textContent ?? '').join('|'),
  };
}

test('witness: typing then waiting saves the text once, 1.2 s later', async (t) => {
  const w = await mount(t);
  await w.type('Sable: initial + Indigo');
  await w.wait(600);
  assert.equal(w.puts.length, 0, 'nothing sent before the delay');
  await w.wait(1000);
  assert.deepEqual(w.puts.map((p) => p.body), ['Sable: initial + Indigo']);
});

test('text typed while the file is still being read is not overwritten by the read', async (t) => {
  const w = await mount(t, { slowFirstRead: true });
  assert.ok(w.editor(), 'the editor is on screen while its file is read');
  const accepted = !(w.editor()!.disabled || w.editor()!.readOnly);
  if (accepted) await w.type('Alex typed this first');
  w.held.shift()?.resolve('Sable: initial');
  await w.flush();
  await w.wait(1500);
  const kept = w.editor()!.value.includes('Alex typed this first') || w.puts.some((p) => p.body.includes('Alex typed this first'));
  assert.ok(!accepted || kept, `typed text lost: the field shows ${JSON.stringify(w.editor()!.value)} and no save carried it`);
  assert.equal(w.editor()!.readOnly, false, 'the editor accepts typing once its file is read');
});

test('leaving the project less than 1.2 s after typing does not lose the text', async (t) => {
  const w = await mount(t);
  assert.equal(w.editor()!.value, 'Sable: initial');
  await w.type('Sable: initial + a line from Prune');
  await w.wait(300);
  await w.pick('Cannelle');
  await w.wait(2000);
  await w.pick('Sable');
  await w.wait(300);
  const saved = w.puts.some((p) => p.body.includes('a line from Prune'));
  const shown = w.editor()!.value.includes('a line from Prune');
  assert.ok(saved || shown, `text lost on leaving: no save was sent (${w.puts.length} PUT) and the field shows ${JSON.stringify(w.editor()!.value)}`);
});

test('leaving while a save is in flight sends the next one only after it, and the last text wins', async (t) => {
  const w = await mount(t, { holdPuts: true });
  await w.type('Sable: first line from Alex');
  await w.wait(1400);
  assert.equal(w.puts.length, 1, 'the delayed save is in flight');
  await w.type('Sable: first line from Alex, then Mousse');
  await w.wait(100);
  await w.pick('Cannelle');
  assert.equal(w.puts.length, 1, 'the save sent on leaving waits for the one in flight');
  w.heldPuts.shift()?.();
  await w.flush();
  assert.equal(w.puts.length, 2, 'then it goes out');
  w.heldPuts.shift()?.();
  await w.flush();
  assert.equal(w.disk.get('/api/ui/projects/sable/memory/instructions.md'), 'Sable: first line from Alex, then Mousse');
});

test('erasing back to the saved text does not stay on "saving…"', async (t) => {
  const w = await mount(t);
  await w.type('Sable: initial!');
  await w.wait(100);
  assert.match(w.status(), /saving/i, `the status line is read (it says Saving while a change waits); it says ${JSON.stringify(w.status())}`);
  await w.type('Sable: initial');
  await w.wait(2000);
  assert.doesNotMatch(w.status(), /saving/i, `status still says ${JSON.stringify(w.status())} with nothing left to save`);
});

test('a failed read is never saved over the file as an empty text', async (t) => {
  const w = await mount(t, { failRead: true });
  const field = w.editor()!;
  const accepted = !(field.disabled || field.readOnly);
  if (accepted) await w.type('Mousse');
  await w.wait(1600);
  assert.ok(!w.puts.some((p) => p.url.endsWith('instructions.md')), `the file was overwritten after a failed read: ${JSON.stringify(w.puts)}`);
  assert.match(w.status(), /could not be read/, 'the failed read is said on screen');
});

test('a failed read is shown as an error, and Retry reads the file again', async (t) => {
  const opts = { failRead: true };
  const w = await mount(t, opts);
  const failed = w.statusLines().find((s) => /could not be read/.test(s.textContent ?? ''));
  assert.ok(failed, 'the failed read is said on screen');
  assert.ok(failed.classList.contains('text-destructive'), `the failure is in the error colour: ${failed.className}`);
  const retry = Array.from(w.doc.querySelectorAll('section button')).find((b) => b.textContent === 'Retry') as HTMLElement | undefined;
  assert.ok(retry, 'a Retry button is offered');
  opts.failRead = false;
  await w.flush();
  retry.click();
  await w.flush();
  assert.equal(w.editor()!.value, 'Sable: initial', 'the file is read again');
  assert.equal(w.editor()!.readOnly, false, 'and can be edited');
  assert.doesNotMatch(w.status(), /could not be read/);
  assert.equal(w.doc.querySelectorAll('section button').length, 0, 'Retry leaves once the file is read');
});
