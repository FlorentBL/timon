import assert from 'node:assert/strict';
import { waitUntil } from './test-wait';
import test from 'node:test';

/**
 * The inbox (Activity › Messages) shows what fits on screen first (40
 * messages), then its whole page (200), which replaces it: the first ones stay
 * on top in the same order, none is doubled or lost, the count and a search
 * with no match say it is loading instead of "No messages here.", and an
 * inbox shorter than a screen is read once.
 */
const NAMES = ['alex', 'sable', 'cannelle', 'indigo', 'mousse', 'prune'];
const now = Date.now();
const inbox = Array.from({ length: 200 }, (_, i) => ({
  id: `msg-${String(i).padStart(3, '0')}`,
  from_agent: NAMES[i % NAMES.length]!, to_agent: 'sable',
  payload: `Note ${i} about the studio plan`, status: i % 3 ? 'picked' : 'pending',
  kind: 'msg', in_reply_to: null, created_at: now - i * 1000, origin: 'agent',
}));

async function mount(answer: (limit: number) => unknown) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/messages', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('window', dom.window);
  install('self', dom.window);
  for (const key of ['document', 'navigator', 'HTMLElement', 'Element', 'Node', 'DocumentFragment', 'MutationObserver', 'NodeFilter', 'HTMLInputElement', 'SVGElement', 'Event', 'CustomEvent', 'FocusEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage']) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const reads: number[] = [];
  let release: (() => void) | null = null;
  install('fetch', async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith('/api/ui/messages?')) {
      const limit = Number(new URLSearchParams(url.split('?')[1]).get('limit'));
      reads.push(limit);
      // The whole page waits for the test, so the first batch can be looked at.
      if (limit === 200 && reads.filter((l) => l === 200).length === 1) await new Promise<void>((r) => { release = r; });
      return Response.json(answer(limit));
    }
    if (url.startsWith('/api/ui/agents')) return Response.json({ agents: NAMES.map((name) => ({ name })) });
    return Response.json({});
  });
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { setLocale } = await import('./i18n');
  setLocale('en');
  const { MessagesClient } = await import('../app/(main)/messages/messages-client');
  const router = { back() {}, forward() {}, refresh() {}, prefetch() {}, push() {}, replace() {} };
  const root = createRoot(document.getElementById('root')!);
  await React.act(async () => {
    root.render(React.createElement(AppRouterContext.Provider, { value: router as never },
      React.createElement(MessagesClient, { initialAgent: 'sable' })));
  });
  const shown = () => Array.from(document.querySelectorAll('li > button')).map((b) => /Note (\d+)/.exec(b.textContent ?? '')?.[1] ?? '?');
  const text = () => document.body.textContent ?? '';
  const search = async (value: string) => {
    const input = document.querySelector('input') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
    await React.act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const teardown = async () => {
    release?.();
    await React.act(async () => { root.unmount(); });
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  };
  return { reads, shown, text, search, until, release: () => { release?.(); }, teardown };
}

test('40 messages first, then the whole inbox in their place: same order, nothing doubled', async () => {
  // The messages route has no `has_more`: a full first batch may hide more.
  const s = await mount((limit) => ({ messages: inbox.slice(0, limit) }));
  try {
    await s.until(() => s.shown().length === 40, 'the first batch on screen');
    assert.deepEqual(s.reads, [40, 200]);
    assert.deepEqual(s.shown(), inbox.slice(0, 40).map((_, i) => String(i)));
    assert.match(s.text(), /Loading the messages…/, 'the count waits for the whole inbox');
    assert.doesNotMatch(s.text(), /\b40 messages\b/);

    await s.search('no such note');
    assert.equal(s.shown().length, 0);
    assert.match(s.text(), /Loading the messages…/);
    assert.doesNotMatch(s.text(), /No messages here\./);
    await s.search('');

    s.release();
    await s.until(() => s.shown().length === 200, 'the whole inbox');
    const ids = s.shown();
    assert.deepEqual(ids.slice(0, 40), inbox.slice(0, 40).map((_, i) => String(i)), 'the first ones stay on top');
    assert.equal(new Set(ids).size, 200, 'no message doubled');
    assert.match(s.text(), /200 messages/);

    await s.search('no such note');
    assert.match(s.text(), /No messages here\./);
  } finally {
    await s.teardown();
  }
});

test('an inbox shorter than a screen is read once', async () => {
  const s = await mount(() => ({ messages: inbox.slice(0, 6) }));
  try {
    await s.until(() => s.shown().length === 6, 'the short inbox');
    assert.deepEqual(s.reads, [40]);
    assert.match(s.text(), /6 messages/);
  } finally {
    await s.teardown();
  }
});
