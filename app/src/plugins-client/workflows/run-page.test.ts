/**
 * The run view follows a run through its `workflow_run` events: a burst of
 * events reads the run once more, not once per event; an older read never
 * paints over a newer one; a passing failure keeps the run on screen.
 * Real `WorkflowRunPage`, jsdom, a fake event stream, a fetch the test answers.
 */
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

type Answer = { status: number; revision: number };

async function mount(ctx: TestContext) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/workflows/sable/runs/run-1', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  // The canvas reads the colour scheme, which follows the system through matchMedia.
  (dom.window as unknown as { matchMedia: unknown }).matchMedia = () => ({
    matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  });
  install('window', dom.window);
  install('self', dom.window);
  for (const key of ['matchMedia', 'sessionStorage', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Element', 'Node', 'SVGElement',
    'DocumentFragment', 'MutationObserver', 'NodeFilter', 'Event', 'CustomEvent', 'FocusEvent', 'MouseEvent', 'PointerEvent',
    'KeyboardEvent', 'getComputedStyle', 'localStorage']) {
    install(key, Reflect.get(dom.window, key));
  }
  install('requestAnimationFrame', dom.window.requestAnimationFrame.bind(dom.window));
  install('cancelAnimationFrame', dom.window.cancelAnimationFrame.bind(dom.window));
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);

  // One stream the test speaks through.
  const handlers = new Map<string, Set<(event: { data: string }) => void>>();
  class FakeEventSource {
    static CLOSED = 2;
    readyState = 1;
    addEventListener(type: string, fn: (event: { data: string }) => void) {
      if (!handlers.has(type)) handlers.set(type, new Set());
      handlers.get(type)!.add(fn);
    }
    removeEventListener(type: string, fn: (event: { data: string }) => void) { handlers.get(type)?.delete(fn); }
    close() { this.readyState = 2; }
  }
  install('EventSource', FakeEventSource);

  // Each read of the run waits until the test answers it, in the order it chooses.
  const reads: { runId: string; answer: (a: Answer) => void }[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  // run-1 is Sable's, run-2 Cannelle's: the screen says which run it shows.
  const detail = (runId: string, revision: number) => ({
    run: { id: runId, workflow_id: 'w', version: 1, status: 'running', trigger: null, input: null, error: null, started_at: 1_700_000_000_000, ended_at: null, tokens_in: 0, tokens_out: 0, cost_usd: null },
    workflow: { id: 'w', slug: 'sable', name: `${runId === 'run-1' ? 'Sable' : 'Cannelle'} revision ${revision}`, published_version: 1 },
    definition: { nodes: [], edges: [] },
    nodes: [],
    spans: [],
  });
  install('fetch', async (input: string | URL) => {
    const url = String(input);
    const runId = /^\/api\/ui\/workflows\/runs\/(run-\d+)$/.exec(url)?.[1];
    if (runId) {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return new Promise<Response>((resolve) => {
        reads.push({
          runId,
          answer: ({ status, revision }) => {
            inFlight -= 1;
            resolve(status === 200 ? Response.json(detail(runId, revision)) : Response.json({ error: 'busy' }, { status }));
          },
        });
      });
    }
    if (url.startsWith('/api/ui/workflows/node-types')) return Response.json({ nodeTypes: [] });
    return Response.json({});
  });

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale } = await import('@/lib/i18n');
  setLocale('en');
  const { PathnameContext } = await import('next/dist/shared/lib/hooks-client-context.shared-runtime');
  const { ThemeProvider } = await import('@/components/theme-provider');
  const { WorkflowRunPage } = await import('./run-page');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const settle = async () => {
    for (let i = 0; i < 8; i += 1) await React.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
  ctx.after(async () => {
    await React.act(async () => { root.unmount(); });
    await new Promise((r) => setTimeout(r, 10));
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  const show = (runId: string) => React.act(async () => {
    root.render(React.createElement(PathnameContext.Provider, { value: `/workflows/sable/runs/${runId}` },
      React.createElement(ThemeProvider, { initialScheme: 'dark', children: React.createElement(WorkflowRunPage, { slug: 'sable', runId }) })));
  });
  await show('run-1');
  await settle();
  return {
    reads, settle,
    maxInFlight: () => maxInFlight,
    /** The same page, now on another run (the address changed). */
    show: async (runId: string) => { await show(runId); await settle(); },
    /** Answers the oldest read still waiting, or the oldest of `runId`. */
    answer: async (a: Answer, runId?: string) => {
      const at = runId ? reads.findIndex((read) => read.runId === runId) : 0;
      const [read] = at >= 0 ? reads.splice(at, 1) : [];
      assert.ok(read, 'a read is waiting');
      read.answer(a);
      await settle();
    },
    event: async (runId = 'run-1') => {
      await React.act(async () => { for (const fn of handlers.get('workflow_run') ?? []) fn({ data: JSON.stringify({ runId }) }); });
      await settle();
    },
    text: () => dom.window.document.body.textContent ?? '',
  };
}

test('a burst of run events reads the run once more, never twice at a time, and the newest state stays', async (t) => {
  const w = await mount(t);
  await w.answer({ status: 200, revision: 1 });
  assert.match(w.text(), /Sable revision 1/);
  for (let i = 0; i < 5; i += 1) await w.event();
  assert.equal(w.reads.length, 1, 'the first event reads the run, the others wait for it');
  await w.answer({ status: 200, revision: 2 });
  assert.equal(w.reads.length, 1, 'one trailing read carries the events that came during the first');
  await w.answer({ status: 200, revision: 3 });
  assert.equal(w.reads.length, 0, 'nothing more is read');
  assert.equal(w.maxInFlight(), 1, 'never two reads of the run at the same time');
  assert.match(w.text(), /Sable revision 3/);
});

test('a passing failure keeps the run on screen; a run that is gone says so', async (t) => {
  const w = await mount(t);
  await w.answer({ status: 200, revision: 1 });
  await w.event();
  await w.answer({ status: 503, revision: 0 });
  assert.match(w.text(), /Sable revision 1/, 'the run is still shown after a passing failure');
  await w.event();
  await w.answer({ status: 200, revision: 2 });
  assert.match(w.text(), /Sable revision 2/, 'the next read updates it');
  await w.event();
  await w.answer({ status: 404, revision: 0 });
  assert.doesNotMatch(w.text(), /Sable revision/, 'a deleted run no longer shows');
});

test('another run on the same page is read at once, and a late answer for the old one never paints over it', async (t) => {
  const w = await mount(t);
  await w.answer({ status: 200, revision: 1 });
  await w.event();
  assert.equal(w.reads.length, 1, 'a read of run-1 is in flight');
  await w.show('run-2');
  assert.deepEqual(w.reads.map((read) => read.runId), ['run-1', 'run-2'], 'run-2 does not wait behind run-1');
  await w.answer({ status: 200, revision: 1 }, 'run-2');
  assert.match(w.text(), /Cannelle revision 1/);
  await w.answer({ status: 200, revision: 9 }, 'run-1');
  assert.match(w.text(), /Cannelle revision 1/, 'the old run\'s late answer is dropped');
  assert.doesNotMatch(w.text(), /Sable revision/);
  await w.event('run-1');
  assert.equal(w.reads.length, 0, 'an event of the old run reads nothing');
  for (let i = 0; i < 3; i += 1) await w.event('run-2');
  assert.equal(w.reads.length, 1, 'run-2 has its own one-read-at-a-time gate');
  await w.answer({ status: 200, revision: 2 }, 'run-2');
  await w.answer({ status: 200, revision: 3 }, 'run-2');
  assert.equal(w.reads.length, 0);
  assert.match(w.text(), /Cannelle revision 3/);
});

test('a first read that fails says the run cannot be shown, as before', async (t) => {
  const w = await mount(t);
  await w.answer({ status: 503, revision: 0 });
  assert.doesNotMatch(w.text(), /Sable revision/);
  assert.match(w.text(), /not found|Back/i);
});
