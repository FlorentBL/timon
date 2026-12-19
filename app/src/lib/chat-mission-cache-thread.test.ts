/**
 * A chat coming back to a conversation it showed a moment ago
 * (docs/CHAT-MISSION-CACHE.md), seen from the thread: the conversation is
 * painted from the cache before any request, then only the rows added since
 * are read (`?after=`) and replayed; a reset, a mission gone, or a mission
 * forgotten (killed) goes back to the tail page.
 */
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_CACHE_MISSIONS, chatMissionCacheContents, forgetAllChatMissions, forgetChatMission, hasCachedChatMission, putCachedChatMission } from './chat-mission-cache';
import { announceAccount } from './account-change';

const ev = (id: number, type: string, payload: Record<string, unknown>) => ({ id, type, timestamp: id * 10, payload });
const userSays = (id: number, text: string) => ev(id, 'user', { type: 'user', message: { content: text } });
const agentSays = (id: number, text: string) => ev(id, 'assistant', { type: 'assistant', message: { content: [{ type: 'text', text }] } });

const detail = (extra: Record<string, unknown>) => ({ running: false, turn_active: false, ...extra });
const TAIL_EVENTS = [userSays(100, 'first question'), agentSays(101, 'first answer'), agentSays(102, 'second answer')];
const TAIL = detail({ has_more: false, oldest_event_id: 100, events: TAIL_EVENTS });

type Reply = Response | Promise<Response>;

// The cache serves the account resolved in the tab only: here, one account.
beforeEach(() => announceAccount('u1'));
afterEach(() => {
  forgetAllChatMissions();
  announceAccount(null);
});

