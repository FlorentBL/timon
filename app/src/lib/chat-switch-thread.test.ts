/**
 * A chat left or switched while a conversation is still loading, seen from
 * the thread: a chat gone never opens a stream for the read that comes back
 * after it, and a message typed while the rail switches conversation never
 * starts a conversation of its own nor lands in the one left.
 */
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { forgetAllChatMissions } from './chat-mission-cache';
import { announceBrowserAnnotationsPosted } from './browser-panel-bus';

afterEach(() => forgetAllChatMissions());

const ev = (id: number, type: string, payload: Record<string, unknown>) => ({ id, type, timestamp: id * 10, payload });
const userSays = (id: number, text: string) => ev(id, 'user', { type: 'user', message: { content: text } });
const agentSays = (id: number, text: string) => ev(id, 'assistant', { type: 'assistant', message: { content: [{ type: 'text', text }] } });

/** A mission's page: it names its agent, as the daemon's does (the chat sends only once it knows who answers). */
const page = (mission: string, extra: Record<string, unknown> = {}) => ({
  running: false,
  turn_active: false,
  agent_name: 'sable',
  has_more: false,
  oldest_event_id: 1,
  events: [userSays(1, `question of ${mission}`), agentSays(2, `answer of ${mission}`)],
  ...extra,
});

const LIST = {
  missions: [
    { id: 'm1', agent: 'sable', mission: 'first', status: 'done', title: 'First topic', started_at: 2, ended_at: null, last_event_at: 20, running: false },
    { id: 'm2', agent: 'sable', mission: 'second', status: 'done', title: 'Second topic', started_at: 1, ended_at: null, last_event_at: 10, running: false },
  ],
};

type Reply = Response | Promise<Response>;

/**
 * The chat page on `?agent=sable&mission=m1`, the rail beside it, or a compact
 * chat pinned on m1 (`compact`). `answer` gives each mission read its reply.
 */
