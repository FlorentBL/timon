/**
 * How often the Tasks rail reads the task list: one read at a time however
 * many turns end meanwhile, nothing while the window is hidden, one read on
 * return, and a project picked in the rail filters what is already read.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

/** The app's global stream (`sse-stream.ts`): `emit` delivers a named frame. */
class FakeEventSource {
  static CLOSED = 2;
  static current: FakeEventSource | null = null;
  readyState = 1;
  private listeners = new Map<string, Set<(event: MessageEvent) => void>>();
  constructor() { FakeEventSource.current = this; }
  addEventListener(type: string, fn: (event: MessageEvent) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: (event: MessageEvent) => void) { this.listeners.get(type)?.delete(fn); }
  close() { this.readyState = FakeEventSource.CLOSED; }
  emit(type: string) {
    for (const fn of this.listeners.get(type) ?? []) fn({ data: '{}' } as MessageEvent);
  }
}

const TASKS = [
  { id: 'run-a', title: 'alpha running', agent_name: 'alpha.coder', status: 'IN_PROGRESS', mission_id: 'm1' },
  { id: 'wait-b', title: 'beta waiting', agent_name: 'beta.coder', status: 'PENDING' },
];

test('the rail reads one at a time, never while hidden, and filters a project without reading again', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/agents', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of [
    'window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLSelectElement', 'Element', 'Node', 'Event', 'CustomEvent',
    'localStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
  ] as const) install(key, dom.window[key]);
  install('EventSource', FakeEventSource);
  install('IS_REACT_ACT_ENVIRONMENT', true);

  let hidden = false;
  Object.defineProperty(dom.window.document, 'hidden', { configurable: true, get: () => hidden });
  const reads: string[] = [];
  let inFlight = 0;
  let most = 0;
  const held: (() => void)[] = [];
  let hold = false;
  install('fetch', async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/ui/tasks')) {
      reads.push(url);
      inFlight += 1;
      most = Math.max(most, inFlight);
      try {
        if (hold) {
          await new Promise<void>((resolve, reject) => {
            held.push(resolve);
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
          });
        }
        return Response.json({ tasks: TASKS });
      } finally {
        inFlight -= 1;
      }
    }
    if (url.startsWith('/api/ui/missions')) return Response.json({ missions: [] });
    if (url.startsWith('/api/ui/agents')) return Response.json({ agents: [{ name: 'alpha.coder', project: 'alpha' }, { name: 'beta.coder', project: 'beta' }] });
    if (url.startsWith('/api/ui/projects')) return Response.json({ projects: [{ slug: 'alpha' }, { slug: 'beta' }] });
    return Response.json({});
  });

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { getLocale, setLocale } = await import('./i18n');
  const { QueueRail } = await import('../app/agents/queue-rail');
  const previous = getLocale();
  setLocale('en');
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const root = createRoot(document.getElementById('root')!);
  const settle = (ms = 20) => React.act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
  const shown = () => Array.from(document.querySelectorAll('[data-task-id]')).map((el) => el.getAttribute('data-task-id'));
  try {
    await React.act(async () => {
      root.render(React.createElement(AppRouterContext.Provider, { value: router as never },
        React.createElement(QueueRail, { handle: null })));
    });
    await settle();
    // `done_limit=1` stays beside the view: a daemon that does not know the
    // view answers the whole board, and the cap keeps its closed tasks to one.
    assert.deepEqual(reads, ['/api/ui/tasks?view=queue&done_limit=1']);
    assert.deepEqual(shown(), ['run-a', 'wait-b']);

    // A slow read, and two turns ending meanwhile: one read after it.
    hold = true;
    await React.act(async () => { FakeEventSource.current!.emit('turn_complete'); });
    assert.equal(reads.length, 2);
    await React.act(async () => {
      FakeEventSource.current!.emit('turn_complete');
      FakeEventSource.current!.emit('mission_complete');
    });
    await settle();
    assert.equal(reads.length, 2, 'nothing beside the slow read');
    hold = false;
    await React.act(async () => { held.shift()!(); });
    await settle();
    assert.equal(reads.length, 3, 'one read for both events');
    assert.equal(most, 1, 'never two reads at once');

    // Hidden while a read is in flight: dropped; events read nothing; back: one read.
    hold = true;
    await React.act(async () => { FakeEventSource.current!.emit('turn_complete'); });
    assert.equal(reads.length, 4);
    hidden = true;
    await React.act(async () => { document.dispatchEvent(new dom.window.Event('visibilitychange')); });
    hold = false;
    await React.act(async () => { FakeEventSource.current!.emit('mission_complete'); });
    await settle();
    assert.equal(reads.length, 4, 'nothing read while hidden');
    assert.deepEqual(shown(), ['run-a', 'wait-b'], 'the cards stay as last read');
    hidden = false;
    await React.act(async () => { document.dispatchEvent(new dom.window.Event('visibilitychange')); });
    await settle();
    assert.equal(reads.length, 5, 'one read on return');

    // The project picker narrows what was read; it asks for nothing.
    const select = document.querySelector('select')!;
    await React.act(async () => {
      select.value = 'beta';
      select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
    await settle();
    assert.deepEqual(shown(), ['wait-b']);
    assert.equal(reads.length, 5);
  } finally {
    await React.act(async () => { root.unmount(); });
    for (const release of held) release();
    setLocale(previous);
    dom.window.close();
    for (const [k, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, k, descriptor);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  }
});
