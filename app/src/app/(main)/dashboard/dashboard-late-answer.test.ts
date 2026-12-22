/**
 * The dashboard polls /api/ui/stats every 5 s. A read that left first and
 * answers last must not replace the newer one on screen.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

const stats = (id: string) => ({
  activeMissions: [{ id, agent_name: 'indigo', started_at: Date.now() - 60_000, running: true }],
  messagesPerSec: 0,
  sparkline: Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 })),
  activityByAgent: [],
  taskCounts: { PENDING: 0, IN_PROGRESS: 0, DONE: 0, BLOCKED: 0 },
});

test('a slow older stats read does not replace a newer one', async (t) => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/dashboard', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('self', dom.window);
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'MutationObserver', 'getComputedStyle', 'DocumentFragment', 'CustomEvent', 'requestAnimationFrame', 'cancelAnimationFrame', 'SVGElement']) {
    install(key, key === 'window' ? dom.window : Reflect.get(dom.window, key));
  }
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  let reads = 0;
  let releaseFirst: (() => void) | null = null;
  install('fetch', async (input: string | URL) => {
    const url = String(input);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.startsWith('/api/ui/stats')) {
      reads += 1;
      // The first read is slow (a loaded daemon), the second one is quick.
      if (reads === 1) return new Promise<Response>((resolve) => { releaseFirst = () => resolve(json(stats('old00000-stale'))); });
      return json(stats('new00000-fresh'));
    }
    if (url.startsWith('/api/ui/agents')) return json({ agents: [] });
    return json({});
  });
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale } = await import('@/lib/i18n');
  setLocale('en');
  const { DashboardClient } = await import('./dashboard-client');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn(); });
  t.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  const wait = (ms: number) => act(() => new Promise<void>((r) => { setTimeout(r, ms); }));
  await act(() => { root.render(React.createElement(DashboardClient)); });
  await wait(5300);
  const text = () => dom.window.document.body.textContent ?? '';
  // A poller that waits for its read in flight sends no second one: then no
  // older answer can overtake a newer one, and the test only checks that.
  const overlapped = reads === 2;
  if (overlapped) assert.match(text(), /new00000/, 'the newer read is on screen');
  releaseFirst!();
  await wait(50);
  if (overlapped) assert.match(text(), /new00000/, `the older read replaced the newer one on screen: ${text().includes('old00000') ? 'old00000 shown' : '?'}`);
  else {
    // The tick missed while the slow read was in flight is read as soon as it
    // lands: the screen ends on the newest answer, one read after the other.
    assert.equal(reads, 2, 'the missed tick is read right after the slow read');
    assert.match(text(), /new00000/, 'the newest read is on screen');
  }
});
