/**
 * A permission card for ONE shell line (`shell_command` on the request) reads
 * like a command the agent asks to run: its title, the command alone on its
 * line, the agent's description under the title, the paste button, and no raw
 * JSON input. A card without `shell_command` (a multi-line command) keeps the
 * generic rendering, and a decided card keeps its command readable.
 */
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { forgetAllChatMissions } from './chat-mission-cache';

afterEach(() => forgetAllChatMissions());

const ev = (id: number, type: string, payload: Record<string, unknown>) => ({ id, type, timestamp: id * 10, payload });
const SHELL = { command: 'npm test -- src/a.test.ts', description: 'Run the tests of the reader', timeout: 600000 };
const TAIL = {
  running: true,
  turn_active: true,
  has_more: false,
  oldest_event_id: 1,
  events: [
    ev(1, 'user', { type: 'user', message: { content: 'run the tests' } }),
    ev(2, 'permission_request', {
      id: 'p-shell', tool_name: 'Bash', input: SHELL, tool_use_id: 'tu-1',
      scopes: ['session', 'always'], approval_motif: 'npm test', shell_command: SHELL.command, choices: ['allow', 'paste', 'deny'],
    }),
    ev(3, 'permission_request', {
      id: 'p-multi', tool_name: 'Bash', input: { command: 'echo one\necho two', timeout: 1000 }, tool_use_id: 'tu-2',
    }),
    ev(4, 'permission_request', {
      id: 'p-done', tool_name: 'Bash', input: { command: 'git status', description: 'Look at the tree' }, tool_use_id: 'tu-3',
      shell_command: 'git status', choices: ['allow', 'paste', 'deny'],
    }),
    ev(5, 'permission_resolved', { id: 'p-done', behavior: 'allow' }),
    ev(6, 'permission_request', {
      id: 'p-late', tool_name: 'Bash', input: { command: 'make deploy', description: 'Deploy the release' }, tool_use_id: 'tu-4',
      scopes: ['session', 'always'], approval_motif: 'make deploy', shell_command: 'make deploy', choices: ['allow', 'paste', 'deny'],
    }),
    ev(7, 'permission_expired', { id: 'p-late', late_answerable: true }),
  ],
  prelude: {
    session_id: 'sess-1', backend: null, model: null, observed_model: null,
    stats: { tok: 0, cost: 0 }, totals: { in: 0, out: 0 }, context_windows: {}, last_context_tokens: 0,
    last_human_text: null, todo_tool_uses: [], events: [],
  },
};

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
  install('EventSource', class { close() {} addEventListener() {} removeEventListener() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const posts: Array<{ url: string; body: unknown }> = [];
  install('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push({ url, body: JSON.parse(String(init.body)) });
      return Response.json({ ok: true });
    }
    if (url.startsWith('/api/ui/missions?')) return Response.json({ missions: [{ id: 'm1', agent: 'a', started_at: 1, last_event_at: 2, running: true }] });
    if (url.startsWith('/api/ui/missions/m1?')) return Response.json(TAIL);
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
    for (let i = 0; i < 5; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  await settle();
  return {
    React,
    posts,
    settle,
    card: (id: string) => document.querySelector<HTMLElement>(`[data-perm-id="${id}"]`),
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

const decisions = (card: Element) =>
  Array.from(card.querySelectorAll<HTMLButtonElement>('button[data-decision]')).map((b) => b.dataset.decision);

test('a one-line shell request reads as a command, with its buttons and no raw input', async () => {
  const chat = await chatDom();
  try {
    const card = chat.card('p-shell');
    assert.ok(card, 'the card is in');    const text = card.textContent ?? '';
    assert.match(text, /asks to run a command/);
    assert.doesNotMatch(text, /asks permission to use/);
    assert.match(text, /Run the tests of the reader/, 'the agent says what it is for');
    assert.equal(card.querySelector('[data-command-line] pre')?.textContent, SHELL.command);
    assert.doesNotMatch(text, /timeout|600000|"command"/, 'the raw input stays out');
    assert.deepEqual(decisions(card), ['allow', 'session', 'always', 'paste', 'deny']);
    assert.equal(card.querySelector('[data-approval-motif]')?.textContent, 'npm test', '"always" says what it covers');
    assert.ok(card.querySelector('button[aria-label="Copy the command"]'), 'the command can be copied');

    await chat.React.act(async () => { card.querySelector<HTMLButtonElement>('button[data-decision="always"]')!.click(); });
    await chat.settle();
    assert.deepEqual(chat.posts.map((p) => p.url), ['/api/ui/permissions/p-shell/resolve']);
    assert.deepEqual(chat.posts[0]!.body, { behavior: 'allow', origin: 'ui_card_allow', scope: 'always' });
  } finally {
    await chat.close();
  }
});

test('a multi-line command keeps the generic card', async () => {
  const chat = await chatDom();
  try {
    const card = chat.card('p-multi');
    assert.ok(card, 'the card is in');
    assert.match(card.textContent ?? '', /asks permission to use/);
    assert.ok(!card.querySelector('[data-command-line]'), 'no command line for a multi-line command');
    assert.match(card.textContent ?? '', /"timeout": 1000/, 'the input is shown as before');
  } finally {
    await chat.close();
  }
});

test('a decided shell request keeps its command readable and says its outcome', async () => {
  const chat = await chatDom();
  try {
    const card = chat.card('p-done');
    assert.ok(card, 'the card is in');
    assert.equal(card.querySelector('[data-command-line] pre')?.textContent, 'git status');
    assert.deepEqual(decisions(card), [], 'no button once decided');
    assert.match(card.querySelector('[data-shell-permission-state]')?.textContent ?? '', /Allowed: the agent runs it/);
  } finally {
    await chat.close();
  }
});

test('an expired shell request that can still be answered keeps Allow and Deny without wider scopes or paste', async () => {
  const chat = await chatDom();
  try {
    const card = chat.card('p-late');
    assert.ok(card, 'the card is in');
    assert.equal(card.querySelector('[data-command-line] pre')?.textContent, 'make deploy');
    assert.ok(!card.querySelector('[data-shell-permission-state]'), 'not rendered as a dead expired badge');
    assert.deepEqual(decisions(card), ['allow', 'deny']);

    await chat.React.act(async () => { card.querySelector<HTMLButtonElement>('button[data-decision="allow"]')!.click(); });
    await chat.settle();
    assert.deepEqual(chat.posts.map((p) => p.url), ['/api/ui/permissions/p-late/resolve']);
    assert.deepEqual(chat.posts[0]!.body, { behavior: 'allow', origin: 'ui_card_allow', mission_id: 'm1' });
  } finally {
    await chat.close();
  }
});