async function chatDom() {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/chat?mission=m1', pretendToBeVisual: true });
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
  install('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  /** `event` listeners of the mission streams the chat opened, newest last. */
  const streams: Array<(data: unknown) => void> = [];
  install('EventSource', class {
    private readonly mission: boolean;
    constructor(url: string) { this.mission = url.startsWith('/api/ui/missions/m1/stream'); }
    close() {}
    removeEventListener() {}
    addEventListener(kind: string, listener: (e: { data: string }) => void) {
      if (this.mission && kind === 'event') streams.push((data) => listener({ data: JSON.stringify(data) }));
    }
  });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const reads: string[] = [];
  /** What the mission's detail answers, by query; set by each test. */
  let answer: (query: URLSearchParams) => Reply = () => Response.json(TAIL);
  install('fetch', async (url: string) => {
    if (url.startsWith('/api/ui/missions?')) return Response.json({ missions: [{ id: 'm1', agent: 'a', started_at: 1, last_event_at: 2, running: false }] });
    const read = /^\/api\/ui\/missions\/([^/?]+)\?/.exec(url);
    if (read) {
      // m1's reads are named by their query alone; another mission's carry its id.
      reads.push(read[1] === 'm1' ? url.slice(read[0].length - 1) : url.slice('/api/ui/missions/'.length));
      return answer(new URL(url, 'http://localhost').searchParams);
    }
    return Response.json({ modules: [], ui: { hidden: [] }, agents: [], missions: [], items: [] });
  });
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { SearchParamsContext, PathnameContext } = await import('next/dist/shared/lib/hooks-client-context.shared-runtime');
  const { WidgetHost } = await import('../components/widget-host/widget-host');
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
  /** Mounts the chat on `mission`; mounted already, the same chat switches to it (a rail click). */
  const mount = async (mission = 'm1') => {
    root ??= createRoot(document.getElementById('root')!);
    const mounted = root;
    await React.act(async () => {
      mounted.render(
        React.createElement(AppRouterContext.Provider, { value: router as never },
          React.createElement(PathnameContext.Provider, { value: '/chat' },
            React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams(`mission=${mission}`) as never },
              React.createElement(WidgetHost, null, React.createElement(Chat, { forcedMission: mission, compact: true }))))),
      );
    });
  };
  const unmount = async () => {
    const mounted = root;
    root = null;
    if (mounted) await React.act(async () => { mounted.unmount(); });
  };
  return {
    reads,
    settle,
    /** Sends rows down the newest stream, as the daemon's opening replay does. */
    async stream(rows: Array<{ type: string; timestamp: number; payload: unknown }>) {
      const push = streams.at(-1);
      assert.ok(push, 'a stream is open');
      await React.act(async () => { for (const row of rows) push({ kind: 'event', missionId: 'm1', ...row }); });
    },
    mount,
    unmount,
    answer: (next: (query: URLSearchParams) => Reply) => { answer = next; },
    text: () => document.body.textContent ?? '',
    count: (needle: string) => (document.body.textContent ?? '').split(needle).length - 1,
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

/** Opens m1 once on its tail page, then leaves it: it is now in the cache. */
async function visited() {
  const chat = await chatDom();
  await chat.mount();
  await chat.settle();
  assert.deepEqual(chat.reads, ['?tail=40']);
  await chat.unmount();
  assert.ok(hasCachedChatMission('m1'), 'leaving the chat caches its conversation');
  chat.reads.length = 0;
  return chat;
}

test('coming back paints the cached thread before any answer, then replays only the delta', async () => {
  const chat = await visited();
  try {
    let release: (response: Response) => void = () => {};
    chat.answer((query) => (query.has('after')
      ? new Promise<Response>((resolve) => { release = resolve; })
      : Response.json(TAIL)));
    await chat.mount();
    assert.match(chat.text(), /second answer/, 'painted from the cache, the delta still in flight');
    assert.deepEqual(chat.reads, ['?after=102'], 'no tail page: the rows after the newest one held');

    release(Response.json(detail({ reset: false, newest_event_id: 104, events: [userSays(103, 'third question'), agentSays(104, 'third answer')] })));
    await chat.settle();
    assert.match(chat.text(), /third answer/);
    assert.equal(chat.count('second answer'), 1, 'what the cache held is not replayed again');

    await chat.unmount();
    chat.reads.length = 0;
    chat.answer(() => Response.json(detail({ reset: false, newest_event_id: null, events: [] })));
    await chat.mount();
    await chat.settle();
    assert.deepEqual(chat.reads, ['?after=104'], 'the cursor moved with the delta');
    assert.match(chat.text(), /third answer/, 'and the delta is part of what was cached');
  } finally {
    await chat.close();
  }
});

test('the conversation opened is never evicted by caching the one left', async () => {
  const chat = await chatDom();
  try {
    // m2 was read once, then the cache filled behind it: it is the oldest entry, the next to go.
    await chat.mount('m2');
    await chat.settle();
    await chat.unmount();
    for (let i = 1; i < CHAT_CACHE_MISSIONS; i++) putCachedChatMission(`filler-${i}`, { lastEventId: 1, bytes: 1, state: {} });
    await chat.mount();
    await chat.settle();
    chat.reads.length = 0;
    chat.answer((query) => Response.json(query.has('after') ? detail({ reset: false, newest_event_id: null, events: [] }) : TAIL));
    // A click in the rail: the same chat leaves m1 (cached now) for m2.
    await chat.mount('m2');
    await chat.settle();
    assert.deepEqual(chat.reads, ['m2?after=102'], 'm2 painted from the cache, only its delta read');
    assert.ok(hasCachedChatMission('m1'), 'and the conversation left is cached too');
  } finally {
    await chat.close();
  }
});

test('a reset answer reads the tail page and rebuilds the thread from it', async () => {
  const chat = await visited();
  try {
    chat.answer((query) => (query.has('after')
      ? Response.json(detail({ reset: true, newest_event_id: null, events: [] }))
      : Response.json(detail({ has_more: false, oldest_event_id: 200, events: [userSays(200, 'rebuilt question'), agentSays(201, 'rebuilt answer')] }))));
    await chat.mount();
    await chat.settle();
    assert.deepEqual(chat.reads, ['?after=102', '?tail=40']);
    assert.match(chat.text(), /rebuilt answer/);
    assert.doesNotMatch(chat.text(), /second answer/, 'the cached thread is replaced, not added to');
  } finally {
    await chat.close();
  }
});

test('a daemon that ignores the cursor counts as a reset', async () => {
  const chat = await visited();
  try {
    await chat.mount();
    await chat.settle();
    assert.deepEqual(chat.reads, ['?after=102', '?tail=40'], 'the whole journal came back without newest_event_id');
    assert.equal(chat.count('first answer'), 1, 'not replayed over the cached thread');
  } finally {
    await chat.close();
  }
});

test('a mission gone (404) is forgotten and its thread cleared', async () => {
  const chat = await visited();
  try {
    chat.answer(() => new Response('{"error":"mission not found"}', { status: 404 }));
    await chat.mount();
    await chat.settle();
    assert.equal(chat.reads[0], '?after=102');
    assert.doesNotMatch(chat.text(), /second answer/);
    assert.equal(hasCachedChatMission('m1'), false);
  } finally {
    await chat.close();
  }
});

test('a chat unmounted after a logout leaves nothing in the cache', async () => {
  const chat = await chatDom();
  try {
    await chat.mount();
    await chat.settle();
    assert.match(chat.text(), /second answer/);
    forgetAllChatMissions();
    await chat.unmount();
    assert.equal(hasCachedChatMission('m1'), false);
  } finally {
    await chat.close();
  }
});

test('a forgotten mission (killed) opens on its tail page again', async () => {
  const chat = await visited();
  try {
    forgetChatMission('m1');
    await chat.mount();
    await chat.settle();
    assert.deepEqual(chat.reads, ['?tail=40']);
    assert.match(chat.text(), /second answer/);
  } finally {
    await chat.close();
  }
});

test('the stream opened after the delta replays rows already shown without doubling them', async () => {
  const chat = await visited();
  try {
    const later = [userSays(103, 'third question'), agentSays(104, 'third answer')];
    chat.answer(() => Response.json(detail({ running: true, reset: false, newest_event_id: 104, events: later })));
    await chat.mount();
    await chat.settle();
    // The stream replays the tail of the journal: rows of the cache, of the
    // delta, and one persisted between the delta and the subscription.
    await chat.stream([...TAIL_EVENTS.slice(1), ...later, agentSays(105, 'fourth answer')]);
    await chat.settle();
    for (const text of ['first answer', 'second answer', 'third answer', 'fourth answer']) {
      assert.equal(chat.count(text), 1, text);
    }
  } finally {
    await chat.close();
  }
});

test('rows the stream replays from what is already shown do not add to the cached size', async () => {
  const chat = await visited();
  try {
    const before = chatMissionCacheContents().bytes;
    const later = [userSays(103, 'third question'), agentSays(104, 'third answer')];
    const deltaBody = JSON.stringify(detail({ running: true, reset: false, newest_event_id: 104, events: later }));
    chat.answer(() => new Response(deltaBody, { headers: { 'content-type': 'application/json' } }));
    await chat.mount();
    await chat.settle();
    const fresh = agentSays(105, 'fourth answer');
    // The opening replay: two rows of the cache, the two of the delta, one new.
    await chat.stream([...TAIL_EVENTS.slice(1), ...later, fresh]);
    await chat.settle();
    // Twice more, as a reconnection replays the same tail.
    await chat.stream([...later, fresh]);
    await chat.settle();
    assert.equal(chat.count('fourth answer'), 1);
    await chat.unmount();
    const frame = JSON.stringify({ kind: 'event', missionId: 'm1', ...fresh });
    assert.equal(chatMissionCacheContents().bytes, before + deltaBody.length + frame.length);
  } finally {
    await chat.close();
  }
});

test('coming back during a preparation shows the agent working, with its stream open', async () => {
  const chat = await visited();
  try {
    chat.answer(() => Response.json(detail({ turn_preparing: true, reset: false, newest_event_id: null, events: [] })));
    await chat.mount();
    await chat.settle();
    assert.deepEqual(chat.reads, ['?after=102'], 'through the cache, not the tail page');
    assert.match(document.querySelector('textarea')?.placeholder ?? '', /Enter steers the agent/);
    await chat.stream([agentSays(103, 'the answer it was preparing')]);
    assert.match(chat.text(), /the answer it was preparing/);
  } finally {
    await chat.close();
  }
});

/* Google content (docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §6): read from the daemon, never from this cache. */
const GOOGLE_TOOL = 'mcp__google-gmail-01234567__get_thread';
const googleCall = (id: number) => ev(id, 'assistant', {
  type: 'assistant', message: { content: [{ type: 'tool_use', id: 'call-g', name: GOOGLE_TOOL, input: { thread_id: 't1' } }] },
});
const googleResult = (id: number, content: string, mark: Record<string, unknown>) => ev(id, 'user', {
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: 'call-g', content, timon_google: { source: 'google', account: '0123456789abcdef', service: 'gmail', ...mark } }] },
});
/** Opens the Google call's chip (tool calls are stacked by default): its body is the Google block. */
async function openGoogleCall(chat: Awaited<ReturnType<typeof chatDom>>) {
  const chip = document.querySelector<HTMLButtonElement>('.tool-chip');
  assert.ok(chip, 'the call is in the thread');
  const React = await import('react');
  await React.act(async () => { chip.click(); });
  await chat.settle();
  assert.ok(document.querySelector('.google-content'), 'drawn in the Google block');
}

