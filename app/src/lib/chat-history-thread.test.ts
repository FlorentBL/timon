/**
 * A chat opened on the last page of its journal (docs/MISSION-HISTORY-PAGES.md),
 * seen from the thread: the bind asks for the tail and replays its prelude,
 * "show older messages" reads the page before it once the loaded thread is all
 * mounted, an older card takes the resolution that came with the newer page,
 * and a deep link to an older permission reads back until the card is in.
 */
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { forgetAllChatMissions } from './chat-mission-cache';

// A chat left caches its conversation (chat-mission-cache.ts): each test
// opens m1 afresh, on its tail page.
afterEach(() => forgetAllChatMissions());

const ev = (id: number, type: string, payload: Record<string, unknown>) => ({ id, type, timestamp: id * 10, payload });
const userSays = (id: number, text: string) => ev(id, 'user', { type: 'user', message: { content: text } });
const agentSays = (id: number, text: string) => ev(id, 'assistant', { type: 'assistant', message: { content: [{ type: 'text', text }] } });
const permission = (id: number, perm: string) => ev(id, 'permission_request', { id: perm, tool_name: 'Bash', input: { command: `echo ${perm}` } });

const WAITING = permission(50, 'p-wait');
const TAIL = {
  running: false,
  turn_active: false,
  has_more: true,
  oldest_event_id: 100,
  events: [userSays(100, 'newest question'), agentSays(101, 'newest answer'), ev(102, 'permission_resolved', { id: 'p-old', behavior: 'allow' })],
  prelude: {
    session_id: 'sess-1', backend: null, model: null, observed_model: null,
    stats: { tok: 0, cost: 0 }, totals: { in: 0, out: 0 }, context_windows: {}, last_context_tokens: 0,
    last_human_text: null, todo_tool_uses: [], events: [WAITING],
  },
};
const OLDER = {
  running: false,
  turn_active: false,
  has_more: false,
  oldest_event_id: 10,
  events: [userSays(10, 'oldest question'), permission(11, 'p-old'), agentSays(12, 'old answer'), WAITING],
  resolutions: [ev(102, 'permission_resolved', { id: 'p-old', behavior: 'allow' })],
};

/** A test's own answer to a read of m1, or `undefined` for the default pages. */
type Answer = (url: URL) => Response | Promise<Response> | undefined;

