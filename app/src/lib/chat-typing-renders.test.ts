/**
 * Typing in the chat composer re-renders the composer, not the page.
 *
 * The page component holds the whole conversation (thread, rails, dialogs):
 * when a keystroke reached its state, React reconciled all of it for every
 * character. The test mounts the real chat on a long thread, types into the
 * field and reads, from React's own commit hook, which components rendered
 * for each keystroke.
 */
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { forgetAllChatMissions } from './chat-mission-cache';

afterEach(() => forgetAllChatMissions());

type Fiber = {
  tag: number;
  type: unknown;
  flags: number;
  child: Fiber | null;
  sibling: Fiber | null;
  selfBaseDuration?: number;
};

/** React's `PerformedWork` flag: the fiber ran its render in this commit. */
const PERFORMED_WORK = 1;

function fiberName(fiber: Fiber): string | null {
  const type = fiber.type as { displayName?: string; name?: string; type?: { name?: string }; render?: { name?: string } } | string | null;
  if (!type || typeof type === 'string') return null;
  return type.displayName || type.name || type.type?.name || type.render?.name || null;
}

type Renders = Map<string, { count: number; ms: number }>;

/**
 * Components that rendered in a commit, with their own render time.
 *
 * A subtree React skipped keeps the very fiber objects of the previous commit,
 * flags included, while a rendered fiber is its alternate (another object):
 * comparing with the fibers seen last time is how React's DevTools tells them
 * apart too.
 */
function renderedIn(root: { current: Fiber }, previous: Set<Fiber>, seen: Set<Fiber>): Renders {
  const out: Renders = new Map();
  const stack: Fiber[] = [root.current];
  while (stack.length) {
    const fiber = stack.pop()!;
    if (fiber.sibling) stack.push(fiber.sibling);
    seen.add(fiber);
    if (previous.has(fiber)) {
      // Untouched subtree: remember its fibers for the next commit, count nothing.
      const inner: Fiber[] = fiber.child ? [fiber.child] : [];
      while (inner.length) {
        const f = inner.pop()!;
        seen.add(f);
        if (f.sibling) inner.push(f.sibling);
        if (f.child) inner.push(f.child);
      }
      continue;
    }
    if (fiber.flags & PERFORMED_WORK) {
      const name = fiberName(fiber);
      if (name) {
        const entry = out.get(name) ?? { count: 0, ms: 0 };
        entry.count += 1;
        entry.ms += fiber.selfBaseDuration ?? 0;
        out.set(name, entry);
      }
    }
    if (fiber.child) stack.push(fiber.child);
  }
  return out;
}

const ev = (id: number, type: string, payload: Record<string, unknown>) => ({ id, type, timestamp: id * 10, payload });
const userSays = (id: number, text: string) => ev(id, 'user', { type: 'user', message: { content: text } });
const agentSays = (id: number, text: string) => ev(id, 'assistant', { type: 'assistant', message: { content: [{ type: 'text', text }] } });

/**
 * React's renderer attaches to the hook it finds when it first loads and keeps it for the whole file:
 * one hook object, handing each commit to the chat mounted at the time.
 */
let onCommit: ((root: { current: Fiber }) => void) | null = null;
const DEVTOOLS_HOOK = {
  supportsFiber: true,
  renderers: new Map(),
  inject: () => 1,
  checkDCE() {},
  onScheduleFiberRoot() {},
  onCommitFiberRoot(_id: number, root: { current: Fiber }) { onCommit?.(root); },
  onPostCommitFiberRoot() {},
  onCommitFiberUnmount() {},
};

/** The mission's live stream: what the page listens to, and a way to play a frame on it. */
class FakeStream {
  static opened: FakeStream[] = [];
  readyState = 1;
  onerror: (() => void) | null = null;
  private readonly listeners = new Map<string, Array<(e: { data: string }) => void>>();
  constructor(readonly url: string) { FakeStream.opened.push(this); }
  addEventListener(kind: string, listener: (e: { data: string }) => void) {
    this.listeners.set(kind, [...(this.listeners.get(kind) ?? []), listener]);
  }
  removeEventListener() {}
  close() { this.readyState = 2; }
  emit(kind: string, body: unknown) {
    for (const listener of this.listeners.get(kind) ?? []) listener({ data: JSON.stringify(body) });
  }
}

