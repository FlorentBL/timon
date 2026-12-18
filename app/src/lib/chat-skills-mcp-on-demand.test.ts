/**
 * The agent's skills and MCP servers, read on first need: the slash menu reads
 * the skills the moment "/" is typed, the Skills and MCP cards read theirs
 * when they are on screen, and a chat that shows neither reads none of them.
 */
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { forgetAllChatMissions } from './chat-mission-cache';
import type { ChatInfoValue, ChatRailValue } from '../components/chat/chat-rails';

afterEach(() => forgetAllChatMissions());

const SKILLS = [
  { id: 'brew-coffee', title: 'Brew coffee', source: 'timon' },
  { id: 'water-plants', title: 'Water plants', source: 'project' },
];

const PAGE = {
  running: false,
  turn_active: false,
  agent_name: 'sable',
  has_more: false,
  oldest_event_id: 1,
  events: [{ id: 1, type: 'assistant', timestamp: 10, payload: { type: 'assistant', message: { content: [{ type: 'text', text: 'ready when you are' }] } } }],
};

type Reply = Response | Promise<Response>;

async function chatDom(skills: () => Reply = () => Response.json({ skills: SKILLS })) {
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
  /** Reads of the two catalogues, by path. */
  const catalogs: string[] = [];
  install('fetch', async (url: string) => {
    if (url.startsWith('/api/ui/skills')) {
      catalogs.push(url);
      return skills();
    }
    if (url.startsWith('/api/ui/mcp')) {
      catalogs.push(url);
      return Response.json({ servers: [] });
    }
    if (url === '/api/ui/agents/sable') return Response.json({ name: 'sable', project: null, cwd: '/work/sable' });
    if (url.startsWith('/api/ui/missions?')) return Response.json({ missions: [{ id: 'm1', agent: 'sable', started_at: 1, last_event_at: 2, running: false }] });
    if (url.startsWith('/api/ui/missions/m1?')) return Response.json(PAGE);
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
    for (let i = 0; i < 6; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  await settle();
  return {
    catalogs,
    settle,
    text: () => document.body.textContent ?? '',
    /** Types `text` in the composer, the caret at its end. */
    async type(text: string) {
      const box = document.querySelector('textarea');
      assert.ok(box, 'the composer is there');
      const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!;
      await React.act(async () => {
        setValue.call(box, text);
        box.setSelectionRange(text.length, text.length);
        box.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        box.dispatchEvent(new dom.window.Event('select', { bubbles: true }));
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

test('a chat that shows neither card reads neither catalogue', async () => {
  const chat = await chatDom();
  try {
    assert.match(chat.text(), /ready when you are/, 'the conversation is shown');
    await chat.settle();
    assert.deepEqual(chat.catalogs, []);
  } finally {
    await chat.close();
  }
});

test('"/" reads the skills at once and lists them, even typed while they load', async () => {
  let release: (response: Response) => void = () => {};
  const chat = await chatDom(() => new Promise<Response>((resolve) => { release = resolve; }));
  try {
    await chat.type('/');
    await chat.settle();
    assert.deepEqual(chat.catalogs, ['/api/ui/skills?cwd=%2Fwork%2Fsable'], 'the skills of the agent\'s folder, and not MCP');
    release(Response.json({ skills: SKILLS }));
    await chat.settle();
    assert.match(chat.text(), /brew-coffee/, 'the menu lists them once they are in');
    assert.match(chat.text(), /water-plants/);
  } finally {
    await chat.close();
  }
});

/** Renders one chat card (`visibleRegistrations`) in a chat's rail contexts. */
async function shownCard(key: 'skills' | 'mcp') {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/chat', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (name: string, value: unknown) => {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  };
  for (const name of [
    'window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element',
    'Node', 'NodeFilter', 'DocumentFragment', 'MutationObserver', 'CustomEvent', 'Event',
    'localStorage', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
  ] as const) install(name, dom.window[name]);
  install('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  install('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { ChatRailProvider, visibleRegistrations } = await import('../components/chat/chat-rails');
    const entry = visibleRegistrations(null).find((i) => i.key === key);
    assert.ok(entry, `the ${key} card registers`);
    const shown: string[] = [];
    const value = { agentId: 'sable', agent: { name: 'sable', skills: [], mcp_servers: [] } } as unknown as ChatRailValue;
    const info: ChatInfoValue = {
      currentSessionId: null, stats: { tok: 0, cost: 0 }, backend: 'claude', model: 'opus', agentTodos: [],
      allSkills: [], onToggleSkill: () => {}, allMcp: [], onToggleMcp: () => {},
      onSkillsShown: () => { shown.push('skills'); },
      onMcpShown: () => { shown.push('mcp'); },
    };
    const root = createRoot(dom.window.document.getElementById('root')!);
    await React.act(async () => {
      root.render(React.createElement(ChatRailProvider, { value, info, children: React.createElement(entry.Component as React.FunctionComponent) }));
    });
    await React.act(async () => { root.unmount(); });
    return shown;
  } finally {
    dom.window.close();
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete (globalThis as Record<string, unknown>)[name];
    }
  }
}

test('the Skills card asks for the skills, the MCP card for the servers', async () => {
  assert.deepEqual(await shownCard('skills'), ['skills']);
  assert.deepEqual(await shownCard('mcp'), ['mcp']);
});