async function chatDom(options: { compact: boolean }) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/chat?agent=sable&mission=m1', pretendToBeVisual: true });
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of [
    'window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element',
    'Node', 'NodeFilter', 'DocumentFragment', 'MutationObserver', 'CustomEvent', 'Event',
    'localStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
  ] as const) install(key, dom.window[key]);
  install('CSS', { escape: (value: string) => value });
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  install('matchMedia', matchMedia);
  Object.defineProperty(dom.window, 'matchMedia', { value: matchMedia, configurable: true });
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  // A desktop window: the columns float beside the thread, the rail among them.
  Object.defineProperty(dom.window.HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value() { return { width: 1600, height: 900, top: 0, left: 0, right: 1600, bottom: 900, x: 0, y: 0 }; },
  });
  /** Mission streams opened, by mission id. */
  const streams: string[] = [];
  install('EventSource', class {
    constructor(url: string) {
      const mission = /^\/api\/ui\/missions\/([^/?]+)\/stream/.exec(url);
      if (mission?.[1]) streams.push(mission[1]);
    }
    close() {}
    addEventListener() {}
    removeEventListener() {}
  });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  // The watchdog's 5 s round never fires here.
  const realSetInterval = dom.window.setInterval.bind(dom.window);
  (dom.window as unknown as { setInterval: unknown }).setInterval = (run: () => void, ms: number) =>
    (ms === 5_000 ? 0 : realSetInterval(run, ms));

  /** What each mission read answers; set by each test. */
  let answer: (mission: string) => Reply = (mission) => Response.json(page(mission));
  /** Writes the chat sent: `spawn` for a new conversation, else the mission written to. */
  const writes: Array<{ to: string; input: string }> = [];
  install('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    if (url.startsWith('/api/ui/missions?')) return Response.json(LIST);
    if (url === '/api/ui/missions' && init?.method === 'POST') {
      writes.push({ to: 'spawn', input: String(JSON.parse(init.body ?? '{}').input) });
      return Response.json({ mission_id: 'm-new' });
    }
    const send = /^\/api\/ui\/missions\/([^/?]+)\/send$/.exec(url);
    if (send?.[1]) {
      writes.push({ to: send[1], input: String(JSON.parse(init?.body ?? '{}').input).trim() });
      return Response.json({ ok: true });
    }
    if (url.includes('view=status')) return Response.json({ turn_active: false, turn_preparing: false });
    const read = /^\/api\/ui\/missions\/([^/?]+)\?/.exec(url);
    if (read?.[1]) return answer(read[1]);
    return Response.json({ modules: [], ui: { hidden: [] }, agents: [], missions: [], items: [] });
  });

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { SearchParamsContext, PathnameContext } = await import('next/dist/shared/lib/hooks-client-context.shared-runtime');
  const { WidgetHost } = await import('../components/widget-host/widget-host');
  const { ThemeProvider } = await import('../components/theme-provider');
  const { ChatClient } = await import('../app/chat/chat-client');
  const Chat = ChatClient as React.FunctionComponent<{ forcedMission?: string; compact?: boolean }>;
  const { getLocale, setLocale } = await import('./i18n');
  const locale = getLocale();
  setLocale('en');
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const settle = async () => {
    for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  let root: ReturnType<typeof createRoot> | null = null;
  const mount = async () => {
    root = createRoot(document.getElementById('root')!);
    const mounted = root;
    const props = options.compact ? { forcedMission: 'm1', compact: true } : {};
    await React.act(async () => {
      mounted.render(
        React.createElement(AppRouterContext.Provider, { value: router as never },
          React.createElement(PathnameContext.Provider, { value: '/chat' },
            React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams('agent=sable&mission=m1') as never },
              React.createElement(ThemeProvider, null,
                React.createElement(WidgetHost, null, React.createElement(Chat, props)))))),
      );
    });
  };
  const unmount = async () => {
    const mounted = root;
    root = null;
    if (mounted) await React.act(async () => { mounted.unmount(); });
  };
  return {
    streams,
    writes,
    settle,
    mount,
    unmount,
    answer: (next: (mission: string) => Reply) => { answer = next; },
    text: () => document.body.textContent ?? '',
    /**
     * Opens `mission` in the same chat without touching the address: what a
     * click in the rail does (`pickMission` → `bindMission`). The rail's
     * columns are not laid out under jsdom, so the switch goes through the
     * other caller of the same bind, a conversation adopted from the browser.
     */
    async pick(mission: string) {
      await React.act(async () => { announceBrowserAnnotationsPosted({ agent: 'sable', missionId: mission }); });
    },
    /** What the person types, then Ctrl+Enter. */
    async type(text: string) {
      const box = document.querySelector('textarea');
      assert.ok(box, 'the composer is there');
      const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!;
      await React.act(async () => {
        setValue.call(box, text);
        box.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
      await React.act(async () => {
        box.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
      });
    },
    async close() {
      await unmount();
      setLocale(locale);
      dom.window.close();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
}

test('a chat left while its conversation loads never opens a stream for it', async () => {
  const chat = await chatDom({ compact: true });
  try {
    let release: (response: Response) => void = () => {};
    chat.answer(() => new Promise<Response>((resolve) => { release = resolve; }));
    await chat.mount();
    await chat.settle();
    await chat.unmount();
    // The mission runs: a chat still on screen would follow it live.
    release(Response.json(page('m1', { running: true, turn_active: true })));
    await chat.settle();
    assert.deepEqual(chat.streams, [], 'no stream opened after leaving');
  } finally {
    await chat.close();
  }
});

test('a chat still on screen opens the stream of a running conversation', async () => {
  const chat = await chatDom({ compact: true });
  try {
    chat.answer((mission) => Response.json(page(mission, { running: true })));
    await chat.mount();
    await chat.settle();
    assert.deepEqual(chat.streams, ['m1']);
  } finally {
    await chat.close();
  }
});

test('a message sent while the rail switches conversation goes to the one opened', async () => {
  const chat = await chatDom({ compact: false });
  try {
    await chat.mount();
    await chat.settle();
    assert.match(chat.text(), /answer of m1/);
    let release: (response: Response) => void = () => {};
    chat.answer((mission) => (mission === 'm2'
      ? new Promise<Response>((resolve) => { release = resolve; })
      : Response.json(page(mission))));
    await chat.pick('m2');
    await chat.type('typed during the switch');
    await chat.settle();
    assert.deepEqual(chat.writes, [], 'neither a new conversation nor the one left');

    release(Response.json(page('m2')));
    await chat.settle();
    assert.match(chat.text(), /answer of m2/);
    assert.match(document.querySelector('textarea')?.value ?? '', /typed during the switch/, 'the draft waits in the field');
    await chat.type('typed during the switch');
    await chat.settle();
    assert.deepEqual(chat.writes, [{ to: 'm2', input: 'typed during the switch' }]);
  } finally {
    await chat.close();
  }
});