/** A long conversation, so a page re-render has a real thread to reconcile. */
const THREAD = {
  // The detail names its agent, as the daemon's does: the chat sends only once it knows who answers.
  agent_name: 'sable',
  running: false,
  turn_active: false,
  has_more: false,
  oldest_event_id: 1,
  events: Array.from({ length: 100 }, (_, i) => [
    userSays(i * 2 + 1, `Question ${i} from Alex about the garden`),
    agentSays(i * 2 + 2, `Answer ${i}: **Sable** and *Cannelle* go well together.\n\n- one\n- two`),
  ]).flat(),
};

/**
 * A stand-in for the browser's WebRTC, enough for a GPT-Live session to open:
 * `receive` plays an event from OpenAI.
 */
function fakeWebRtc() {
  let onMessage: ((event: { data: string }) => void) | null = null;
  const channel = {
    readyState: 'open',
    close() {},
    addEventListener(type: string, listener: (event: { data: string }) => void) { if (type === 'message') onMessage = listener; },
  };
  class FakePeer {
    iceGatheringState = 'complete';
    localDescription: { sdp: string } | null = null;
    addEventListener() {}
    removeEventListener() {}
    addTrack() {}
    createDataChannel() { return channel; }
    async createOffer() { return { type: 'offer', sdp: 'offer' }; }
    async setLocalDescription() { this.localDescription = { sdp: 'offer' }; }
    async setRemoteDescription() {}
    close() {}
  }
  const stream = { getAudioTracks: () => [], getTracks: () => [] };
  return {
    globals: {
      RTCPeerConnection: FakePeer,
      MediaStream: class {},
      Audio: class { autoplay = false; srcObject: unknown = null; play() { return Promise.resolve(); } },
      mediaDevices: { getUserMedia: async () => stream },
    },
    receive(event: Record<string, unknown>) { onMessage?.({ data: JSON.stringify(event) }); },
  };
}

const transcribed = (speaker: 'input' | 'output', text: string, start_ms: number) => ({
  type: `${speaker}_transcript.added`, start_ms, end_ms: start_ms + 200, item: { id: `${speaker}_${start_ms}`, text },
});

/**
 * `agentRead` holds the agent's details back: the chat stays not ready to send until it resolves.
 * `search` opens the chat on another address than mission m1: no mission is listed then.
 */
