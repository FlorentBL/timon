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

/** A long conversation, so a page re-render has a real thread to reconcile. */
const THREAD = {
  running: false,
  turn_active: false,
  has_more: false,
  oldest_event_id: 1,
  events: Array.from({ length: 100 }, (_, i) => [
    userSays(i * 2 + 1, `Question ${i} from Alex about the garden`),
    agentSays(i * 2 + 2, `Answer ${i}: **Sable** and *Cannelle* go well together.\n\n- one\n- two`),
  ]).flat(),
};

/** `agentRead` holds the agent's details back: the chat stays not ready to send until it resolves. */
async function chatDom(opts: { thread?: typeof THREAD; agentRead?: Promise<void> } = {}) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/chat?mission=m1', pretendToBeVisual: true });
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of [
    'window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element',
    'Node', 'NodeFilter', 'DocumentFragment', 'MutationObserver', 'CustomEvent', 'Event',
    'localStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
  ] as const) install(key, dom.window[key]);
  install('CSS', { escape: (value: string) => value });
  install('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  install('EventSource', class { close() {} addEventListener() {} removeEventListener() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  // React reports every commit to this hook, as it does to its DevTools.
  const commits: Renders[] = [];
  let previous = new Set<Fiber>();
  install('__REACT_DEVTOOLS_GLOBAL_HOOK__', {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    checkDCE() {},
    onScheduleFiberRoot() {},
    onCommitFiberRoot(_id: number, root: { current: Fiber }) {
      const seen = new Set<Fiber>();
      commits.push(renderedIn(root, previous, seen));
      previous = seen;
    },
    onPostCommitFiberRoot() {},
    onCommitFiberUnmount() {},
  });
  const posts: string[] = [];
  install('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && typeof init.body === 'string') posts.push(init.body);
    if (url.startsWith('/api/ui/missions?')) return Response.json({ missions: [{ id: 'm1', agent: 'a', started_at: 1, last_event_at: 2, running: false }] });
    if (url.startsWith('/api/ui/missions/m1?')) return Response.json(opts.thread ?? THREAD);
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
  await React.act(async () => {
    root.render(
      React.createElement(AppRouterContext.Provider, { value: router as never },
        React.createElement(PathnameContext.Provider, { value: '/chat' },
          React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams('mission=m1') as never },
            React.createElement(WidgetHost, null, React.createElement(Chat, { forcedMission: 'm1', compact: true }))))),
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

test('the page sends what was typed, then the field and its stored draft are empty', async () => {
  const chat = await chatDom();
  try {
    for (const char of 'Prune') await chat.type(char);
    assert.equal(localStorage.length > 0, true, 'the draft is stored while typed');
    assert.equal(await chat.press('Enter'), true, 'Enter sends');
    await chat.settle();
    assert.ok(chat.posts.some((body) => body.includes('Prune')), 'the turn carries the typed text');
    assert.equal(chat.textarea().value, '');
    assert.equal([...Array(localStorage.length).keys()].some((i) => (localStorage.getItem(localStorage.key(i)!) ?? '').includes('Prune')), false,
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
