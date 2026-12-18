/**
 * The memory dashboard's latest curation passes: the page asks the daemon
 * for the passes already summed up, and still sums the lines itself when an
 * older daemon sends them instead. Real `MemoryClient`, jsdom, a fetch the
 * test answers.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

type Line = { id: number; ts: number; run_id: string; project: string | null; action: string };

async function mount(ctx: TestContext, answer: (url: string) => unknown) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/memory', pretendToBeVisual: true });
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
  const asked: string[] = [];
  install('fetch', async (input: string | URL) => {
    const url = String(input);
    if (url.startsWith('/api/ui/memory/audit')) asked.push(url);
    const body = url.startsWith('/api/ui/memory/overview')
      ? { counts: { facts: 0, pitfalls: 0, pending: 0, projects: 0 }, proposals: [] }
      : answer(url);
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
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
  await act(() => {
    root.render(React.createElement(PathnameContext.Provider, { value: '/memory' },
      React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams('') as never },
        React.createElement(MemoryClient))));
  });
  await act(async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0)); });
  // One button per pass, under the "Latest curation runs" heading.
  // Each button: its time, then its project, then its counts.
  const passes = () => Array.from(dom.window.document.querySelectorAll('ul button'))
    .map((b) => Array.from(b.children).slice(1).map((span) => span.textContent ?? '').join(' | '));
  return { asked, passes };
}

test('the page asks for the passes summed up, and lists what the daemon sends', async (t) => {
  const page = await mount(t, (url) => (url.includes('view=runs')
    ? { runs: [
      { runId: 'night-2', ts: 2_000_000_000_000, project: 'sable', counts: { new: 2, merge: 1 }, total: 3 },
      { runId: 'night-1', ts: 1_900_000_000_000, project: null, counts: { reject: 1 }, total: 1 },
    ] }
    : {}));
  assert.deepEqual(page.asked, ['/api/ui/memory/audit?limit=400&view=runs']);
  assert.deepEqual(page.passes(), ['sable | 2 added1 merged', 'transverse | 1 rejected']);
});

test('an older daemon that sends the lines still gets its passes summed up on the page', async (t) => {
  const lines: Line[] = [
    { id: 4, ts: 2_000_000_000_000, run_id: 'night-2', project: 'sable', action: 'new' },
    { id: 3, ts: 2_000_000_000_000, run_id: 'night-2', project: 'sable', action: 'merge' },
    { id: 2, ts: 1_900_000_000_000, run_id: 'night-1', project: null, action: 'reject' },
  ];
  const page = await mount(t, (url) => (url.startsWith('/api/ui/memory/audit') ? { audit: lines } : {}));
  assert.deepEqual(page.passes(), ['sable | 1 added1 merged', 'transverse | 1 rejected']);
});