async function chatDom(opts: {
  thread?: typeof THREAD;
  agentRead?: Promise<void>;
  live?: ReturnType<typeof fakeWebRtc>;
  search?: string;
  /** Browser speech recognition, for dictation. */
  speech?: unknown;
  /** A phone: touch pointer, 390 px wide, the full (not compact) chat. */
  phone?: boolean;
  /** What reading m1 again answers once an edit rewound it. */
  afterRewind?: () => Response;
} = {}) {
  const search = opts.search ?? 'mission=m1';
  const onM1 = opts.search === undefined;
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: `http://localhost/chat${search ? `?${search}` : ''}`, pretendToBeVisual: true });
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of [
    'window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element',
    'Node', 'NodeFilter', 'DocumentFragment', 'DOMParser', 'MutationObserver', 'CustomEvent', 'Event',
    'localStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
  ] as const) install(key, dom.window[key]);
  install('CSS', { escape: (value: string) => value });
  install('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  FakeStream.opened = [];
  install('EventSource', FakeStream);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  install('FileReader', dom.window.FileReader);
  if (opts.speech) Object.defineProperty(dom.window, 'SpeechRecognition', { value: opts.speech, configurable: true });
  if (opts.phone) {
    const phoneMedia = (query: string) => ({
      matches: /pointer: coarse|hover: none|max-width/.test(query),
      addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    });
    install('matchMedia', phoneMedia);
    Object.defineProperty(dom.window, 'matchMedia', { value: phoneMedia, configurable: true });
    Object.defineProperty(dom.window, 'innerWidth', { value: 390, configurable: true });
    // jsdom lays nothing out: every box measures a phone's width, so the chat lays itself out narrow.
    install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    dom.window.HTMLElement.prototype.getBoundingClientRect = () =>
      ({ width: 390, height: 800, top: 0, left: 0, right: 390, bottom: 800, x: 0, y: 0, toJSON() { return this; } });
  }
  if (opts.live) {
    // jsdom has no WebGL: the live sphere's 3D scene is left out, the session itself is not.
    const { createRequire } = await import('node:module');
    const nodeRequire = createRequire(resolve('src/lib/chat-typing-renders.test.ts'));
    const sphere = nodeRequire.resolve('../components/cockpit/voice-sphere');
    nodeRequire.cache[sphere] = { id: sphere, filename: sphere, loaded: true, exports: { __esModule: true, default: () => null } } as unknown as NodeJS.Module;
    const { mediaDevices, ...rest } = opts.live.globals;
    for (const [key, value] of Object.entries(rest)) install(key, value);
    Object.defineProperty(dom.window.navigator, 'mediaDevices', { value: mediaDevices, configurable: true });
    // The live sphere asks the window itself about reduced motion.
    Object.defineProperty(dom.window, 'matchMedia', { value: globalThis.matchMedia, configurable: true });
  }
  // React reports every commit to this hook, as it does to its DevTools.
  const commits: Renders[] = [];
  let previous = new Set<Fiber>();
  onCommit = (root) => {
    const seen = new Set<Fiber>();
    commits.push(renderedIn(root, previous, seen));
    previous = seen;
  };
  install('__REACT_DEVTOOLS_GLOBAL_HOOK__', DEVTOOLS_HOOK);
  const posts: string[] = [];
  const postUrls: string[] = [];
  let rewound = false;
  install('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') postUrls.push(url);
    if (init?.method === 'POST' && typeof init.body === 'string') posts.push(init.body);
    if (url.startsWith('/api/ui/missions?')) return Response.json({ missions: onM1 ? [{ id: 'm1', agent: 'a', started_at: 1, last_event_at: 2, running: false }] : [] });
    if (url.startsWith('/api/ui/missions/latest?') && !onM1) return Response.json({ mission: null });
    if (url === '/api/ui/missions/m1/rewind' && opts.afterRewind) {
      rewound = true;
      return Response.json({ restored: { text: 'Old question from Alex', images: [] } });
    }
    if (url.startsWith('/api/ui/missions/m1?') && rewound && opts.afterRewind) return opts.afterRewind();
    if (url.startsWith('/api/ui/missions/m1?')) return Response.json(opts.thread ?? THREAD);
    if (url.startsWith('/api/ui/gpt-live/status') && opts.live) return Response.json({ enabled: true });
    if (url === '/api/ui/gpt-live/codex/calls') return Response.json({ callId: 'call-1', sdp: 'answer' }, { status: 201 });
    // The long poll of a call: nothing ever happens on the daemon side.
    if (url.startsWith('/api/ui/gpt-live/codex/calls/call-1/events')) return new Promise<Response>(() => {});
    if (url.startsWith('/api/ui/auth/me')) return Response.json({ user: { id: 'u-alex', email: 'alex@example.com', name: 'Alex', status: 'active', is_superadmin: false, created_at: 1, last_login_at: null, avatar_url: null } });
    if (url.startsWith('/api/ui/agents/')) await opts.agentRead;
    if (url.startsWith('/api/ui/skills')) return Response.json({ skills: [{ id: 'indigo-notes', title: 'Indigo notes', source: 'timon' }] });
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
  const chat = React.createElement(WidgetHost, null, React.createElement(Chat, { forcedMission: onM1 ? 'm1' : undefined, compact: !opts.phone }));
  // The full chat (not compact) paints its theme-aware parts too.
  const { ThemeProvider } = await import('../components/theme-provider');
  const themed = opts.phone ? React.createElement(ThemeProvider, { initialScheme: 'dark', children: chat }) : chat;
  await React.act(async () => {
    root.render(
      React.createElement(AppRouterContext.Provider, { value: router as never },
        React.createElement(PathnameContext.Provider, { value: '/chat' },
          React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams(search) as never }, themed))),
    );
  });
  const settle = async () => {
    for (let i = 0; i < 8; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  await settle();
  const textarea = () => document.querySelector('textarea') as HTMLTextAreaElement;
  const valueSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!;
  return {
    React,
    commits,
    posts,
    postUrls,
    valueSetter,
    textarea,
    settle,
    /** A key pressed in the field; true when the composer took it. */
    async press(key: string) {
      const event = new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      await React.act(async () => { textarea().dispatchEvent(event); });
      return event.defaultPrevented;
    },
    /** Types one character at the end, as the browser does: value, then `input`. */
    async type(char: string) {
      const ta = textarea();
      await React.act(async () => {
        valueSetter.call(ta, ta.value + char);
        ta.setSelectionRange(ta.value.length, ta.value.length);
        ta.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    },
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

test('a keystroke renders the composer, never the chat page nor its thread', async () => {
  const chat = await chatDom();
  try {
    assert.match(document.body.textContent ?? '', /Answer 99/, 'the long thread is on screen');
    const totals = new Map<string, { count: number; ms: number }>();
    const word = 'Indigo et Mousse';
    for (const char of word) {
      chat.commits.length = 0;
      await chat.type(char);
      for (const commit of chat.commits) {
        for (const [name, { count, ms }] of commit) {
          const entry = totals.get(name) ?? { count: 0, ms: 0 };
          entry.count += count;
          entry.ms += ms;
          totals.set(name, entry);
        }
      }
    }
    assert.equal(chat.textarea().value, word, 'every character reached the field');
    if (process.env.TIMON_TYPING_PROFILE) {
      const rows = [...totals].sort((a, b) => b[1].ms - a[1].ms).slice(0, 40);
      const sum = [...totals.values()].reduce((s, e) => s + e.ms, 0);
      console.log(`per keystroke: ${(sum / word.length).toFixed(2)} ms over ${totals.size} components`);
      for (const [name, { count, ms }] of rows) console.log(`${name}\t${(count / word.length).toFixed(1)}\t${(ms / word.length).toFixed(3)} ms`);
    }
    assert.equal(totals.get('ChatClient'), undefined, 'the page did not render');
    assert.equal(totals.get('Message'), undefined, 'no bubble rendered');
    assert.ok(totals.get('ChatComposer'), 'the composer did');
  } finally {
    await chat.close();
  }
});

/** The same long thread, with a turn running: the page opens the mission's stream. */
const LIVE_THREAD = { ...THREAD, running: true, turn_active: true };

async function liveStream(chat: Awaited<ReturnType<typeof chatDom>>) {
  const { waitUntil } = await import('./test-wait');
  const stream = FakeStream.opened.find((s) => s.url.startsWith('/api/ui/missions/m1/stream'));
  assert.ok(stream, 'the mission stream is open');
  // The text is painted frame by frame, at a pace that asks the window about reduced motion.
  Object.defineProperty(window, 'matchMedia', { value: matchMedia, configurable: true });
  const play = (kind: string, body: unknown) => chat.React.act(async () => { stream.emit(kind, body); });
  const body = () => document.body.textContent ?? '';
  return {
    /** A fragment of the text being written, then the wait until it is painted. */
    async delta(text: string, shown: string, mode: 'append' | 'replace' = 'append') {
      await play('event_delta', { type: 'assistant_delta', missionId: 'm1', payload: { text, mode } });
      await waitUntil(chat.React.act, () => body().includes(shown), `"${shown}" painted`);
    },
    play,
    body,
    until: (condition: () => boolean, what: string) => waitUntil(chat.React.act, condition, what),
  };
}

const occurrences = (text: string, part: string) => text.split(part).length - 1;

test('streamed text shows in one provisional bubble, which the final message replaces once', async () => {
  const chat = await chatDom({ thread: LIVE_THREAD });
  try {
    const live = await liveStream(chat);
    await live.delta('Mousse and ', 'Mousse and');
    await live.delta('Prune share 🌱 the plot.', 'Mousse and Prune share 🌱 the plot.');
    assert.equal(occurrences(live.body(), 'Mousse and Prune'), 1);
    await live.delta('Cannelle waters it.', 'Cannelle waters it.', 'replace');
    assert.equal(occurrences(live.body(), 'Mousse and Prune'), 0, 'a replaced fragment is gone');
    await live.delta(' | a | b |\n|---|---|\n| 1 | 2 |', '12');
    await live.play('event', { id: 900, type: 'assistant', timestamp: 9_000, payload: agentSays(900, 'Cannelle waters it every morning.').payload });
    await live.until(() => live.body().includes('Cannelle waters it every morning.'), 'the final message');
    assert.equal(occurrences(live.body(), 'Cannelle waters it'), 1, 'the provisional bubble left with its text');
    await live.delta('Indigo next.', 'Indigo next.');
    await live.play('turn_complete', {});
    await live.until(() => !live.body().includes('Indigo next.'), 'the bubble of an ended turn to go');
  } finally {
    await chat.close();
  }
});

test('a streamed fragment renders its bubble, never the chat page nor its thread', async () => {
  const chat = await chatDom({ thread: LIVE_THREAD });
  try {
    const live = await liveStream(chat);
    await live.delta('Mousse', 'Mousse');
    chat.commits.length = 0;
    let shown = 'Mousse';
    for (const word of [' plants', ' Indigo', ' beans', ' beside', ' the', ' Sable', ' path', ' and', ' waits', '.']) {
      shown += word;
      await live.delta(word, shown);
    }
    const renders = (name: string) => chat.commits.reduce((n, commit) => n + (commit.get(name)?.count ?? 0), 0);
    assert.ok(renders('StreamingMarkdown') >= 10, `the bubble followed the text (${renders('StreamingMarkdown')} renders)`);
    assert.equal(renders('ChatClient'), 0, 'the page did not render');
    assert.equal(renders('Message'), 0, 'no stable bubble rendered');
  } finally {
    await chat.close();
  }
});

test('a voice call renders the page once for new words of the voice, never for words not shown', async () => {
  const live = fakeWebRtc();
  const chat = await chatDom({ live });
  try {
    const start = document.querySelector<HTMLButtonElement>('button[aria-label="Start a voice conversation (GPT-Live)"]');
    assert.ok(start, 'the composer offers GPT-Live');
    await chat.React.act(async () => { start.click(); });
    await chat.settle();
    const { waitUntil } = await import('./test-wait');
    const shows = (text: string) => waitUntil(chat.React.act, () => (document.body.textContent ?? '').includes(text), `"${text}"`);
    let at = 0;
    const hear = (speaker: 'input' | 'output', text: string) => chat.React.act(async () => { live.receive(transcribed(speaker, text, at += 200)); });
    const renders = (name: string) => chat.commits.reduce((n, commit) => n + (commit.get(name)?.count ?? 0), 0);
    await chat.React.act(async () => { live.receive({ type: 'session.started' }); });

    await hear('input', 'Indigo');
    await chat.settle();
    chat.commits.length = 0;
    for (const word of [' and', ' Mousse', ' sleep']) await hear('input', word);
    await chat.settle();
    assert.equal(renders('ChatClient'), 0, 'the page did not render for a sentence it does not show yet');

    // An answer long enough, well after the sentence: both go on screen.
    at += 2_000;
    let shown = 'Sable and Cannelle go well together';
    await hear('output', shown);
    await shows('Indigo and Mousse sleep');
    await chat.settle();
    for (const word of [' walks', ' in', ' the', ' garden']) {
      shown += word;
      chat.commits.length = 0;
      await hear('output', word);
      await shows(shown);
      assert.equal(renders('ChatClient'), 1, `one page render for "${word}"`);
      assert.equal(renders('Message'), 1, 'only the bubble being said rendered');
    }
  } finally {
    await chat.close();
  }
});

test('during a voice call the composer recedes, and reads in full while something is written', async () => {
  const chat = await chatDom({ live: fakeWebRtc() });
  try {
    const dock = () => document.querySelector('[data-composer-dock]')!;
    const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!;
    assert.equal(dock().getAttribute('data-voice-call'), null, 'nothing changes outside a call');
    await chat.React.act(async () => { button('Start a voice conversation').click(); });
    await chat.settle();
    assert.equal(dock().getAttribute('data-voice-call'), 'quiet');
    assert.ok(document.querySelector('[data-voice-stage]'), 'the sphere is up');
    await chat.type('a');
    assert.equal(dock().getAttribute('data-voice-call'), 'writing');

    const hangUp = document.querySelector<HTMLButtonElement>('[data-voice-keep]')!;
    assert.equal(hangUp.getAttribute('aria-pressed'), 'true', 'the button that stays in full ends the call');
    assert.equal(hangUp.closest('[data-voice-fade]'), null, 'no faded box holds it');
    assert.ok(document.querySelector('textarea')!.hasAttribute('data-voice-fade'));

    await chat.React.act(async () => { hangUp.click(); });
    await chat.settle();
    assert.equal(dock().getAttribute('data-voice-call'), null);
  } finally {
    await chat.close();
  }
});

test('the page sends what was typed, then the field and its stored draft are empty', async () => {
  const chat = await chatDom();
  try {
    for (const char of 'Prune') await chat.type(char);
    // The prompt history keeps sent prompts on purpose: only drafts count here.
    const drafts = () => [...Array(localStorage.length).keys()].map((i) => localStorage.key(i)!)
      .filter((key) => key.startsWith('timon.composer-draft.'));
    assert.equal(drafts().length > 0, true, 'the draft is stored while typed');
    assert.equal(await chat.press('Enter'), true, 'Enter sends');
    await chat.settle();
    assert.ok(chat.posts.some((body) => body.includes('Prune')), 'the turn carries the typed text');
    assert.equal(chat.textarea().value, '');
    assert.equal(drafts().some((key) => (localStorage.getItem(key) ?? '').includes('Prune')), false,
      'sending leaves no draft behind');
  } finally {
    await chat.close();
  }
});

test('a retry asked for before the chat is ready is dropped: the next Enter sends the draft, not the old turn', async () => {
  let release!: () => void;
  const agentRead = new Promise<void>((resolve) => { release = resolve; });
  const thread = {
    ...THREAD,
    events: [userSays(1, 'Old question from Alex'), ev(2, 'turn_retry_abandoned', { type: 'turn_retry_abandoned', reason: 'unreachable' })],
  };
  const chat = await chatDom({ thread, agentRead });
  try {
    const retry = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Retry');
    assert.ok(retry, 'the exhausted turn offers a retry');
    assert.equal(document.querySelector<HTMLElement>('[data-composer-dock]')?.dataset.sendReady, 'false');
    await chat.React.act(async () => { retry.click(); });
    await chat.settle();
    assert.equal(chat.posts.length, 0, 'nothing leaves before ready');

    release();
    await chat.settle();
    assert.equal(document.querySelector<HTMLElement>('[data-composer-dock]')?.dataset.sendReady, 'true');
    for (const char of 'Mousse') await chat.type(char);
    assert.equal(await chat.press('Enter'), true);
    await chat.settle();
    assert.ok(chat.posts.some((body) => body.includes('Mousse')), 'the draft goes out');
    assert.equal(chat.posts.some((body) => body.includes('Old question')), false, 'the refused retry does not');
  } finally {
    release();
    await chat.close();
  }
});

test('the slash menu follows the caret and Enter picks the skill instead of sending', async () => {
  const chat = await chatDom();
  try {
    const offered = () => Array.from(document.querySelectorAll('li button')).some((b) => (b.textContent ?? '').startsWith('/indigo-notes'));
    for (const char of 'Sable /indi') await chat.type(char);
    assert.ok(offered(), 'the menu offers the skill');
    assert.equal(await chat.press('Enter'), true);
    await chat.settle();
    assert.equal(chat.textarea().value, 'Sable /indigo-notes ');
    assert.equal(chat.posts.some((body) => body.includes('indigo')), false, 'nothing was sent');
    assert.equal(offered(), false, 'the menu closed');
  } finally {
    await chat.close();
  }
});

test('a lone slash loads the skills and lists them', async () => {
  const chat = await chatDom();
  try {
    await chat.type('/');
    await chat.settle();
    const listed = Array.from(document.querySelectorAll('li button')).map((b) => b.textContent ?? '');
    assert.ok(listed.some((text) => text.startsWith('/indigo-notes')), 'the skills list is on screen');
  } finally {
    await chat.close();
  }
});

test('the field grows with the draft', async () => {
  const chat = await chatDom();
  try {
    const ta = chat.textarea();
    // jsdom lays nothing out: the content height follows the text length here.
    Object.defineProperty(ta, 'scrollHeight', { configurable: true, get: () => 20 + ta.value.length });
    for (const char of 'Cannelle') await chat.type(char);
    assert.equal(ta.style.height, `${20 + 'Cannelle'.length}px`);
  } finally {
    await chat.close();
  }
});

test('a voice request handed over before the chat is ready is answered at once, never with a later typed turn', async () => {
  let release!: () => void;
  const agentRead = new Promise<void>((resolve) => { release = resolve; });
  const live = fakeWebRtc();
  const chat = await chatDom({ agentRead, live });
  try {
    const start = document.querySelector<HTMLButtonElement>('button[aria-label="Start a voice conversation (GPT-Live)"]');
    assert.ok(start, 'the composer offers GPT-Live');
    await chat.React.act(async () => { start.click(); });
    await chat.settle();
    await chat.React.act(async () => {
      live.receive({ type: 'session.started' });
      live.receive(transcribed('input', 'Ask Indigo about the garden', 0));
      live.receive({ type: 'delegation.created', offset_ms: 400, item: { id: 'd1', target: 'client', content: [{ type: 'input_text', text: 'Ask Indigo about the garden' }] } });
    });
    await chat.settle();
    const replies = () => chat.posts.map((body) => JSON.parse(body) as { delegationId?: string; text?: string }).filter((body) => body.delegationId === 'd1');
    assert.equal(replies().length, 1, 'GPT-Live hears at once that the chat cannot send yet');
    assert.equal(replies()[0]!.text, 'You can send once the conversation is loaded');
    assert.equal(chat.posts.some((body) => body.includes('Ask Indigo')), false, 'the request did not reach the mission');

    release();
    await chat.settle();
    for (const char of 'Mousse') await chat.type(char);
    assert.equal(await chat.press('Enter'), true);
    await chat.settle();
    assert.ok(chat.posts.some((body) => body.includes('Mousse')), 'the typed turn goes out');
    assert.equal(replies().length, 1, 'nothing more is read aloud for the refused request');
  } finally {
    release();
    await chat.close();
  }
});

test('an edit sent before the chat is ready is refused: nothing is cut and the new text stays in its box', async () => {
  let release!: () => void;
  const agentRead = new Promise<void>((resolve) => { release = resolve; });
  const thread = {
    ...THREAD,
    owner: { id: 'u-alex', name: 'Alex' },
    events: [userSays(1, 'Old question from Alex'), agentSays(2, 'Old answer')],
  };
  const chat = await chatDom({ thread, agentRead });
  try {
    // The account is read once per page: read it again now that the fixture answers Alex.
    const { refreshMe } = await import('../hooks/use-me');
    await chat.React.act(async () => { await refreshMe(); });
    await chat.settle();
    const editButton = document.querySelector<HTMLButtonElement>('button[aria-label="Edit"]');
    assert.ok(editButton, 'Alex may edit their own message');
    await chat.React.act(async () => { editButton.click(); });
    const box = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit"]');
    assert.ok(box(), 'the editor opens');
    await chat.React.act(async () => {
      chat.valueSetter.call(box()!, 'New question from Alex');
      box()!.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    const send = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Send');
    assert.ok(send);
    await chat.React.act(async () => { send.click(); });
    await chat.settle();
    assert.equal(chat.postUrls.some((url) => url.includes('/rewind')), false, 'the thread is not cut');
    assert.equal(chat.posts.some((body) => body.includes('New question')), false, 'nothing is sent');
    assert.equal(box()?.value, 'New question from Alex', 'the edited text waits in its box');
  } finally {
    release();
    await chat.close();
  }
});

test('an edit whose reload fails never sends the new text to a conversation of its own', async () => {
  const thread = {
    ...THREAD,
    owner: { id: 'u-alex', name: 'Alex' },
    events: [userSays(1, 'Old question from Alex'), agentSays(2, 'Old answer')],
  };
  let reloadFails = true;
  // The full chat, which a conversation can be reopened in.
  const chat = await chatDom({
    thread,
    phone: true,
    afterRewind: () => (reloadFails ? new Response('boom', { status: 500 }) : Response.json({ ...thread, events: [] })),
  });
  try {
    const { refreshMe } = await import('../hooks/use-me');
    await chat.React.act(async () => { await refreshMe(); });
    await chat.settle();
    const editButton = document.querySelector<HTMLButtonElement>('button[aria-label="Edit"]');
    assert.ok(editButton, 'Alex may edit their own message');
    await chat.React.act(async () => { editButton.click(); });
    const box = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit"]');
    assert.ok(box, 'the editor opens');
    await chat.React.act(async () => {
      chat.valueSetter.call(box, 'New question from Alex');
      box.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    const send = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Send');
    assert.ok(send);
    await chat.React.act(async () => { send.click(); });
    await chat.settle();
    assert.ok(chat.postUrls.includes('/api/ui/missions/m1/rewind'), 'the thread was cut');
    assert.equal(chat.postUrls.includes('/api/ui/missions'), false, 'no new conversation');
    assert.equal(chat.posts.some((body) => body.includes('New question')), false, 'the new text is not sent anywhere');
    assert.equal(chat.textarea().value, 'New question from Alex', 'the new text waits in the field');
    // The conversation loads again: reopened, it still holds the new text, and nothing started elsewhere.
    reloadFails = false;
    const { announceBrowserAnnotationsPosted } = await import('./browser-panel-bus');
    await chat.React.act(async () => { announceBrowserAnnotationsPosted({ agent: 'sable', missionId: 'm1' }); });
    await chat.settle();
    assert.equal(chat.textarea().value, 'New question from Alex', 'the reopened conversation holds the new text');
    assert.equal(chat.postUrls.includes('/api/ui/missions'), false, 'still no new conversation');
  } finally {
    await chat.close();
  }
});

const emptyState = () => Array.from(document.querySelectorAll('p'))
  .find((p) => /^(No messages in this mission|New conversation\. Type a message to start\.)/.test(p.textContent ?? ''));

test('a chat with no agent and no mission shows its empty state once opened', async () => {
  const chat = await chatDom({ search: '' });
  try {
    assert.ok(emptyState(), 'the empty state is on screen');
  } finally {
    await chat.close();
  }
});

test('an agent with no conversation yet shows the new-conversation state', async () => {
  const chat = await chatDom({ search: 'agent=sable' });
  try {
    assert.equal(emptyState()?.textContent, 'New conversation. Type a message to start.');
  } finally {
    await chat.close();
  }
});

/** The browser's speech recognition: `say` plays what it heard. */
function fakeSpeech() {
  type Handler = ((event: unknown) => void) | null;
  const heard: { instance: { onresult: Handler; onend: Handler } | null } = { instance: null };
  class FakeRecognition {
    lang = '';
    continuous = false;
    interimResults = false;
    onstart: Handler = null;
    onresult: Handler = null;
    onerror: Handler = null;
    onend: Handler = null;
    constructor() { heard.instance = this; }
    start() { this.onstart?.({}); }
    stop() { this.onend?.({}); }
    abort() { this.onend?.({}); }
  }
  return {
    Recognition: FakeRecognition,
    say(text: string) {
      const result = Object.assign([{ transcript: text, confidence: 1 }], { isFinal: true });
      heard.instance?.onresult?.({ resultIndex: 0, results: [result] });
    },
  };
}

test('dictation writes what was heard into the field', async () => {
  const speech = fakeSpeech();
  const chat = await chatDom({ speech: speech.Recognition });
  try {
    // The mic shares its place with the send button: it is offered on an empty field.
    const mic = document.querySelector<HTMLButtonElement>('button[aria-label="Dictate a message"]');
    assert.ok(mic, 'the composer offers dictation');
    await chat.React.act(async () => { mic.click(); });
    await chat.React.act(async () => { speech.say('Ask Indigo about the garden'); });
    assert.equal(chat.textarea().value, 'Ask Indigo about the garden');
    const stop = document.querySelector<HTMLButtonElement>('button[aria-label="Stop dictation"]');
    assert.ok(stop, 'the mic button now stops the dictation');
    await chat.React.act(async () => { stop.click(); });
    assert.ok(!document.querySelector('button[aria-label="Stop dictation"]'), 'the dictation ended');
    assert.ok(document.querySelector('button[aria-label="Send"]'), 'the dictated words are ready to send');
  } finally {
    await chat.close();
  }
});

/** A file event the browser would fire on the field, carrying `file`. */
function fileEvent(type: 'paste' | 'drop', file: File) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  const transfer = type === 'paste'
    ? { clipboardData: { items: [{ kind: 'file', getAsFile: () => file }], getData: () => '' } }
    : { dataTransfer: { types: ['Files'], files: [file] } };
  for (const [key, value] of Object.entries(transfer)) Object.defineProperty(event, key, { value });
  return event;
}

for (const gesture of ['paste', 'drop'] as const) {
  test(`a file ${gesture === 'paste' ? 'pasted into' : 'dropped on'} the field goes out with the next message`, async () => {
    const chat = await chatDom();
    try {
      const file = new window.File([`Notes from Prune (${gesture})`], `prune-${gesture}.txt`, { type: 'text/plain' });
      await chat.React.act(async () => { chat.textarea().dispatchEvent(fileEvent(gesture, file)); });
      await chat.settle();
      assert.match(document.body.textContent ?? '', new RegExp(`prune-${gesture}\\.txt`), 'the file waits beside the field');
      for (const char of 'For Mousse') await chat.type(char);
      assert.equal(await chat.press('Enter'), true);
      await chat.settle();
      const turn = chat.posts.find((body) => body.includes('For Mousse'));
      assert.ok(turn, 'the message goes out');
      assert.match(turn, new RegExp(`"name":"prune-${gesture}\\.txt"`), 'with the file');
    } finally {
      await chat.close();
    }
  });
}

test('the field keeps the focus after a send, ready for the next message', async () => {
  const chat = await chatDom();
  try {
    const field = chat.textarea();
    field.focus();
    for (const char of 'Alex') await chat.type(char);
    assert.equal(await chat.press('Enter'), true);
    await chat.settle();
    assert.ok(chat.posts.some((body) => body.includes('Alex')));
    assert.equal(chat.textarea(), field, 'the same field, not a new one');
    assert.equal(document.activeElement, field, 'the focus is still in the field');
  } finally {
    await chat.close();
  }
});

test('on a phone, Enter breaks the line and the send button sends', async () => {
  const chat = await chatDom({ phone: true });
  try {
    for (const char of 'Hello Cannelle') await chat.type(char);
    assert.equal(await chat.press('Enter'), false, 'Enter is left to the keyboard: a new line');
    await chat.settle();
    assert.equal(chat.posts.some((body) => body.includes('Hello Cannelle')), false);
    const send = document.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
    assert.ok(send, 'the send button is on screen');
    await chat.React.act(async () => { send.click(); });
    await chat.settle();
    assert.ok(chat.posts.some((body) => body.includes('Hello Cannelle')), 'the message goes out');
    assert.equal(chat.textarea().value, '');
  } finally {
    await chat.close();
  }
});
