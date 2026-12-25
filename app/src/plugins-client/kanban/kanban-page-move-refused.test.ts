/**
 * A card dropped on a column the daemon refuses says why: the reason of a
 * capped review chain and what to do instead, not a bare HTTP 409 (#602).
 * Same harness as `kanban-page-todo-tags.test.ts`.
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { waitUntil } from '../../lib/test-wait';

test('a refused drop shows the daemon\'s reason in the reader\'s language', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/kanban' });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('window', dom.window);
  install('self', dom.window);
  for (const key of ['document', 'navigator', 'HTMLElement', 'Element', 'Node', 'DocumentFragment', 'MutationObserver', 'NodeFilter', 'HTMLInputElement', 'SVGElement', 'Event', 'CustomEvent', 'FocusEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle']) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  class Source extends EventTarget {
    static CLOSED = 2;
    readyState = 1;
    constructor(readonly url: string) { super(); }
    close() { this.readyState = Source.CLOSED; }
  }
  install('EventSource', Source);

  const now = Date.now();
  const tasks = [{
    id: 'root-aaaaaa', title: 'Capped', agent_name: 'demo.coder', status: 'BLOCKED', priority: 3, deps: '[]',
    created_at: now, updated_at: now, type: 'code',
  }];
  const writes: unknown[] = [];
  install('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'PUT') {
      writes.push(JSON.parse(String(init.body)));
      return Response.json({ error: 'task refused: capped', code: 'verification_cap_held' }, { status: 409 });
    }
    if (url.startsWith('/api/ui/tasks?')) return Response.json({ tasks, view: 'board', done_total: 0 });
    return Response.json({ agents: [], projects: [], items: [] });
  });

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { resetSlotsForTests } = await import('../../lib/plugin-host/slots');
  resetSlotsForTests();
  // The page loads sonner through `require` under the test runner: take the same instance.
  const { toast } = createRequire(`${process.cwd()}/package.json`)('sonner') as typeof import('sonner');
  const errors: string[] = [];
  const toastError = toast.error;
  toast.error = ((message: unknown) => { errors.push(String(message)); return 0; }) as typeof toast.error;
  const { KanbanClient } = await import('./kanban-page');

  const router = { bfcacheId: 'test', back() {}, forward() {}, refresh() {}, prefetch() {}, push() {}, replace() {} };
  const root = createRoot(document.getElementById('root')!);
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const card = () => document.querySelector('[data-task-card="root-aaaaaa"]');
  const drag = async (target: Element, type: string) => {
    await React.act(async () => {
      const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: { setData() {}, getData: () => '', effectAllowed: '', dropEffect: '' } });
      target.dispatchEvent(event);
    });
  };

  await React.act(async () => {
    root.render(React.createElement(AppRouterContext.Provider, { value: router }, React.createElement(KanbanClient)));
  });
  try {
    await until(() => card() !== null, 'the card');
    const pending = document.querySelector('section[aria-label="Pending"]');
    assert.ok(pending, 'the Pending column');
    await drag(card()!, 'dragstart');
    await drag(pending, 'dragover');
    await drag(pending, 'drop');
    await until(() => errors.length > 0, 'the refusal toast');
    assert.deepEqual(writes, [{ status: 'PENDING' }]);
    const shown = errors.join('\n');
    assert.match(shown, /Mark as merged/);
    assert.match(shown, /create a new coding task/);
    assert.doesNotMatch(shown, /409/);
  } finally {
    toast.error = toastError;
    await React.act(async () => { root.unmount(); });
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    resetSlotsForTests();
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});