async function chatDom(search: string, answer?: Answer, list?: (url: URL) => Response) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: `http://localhost/chat?${search}`, pretendToBeVisual: true });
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
  // The deep-link lookup escapes the id; jsdom has no `CSS` global.
  install('CSS', { escape: (value: string) => value });
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  install('matchMedia', media);
  Object.assign(dom.window, { matchMedia: media });
  install('DOMParser', dom.window.DOMParser);
  /** What scrolled into view, in order. */
  const revealed: string[] = [];
  dom.window.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { revealed.push(this.textContent ?? ''); };
  /** The mission's live stream, so that a test can push rows into it. */
  const listeners: Array<{ url: string; type: string; listener: (e: { data: string }) => void }> = [];
  install('EventSource', class {
    constructor(private url: string) {}
    close() {}
    addEventListener(type: string, listener: (e: { data: string }) => void) { listeners.push({ url: this.url, type, listener }); }
    removeEventListener() {}
  });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const reads: string[] = [];
  const lists: URLSearchParams[] = [];
  install('fetch', async (url: string) => {
    if (url.startsWith('/api/ui/missions?')) {
      const at = new URL(url, 'http://localhost');
      lists.push(at.searchParams);
      return list?.(at) ?? Response.json({ missions: [{ id: 'm1', agent: 'a', started_at: 1, last_event_at: 2, running: false }] });
    }
    if (url.startsWith('/api/ui/missions/m1?')) {
      reads.push(url);
      const own = answer?.(new URL(url, 'http://localhost'));
      if (own) return own;
      return Response.json(new URL(url, 'http://localhost').searchParams.has('before') ? OLDER : TAIL);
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
  const root = createRoot(document.getElementById('root')!);
  await React.act(async () => {
    root.render(
      React.createElement(AppRouterContext.Provider, { value: router as never },
        React.createElement(PathnameContext.Provider, { value: '/chat' },
          React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams(search) as never },
            React.createElement(WidgetHost, null, React.createElement(Chat, { forcedMission: 'm1', compact: true }))))),
    );
  });
  const settle = async () => {
    for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  await settle();
  return {
    React,
    reads,
    lists,
    settle,
    revealed,
    dom,
    async emit(type: string, data: unknown) {
      const own = listeners.filter((l) => l.type === type && l.url.startsWith('/api/ui/missions/m1/stream'));
      assert.ok(own.length, 'the mission is followed live');
      await React.act(async () => { own.at(-1)!.listener({ data: JSON.stringify(data) }); });
      await settle();
    },
    text: () => document.body.textContent ?? '',
    card: (id: string) => document.querySelector(`[data-perm-id="${id}"]`),
    olderButton: () => Array.from(document.querySelectorAll('button')).find((b) => /Show older messages/.test(b.textContent ?? '')),
    async close() {
      await React.act(async () => { root.unmount(); });
      setLocale(locale);
      dom.window.close();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
}

const position = (text: string, needle: string): number => {
  const at = text.indexOf(needle);
  assert.ok(at >= 0, `"${needle}" is in the thread`);
  return at;
};

test('the bind reads the tail and its prelude; "show older" reads the page before, in its place', async () => {
  const chat = await chatDom('mission=m1');
  try {
    assert.deepEqual(chat.reads, ['/api/ui/missions/m1?tail=40', '/api/ui/missions/m1?tail=300'], 'a screenful, then the last page');
    assert.match(chat.text(), /newest question/);
    assert.match(chat.text(), /newest answer/);
    assert.doesNotMatch(chat.text(), /oldest question/, 'the older page is not loaded yet');
    assert.ok(chat.card('p-wait'), 'a card still waiting, older than the page, comes with the prelude');
    assert.equal(chat.card('p-old'), null);
    const button = chat.olderButton();
    assert.ok(button, 'the thread says there is more');

    await chat.React.act(async () => { button.click(); });
    await chat.settle();

    assert.deepEqual(chat.reads.slice(2), ['/api/ui/missions/m1?tail=300&before=100']);
    const text = chat.text();
    assert.ok(position(text, 'oldest question') < position(text, 'old answer'));
    assert.ok(position(text, 'old answer') < position(text, 'newest question'), 'the older page goes above');
    assert.equal(document.querySelectorAll('[data-perm-id="p-wait"]').length, 1, 'the waiting card is not doubled');
    const old = chat.card('p-old');
    assert.ok(old, 'the older card is in');
    assert.match(old.textContent ?? '', /allowed/, 'with the resolution the newer page carried');
    assert.equal(chat.olderButton(), undefined, 'nothing more to read');
  } finally {
    await chat.close();
  }
});

test('a deep link to a permission older than the page reads back until the card is in', async () => {
  const chat = await chatDom('mission=m1&highlight=p-old');
  try {
    await chat.settle();
    assert.deepEqual(chat.reads, ['/api/ui/missions/m1?tail=40', '/api/ui/missions/m1?tail=300', '/api/ui/missions/m1?tail=300&before=100']);
    assert.ok(chat.card('p-old'), 'the linked card is mounted');
  } finally {
    await chat.close();
  }
});

/** The screenful a chat reads first (`tail=40`), then the whole last page. */
const SCREEN = { ...TAIL, oldest_event_id: 280, events: [userSays(280, 'latest question'), agentSays(281, 'latest answer')] };
const WHOLE = {
  running: false,
  turn_active: false,
  has_more: false,
  oldest_event_id: 1,
  events: [userSays(1, 'first question'), agentSays(2, 'first answer'), ...SCREEN.events],
};
const count = (text: string, needle: string): number => text.split(needle).length - 1;

test('a screenful is shown first, then the whole page replaces it without doubling a row', async () => {
  let release: (response: Response) => void = () => {};
  const chat = await chatDom('mission=m1', (url) => {
    const tail = url.searchParams.get('tail');
    if (tail === '40') return Response.json(SCREEN);
    if (tail === '300' && !url.searchParams.has('before')) return new Promise<Response>((resolve) => { release = resolve; });
    return undefined;
  });
  try {
    assert.deepEqual(chat.reads, ['/api/ui/missions/m1?tail=40', '/api/ui/missions/m1?tail=300']);
    assert.match(chat.text(), /latest answer/, 'the screenful is on screen while the whole page is read');
    assert.doesNotMatch(chat.text(), /first question/);

    release(Response.json(WHOLE));
    await chat.settle();
    const text = chat.text();
    assert.ok(position(text, 'first question') < position(text, 'latest question'), 'the older rows land above');
    assert.equal(count(text, 'latest question'), 1, 'the screenful is replaced, not added to');
    assert.equal(count(text, 'latest answer'), 1);
    assert.equal(chat.olderButton(), undefined, 'the whole page says there is nothing before it');
    assert.equal(chat.reads.length, 2, 'nothing else read');
  } finally {
    await chat.close();
  }
});

test('when the whole page cannot be read, the screenful stays and "show older" reads on from it', async () => {
  const chat = await chatDom('mission=m1', (url) => {
    const tail = url.searchParams.get('tail');
    if (tail === '40') return Response.json(SCREEN);
    if (tail === '300' && !url.searchParams.has('before')) return new Response('{}', { status: 500 });
    return undefined;
  });
  try {
    assert.match(chat.text(), /latest answer/);
    const button = chat.olderButton();
    assert.ok(button, 'the screenful says there is more');
    await chat.React.act(async () => { button.click(); });
    await chat.settle();
    assert.deepEqual(chat.reads.slice(2), ['/api/ui/missions/m1?tail=300&before=280']);
    assert.ok(position(chat.text(), 'oldest question') < position(chat.text(), 'latest question'));
  } finally {
    await chat.close();
  }
});

test('a daemon too old to page answers with the whole journal: one read', async () => {
  const journal = { running: false, turn_active: false, events: WHOLE.events };
  const chat = await chatDom('mission=m1', () => Response.json(journal));
  try {
    assert.deepEqual(chat.reads, ['/api/ui/missions/m1?tail=40']);
    assert.match(chat.text(), /first question/);
    assert.equal(count(chat.text(), 'latest answer'), 1);
  } finally {
    await chat.close();
  }
});

test('the mission list reads the rows a screen shows, then the whole list', async () => {
  const row = (id: string, at: number) => ({ id, agent: 'a', started_at: at, last_event_at: at, running: false });
  const chat = await chatDom('mission=m1', undefined, (url) => (url.searchParams.has('first')
    ? Response.json({ missions: [row('m1', 9)], partial: true })
    : Response.json({ missions: [row('m1', 9), row('m0', 1)] })));
  try {
    const [first, whole] = chat.lists;
    assert.equal(first?.get('first'), '30', 'the first read asks for a screenful');
    assert.equal(first?.get('limit'), '300', 'out of the same page');
    assert.ok(whole && !whole.has('first') && whole.get('limit') === '300', 'then the whole page');
    assert.ok(chat.lists.slice(2).every((q) => !q.has('first')), 'a list read whole is never cut back to its first rows');
  } finally {
    await chat.close();
  }
});

test('a daemon that ignores `first` answers with the whole list: no second read for it', async () => {
  const chat = await chatDom('mission=m1');
  try {
    assert.equal(chat.lists[0]?.get('first'), '30');
    assert.ok(chat.lists.slice(1).every((q) => !q.has('first')), 'whole at once: later reads ask for the whole list');
    assert.ok(chat.lists.length <= 2, `no completion read (${chat.lists.length} list reads)`);
  } finally {
    await chat.close();
  }
});

/* ── Find in the conversation ───────────────────────────────────── */

type Chat = Awaited<ReturnType<typeof chatDom>>;

/** 40 exchanges older than the tail page: more than the thread mounts. */
const LONG_OLDER = {
  ...OLDER,
  events: Array.from({ length: 40 }, (_, i) => [
    userSays(2 * i + 1, i === 0 ? "where is the needle" : `filler question ${i}`),
    agentSays(2 * i + 2, i === 1 ? "the **need**le, again" : `filler answer ${i}`),
  ]).flat(),
  resolutions: [],
};
const longHistory: Answer = (url) => (url.searchParams.has("before") ? Response.json(LONG_OLDER) : undefined);

const bar = () => document.querySelector<HTMLElement>("[data-chat-shell] [role=\"search\"]");
const counter = () => bar()?.querySelector("[aria-live]")?.textContent ?? "";
const inThread = () => document.querySelector<HTMLElement>("[data-msg-id]")!;

async function press(chat: Chat, target: Element, key: string, mods: { ctrlKey?: boolean; shiftKey?: boolean } = {}) {
  const event = new chat.dom.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods });
  await chat.React.act(async () => { target.dispatchEvent(event); });
  return event.defaultPrevented;
}

async function waitFor(chat: Chat, done: () => boolean, what: string) {
  for (let i = 0; i < 100 && !done(); i++) {
    await chat.React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }
  assert.ok(done(), `${what} (count: "${counter()}")`);
}

async function search(chat: Chat, query: string) {
  if (!bar()) await press(chat, inThread(), "f", { ctrlKey: true });
  const input = bar()!.querySelector("input")!;
  const setValue = Object.getOwnPropertyDescriptor(chat.dom.window.HTMLInputElement.prototype, "value")!.set!;
  await chat.React.act(async () => {
    setValue.call(input, query);
    input.dispatchEvent(new chat.dom.window.Event("input", { bubbles: true }));
  });
  return input;
}

test("find reads and searches the messages not loaded, and mounts the first match", async () => {
  const chat = await chatDom("mission=m1", longHistory);
  try {
    assert.doesNotMatch(chat.text(), /needle/);
    assert.ok(await press(chat, inThread(), "f", { ctrlKey: true }), "Ctrl+F is taken");
    assert.equal(document.activeElement, bar()!.querySelector("input"));
    assert.equal(chat.reads.length, 2, "nothing more is read before something is searched");

    await search(chat, "newest");
    await waitFor(chat, () => counter() === "1 / 2", "both messages of the tail");
    assert.deepEqual(chat.reads.slice(2), ["/api/ui/missions/m1?tail=300&before=100"]);
    assert.doesNotMatch(chat.text(), /filler/, "what was read to be searched is not mounted");

    await search(chat, "needle");
    await waitFor(chat, () => counter() === "1 / 2" && /where is the needle/.test(chat.text()), "the oldest match is shown");
    await waitFor(chat, () => chat.revealed.some((t) => t.includes("where is the needle")), "and scrolled to");
  } finally {
    await chat.close();
  }
});

test("find walks the matches both ways, wraps, and Escape closes the bar", async () => {
  const chat = await chatDom("mission=m1", longHistory);
  try {
    const input = await search(chat, "needle");
    await waitFor(chat, () => counter() === "1 / 2", "the first match");
    for (const [key, shiftKey, expected] of [
      ["Enter", false, "2 / 2"], ["Enter", false, "1 / 2"], ["Enter", true, "2 / 2"],
      ["F3", false, "1 / 2"], ["F3", true, "2 / 2"],
    ] as const) {
      await press(chat, input, key, { shiftKey });
      assert.equal(counter(), expected, `${shiftKey ? "Shift+" : ""}${key}`);
    }
    // A word the markdown splits over two elements is one match.
    await waitFor(chat, () => chat.revealed.at(-1)?.includes("need") === true, "scrolled to the second match");
    await press(chat, input, "Escape");
    assert.equal(bar(), null);
    await press(chat, inThread(), "F3");
    assert.ok(bar(), "F3 opens it too");
  } finally {
    await chat.close();
  }
});

test("messages arriving during a search are counted and do not move the current match", async () => {
  const chat = await chatDom("mission=m1", (url) => (url.searchParams.has("before")
    ? Response.json({ ...LONG_OLDER, running: true })
    : Response.json({ ...TAIL, running: true, turn_active: true })));
  try {
    const input = await search(chat, "needle");
    await waitFor(chat, () => counter() === "1 / 2", "the first match");
    await press(chat, input, "Enter");
    await waitFor(chat, () => counter() === "2 / 2", "the second");
    await waitFor(chat, () => chat.revealed.at(-1)?.includes("need") === true, "scrolled to it");
    await chat.settle();
    await chat.React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
    const moves = chat.revealed.length;
    // The match sits near the end: close enough to the bottom for the thread to follow, were no search on.
    const scroller = inThread().closest<HTMLElement>("[tabindex]")!;
    Object.defineProperty(scroller, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(scroller, "scrollTop", { value: 900, writable: true, configurable: true });
    await chat.React.act(async () => { scroller.dispatchEvent(new chat.dom.window.Event("scroll")); });

    await chat.emit("event_delta", { type: "assistant_delta", missionId: "m1", payload: { text: "a needle being written" } });
    await waitFor(chat, () => /not searched yet/.test(bar()!.textContent ?? ""), "the reply being written is announced");
    await chat.emit("event", agentSays(200, "one more needle"));
    await waitFor(chat, () => counter() === "2 / 3", "the new message is counted");
    assert.equal(chat.revealed.length, moves, "the view did not move");
    assert.equal(scroller.scrollTop, 900, "and did not follow the new message");
    await press(chat, input, "Escape");
    await chat.emit("event", agentSays(201, "after the search"));
    assert.equal(scroller.scrollTop, 1000, "closed, the thread follows again");
  } finally {
    await chat.close();
  }
});

const pause = (chat: Chat) => chat.React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
/** The long history of a mission still running: its live stream is followed. */
const liveHistory: Answer = (url) => (url.searchParams.has("before")
  ? Response.json({ ...LONG_OLDER, running: true })
  : Response.json({ ...TAIL, running: true, turn_active: true }));

test("asking again for the only match goes back to it at once, and a later reply does not", async () => {
  const chat = await chatDom("mission=m1", liveHistory);
  try {
    const input = await search(chat, "where is the");
    await waitFor(chat, () => counter() === "1 / 1" && chat.revealed.length > 0, "the only match, shown");
    for (const key of ["Enter", "F3"]) {
      await pause(chat);
      const before = chat.revealed.length;
      await press(chat, input, key);
      await waitFor(chat, () => chat.revealed.length > before, `${key} scrolls back to it`);
    }
    await pause(chat);
    const moves = chat.revealed.length;
    await chat.emit("event", agentSays(200, "something unrelated"));
    await pause(chat);
    assert.equal(chat.revealed.length, moves, "the view did not move");
  } finally {
    await chat.close();
  }
});

test("a match arriving after a search that found none is counted, not jumped to", async () => {
  const chat = await chatDom("mission=m1", liveHistory);
  try {
    const input = await search(chat, "haystack");
    await waitFor(chat, () => counter() === "No results", "nothing yet");
    const moves = chat.revealed.length;
    await chat.emit("event", agentSays(200, "a haystack"));
    await waitFor(chat, () => counter() === "– / 1", "counted");
    await pause(chat);
    assert.equal(chat.revealed.length, moves, "the view did not move");
    await press(chat, input, "Enter");
    await waitFor(chat, () => counter() === "1 / 1" && chat.revealed.length > moves, "asked for, it is shown");
  } finally {
    await chat.close();
  }
});

test("a thread that never stops changing does not hold the view back from a match", async () => {
  const chat = await chatDom("mission=m1", longHistory);
  let writing: ReturnType<typeof setInterval> | undefined;
  try {
    await search(chat, "newest");
    await waitFor(chat, () => counter() === "1 / 2", "both messages of the tail");
    // A reply being written repaints more often than the search waits to settle.
    const reply = document.createElement("div");
    inThread().closest("[tabindex]")!.append(reply);
    let written = 0;
    writing = setInterval(() => { reply.textContent = `writing ${written++}`; }, 33);
    await search(chat, "needle");
    await waitFor(chat, () => chat.revealed.some((t) => t.includes("where is the needle")), "scrolled to while the reply is written");
  } finally {
    clearInterval(writing);
    await chat.close();
  }
});

test("older messages that cannot be read leave a count marked partial, with a retry", async () => {
  let fail = true;
  const chat = await chatDom("mission=m1", (url) => (!url.searchParams.has("before") ? undefined
    : fail ? new Response("", { status: 500 }) : Response.json(LONG_OLDER)));
  try {
    await search(chat, "newest");
    await waitFor(chat, () => counter() === "1 / 2+", "marked partial");
    assert.match(bar()!.textContent ?? "", /could not be read/);
    fail = false;
    const retry = Array.from(bar()!.querySelectorAll("button")).find((b) => b.textContent === "Try again")!;
    await chat.React.act(async () => { retry.click(); });
    await waitFor(chat, () => counter() === "1 / 2", "complete once read");
    assert.doesNotMatch(bar()!.textContent ?? "", /could not be read/);
  } finally {
    await chat.close();
  }
});

test("Ctrl+F is left to a file preview that has the focus, and to whatever is outside the chat", async () => {
  const chat = await chatDom("mission=m1");
  try {
    const preview = document.createElement("div");
    preview.setAttribute("data-file-preview", "");
    preview.tabIndex = -1;
    document.querySelector("[data-chat-shell]")!.append(preview);
    preview.focus();
    assert.equal(await press(chat, preview, "f", { ctrlKey: true }), false, "the preview keeps it");
    assert.equal(bar(), null);
    preview.blur();

    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    assert.equal(await press(chat, elsewhere, "f", { ctrlKey: true }), false, "another island keeps it");
    // This chat is a grid cell (compact): with nothing focused, no cell takes the key.
    assert.equal(await press(chat, document.body, "F3"), false);
    assert.equal(bar(), null);
  } finally {
    await chat.close();
  }
});