test('a conversation holding Google content is read again from the daemon, not from the cache', async () => {
  const chat = await chatDom();
  try {
    chat.answer(() => Response.json(detail({
      has_more: false, oldest_event_id: 100,
      events: [userSays(100, 'my mail'), googleCall(101), googleResult(102, 'Invoice from ACME', { expires_at: Date.now() + 86_400_000 }), agentSays(103, 'you have one invoice')],
    })));
    await chat.mount();
    await chat.settle();
    await openGoogleCall(chat);
    assert.match(chat.text(), /Invoice from ACME/);
    await chat.unmount();
    assert.equal(hasCachedChatMission('m1'), false, 'not kept for the way back');
    chat.reads.length = 0;
    chat.answer(() => Response.json(detail({
      has_more: false, oldest_event_id: 100,
      events: [userSays(100, 'my mail'), googleCall(101), googleResult(102, 'Google content expired (30-day rule)', { expires_at: Date.now() - 1, erased_at: Date.now(), erased_reason: 'disconnected' }), agentSays(103, 'you have one invoice')],
    })));
    await chat.mount();
    await chat.settle();
    assert.deepEqual(chat.reads, ['?tail=40'], 'the tail page, where the disconnect erased it');
    await openGoogleCall(chat);
    assert.doesNotMatch(chat.text(), /Invoice from ACME/);
    assert.match(chat.text(), /Google content expired \(30-day rule\)/);
    assert.match(chat.text(), /you have one invoice/, 'the rest of the conversation stays');
  } finally {
    await chat.close();
  }
});

test('a Google result past its date is never drawn, even before the daemon erases it', async () => {
  const chat = await chatDom();
  try {
    chat.answer(() => Response.json(detail({
      has_more: false, oldest_event_id: 100,
      events: [userSays(100, 'my mail'), googleCall(101), googleResult(102, 'Invoice from ACME', { expires_at: Date.now() - 1 }), agentSays(103, 'done')],
    })));
    await chat.mount();
    await chat.settle();
    await openGoogleCall(chat);
    assert.doesNotMatch(chat.text(), /Invoice from ACME/);
    assert.match(chat.text(), /Google content expired/);
  } finally {
    await chat.close();
  }
});
