/**
 * The agent's skills and MCP servers, read on first need: the slash menu reads
 * the skills the moment "/" is typed, the Skills and MCP cards read theirs
 * when they are on screen, and a chat that shows neither reads none of them.
 * Until its read is done, a card says it is loading, not that there is none.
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

/** Two agents, one conversation each. */
const AGENTS = { sable: 'm1', prune: 'm2' } as const;
type AgentName = keyof typeof AGENTS;

const page = (agent: AgentName) => ({
  running: false,
  turn_active: false,
  agent_name: agent,
  has_more: false,
  oldest_event_id: 1,
  events: [{ id: 1, type: 'assistant', timestamp: 10, payload: { type: 'assistant', message: { content: [{ type: 'text', text: `${agent} is ready when you are` }] } } }],
});

type Reply = Response | Promise<Response>;

type ChatOptions = {
  mcp?: () => Reply;
  /** Shows this card beside the chat, fed by the rail state the chat hands up. */
  card?: 'skills' | 'mcp';
};

async function chatDom(skills: () => Reply = () => Response.json({ skills: SKILLS }), options: ChatOptions = {}) {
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
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  install('matchMedia', matchMedia);
  // The page chrome (top bar, theme) reads them off `window`.
  Object.defineProperty(dom.window, 'matchMedia', { value: matchMedia, configurable: true });
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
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
      return options.mcp ? options.mcp() : Response.json({ servers: [] });
    }
    for (const [agent, mission] of Object.entries(AGENTS) as [AgentName, string][]) {
      if (url === `/api/ui/agents/${agent}`) return Response.json({ name: agent, project: null, cwd: `/work/${agent}` });
      if (url.startsWith('/api/ui/missions?') && url.includes(agent)) {
        return Response.json({ missions: [{ id: mission, agent, started_at: 1, last_event_at: 2, running: false }] });
      }
      if (url.startsWith(`/api/ui/missions/${mission}?`)) return Response.json(page(agent));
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
  const Chat = ChatClient as React.FunctionComponent<{ forcedAgent?: string; forcedMission?: string; compact?: boolean }>;
  const { ChatChrome } = await import('../app/chat/chat-chrome');
  const { visibleRegistrations } = await import('../components/chat/chat-rails');
  const Card = options.card ? visibleRegistrations(null).find((i) => i.key === options.card)?.Component : undefined;
  if (options.card) assert.ok(Card, `the ${options.card} card registers`);
  /** The chat alone (compact), or in the page chrome with the card beside it. */
  const { ThemeProvider } = await import('../components/theme-provider');
  const body = (agent: AgentName) => Card
    ? React.createElement(ThemeProvider, null, React.createElement(ChatChrome, null,
      React.createElement(Chat, { forcedAgent: agent, forcedMission: AGENTS[agent] }),
      React.createElement('section', { id: 'card' }, React.createElement(Card as React.FunctionComponent))))
    :React.createElement(Chat, { forcedAgent: agent, forcedMission: AGENTS[agent], compact: true });
  const { getLocale, setLocale } = await import('./i18n');
  const locale = getLocale();
  setLocale('en');
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const root = createRoot(document.getElementById('root')!);
  /** Shows `agent`'s conversation in the same chat, as the agent picker does. */
  const show = async (agent: AgentName) => {
    await React.act(async () => {
      root.render(
        React.createElement(AppRouterContext.Provider, { value: router as never },
          React.createElement(PathnameContext.Provider, { value: '/chat' },
            React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams(`mission=${AGENTS.sable}`) as never },
              React.createElement(WidgetHost, null, body(agent))))),
      );
    });
  };
  const settle = async () => {
    for (let i = 0; i < 6; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  await show('sable');
  await settle();
  const composer = () => {
    const box = document.querySelector('textarea');
    assert.ok(box, 'the composer is there');
    return box;
  };
  return {
    catalogs,
    settle,
    text: () => document.body.textContent ?? '',
    /** What the card beside the chat says. */
    cardText: () => document.getElementById('card')?.textContent ?? '',
    /** Lets the chat run until the card says `expected`, a bounded number of rounds. */
    async cardSays(expected: RegExp) {
      for (let i = 0; i < 20 && !expected.test(document.getElementById('card')?.textContent ?? ''); i++) await settle();
      assert.match(document.getElementById('card')?.textContent ?? '', expected);
    },
    async switchTo(agent: AgentName) {
      await show(agent);
      await settle();
    },
    /** Puts the caret in the composer, as a click or a Tab does. */
    async focus() {
      const box = composer();
      await React.act(async () => { box.focus(); });
    },
    async blur() {
      const box = composer();
      await React.act(async () => { box.blur(); });
    },
    /** Types `text` in the composer, the caret at its end. */
    async type(text: string) {
      const box = composer();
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
    assert.match(chat.text(), /sable is ready when you are/, 'the conversation is shown');
    await chat.settle();
    assert.deepEqual(chat.catalogs, []);
  } finally {
    await chat.close();
  }
});

test('switching agents alone reads no skills', async () => {
  const chat = await chatDom();
  try {
    await chat.switchTo('prune');
    assert.match(chat.text(), /prune is ready when you are/, 'the other agent\'s conversation is shown');
    await chat.switchTo('sable');
    assert.deepEqual(chat.catalogs, []);
  } finally {
    await chat.close();
  }
});

test('focusing the composer reads the skills once, and "/" then lists them without a second read', async () => {
  const chat = await chatDom();
  try {
    await chat.focus();
    await chat.settle();
    assert.deepEqual(chat.catalogs, ['/api/ui/skills?cwd=%2Fwork%2Fsable'], 'one read, of the agent\'s folder, and not MCP');
    await chat.type('/');
    assert.match(chat.text(), /brew-coffee/, 'the menu lists them at once');
    assert.match(chat.text(), /water-plants/);
    await chat.blur();
    await chat.focus();
    await chat.settle();
    assert.deepEqual(chat.catalogs, ['/api/ui/skills?cwd=%2Fwork%2Fsable'], 'neither "/" nor a second focus reads again');
  } finally {
    await chat.close();
  }
});

test('after a focus, the next agent\'s skills wait for its own focus', async () => {
  const chat = await chatDom();
  try {
    await chat.focus();
    await chat.settle();
    await chat.blur();
    await chat.switchTo('prune');
    assert.deepEqual(chat.catalogs, ['/api/ui/skills?cwd=%2Fwork%2Fsable'], 'the switch alone reads nothing');
    await chat.switchTo('sable');
    assert.deepEqual(chat.catalogs, ['/api/ui/skills?cwd=%2Fwork%2Fsable'], 'nor does coming back');
    await chat.switchTo('prune');
    await chat.focus();
    await chat.settle();
    assert.deepEqual(chat.catalogs, ['/api/ui/skills?cwd=%2Fwork%2Fsable', '/api/ui/skills?cwd=%2Fwork%2Fprune']);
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
      allSkills: [], skillsRead: false, onToggleSkill: () => {}, allMcp: [], mcpRead: false, onToggleMcp: () => {}, onToggleNoAccountConnectors: () => {},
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

/** A read the test answers when it wants, as a slow daemon does. `end`
 *  answers it if the test did not: an unanswered read stays shared with the
 *  next test's chat (`sharedGet`), which would wait for it forever. */
function heldReply() {
  let release: (response: Response) => void = () => {};
  const reply = () => new Promise<Response>((resolve) => { release = resolve; });
  return {
    reply,
    release: (response: Response) => release(response),
    end: () => release(new Response('test over', { status: 503 })),
  };
}

test('the Skills card says it is loading until its read is done, then lists the skills', async () => {
  const held = heldReply();
  const chat = await chatDom(held.reply, { card: 'skills' });
  try {
    await chat.settle();
    assert.deepEqual(chat.catalogs, ['/api/ui/skills?cwd=%2Fwork%2Fsable'], 'the card on screen reads the skills');
    assert.match(chat.cardText(), /Loading…/);
    assert.doesNotMatch(chat.cardText(), /No skills installed/, 'no "none" while the read runs');
    held.release(Response.json({ skills: SKILLS }));
    await chat.cardSays(/brew-coffee/);
    assert.doesNotMatch(chat.cardText(), /Loading…/);
  } finally {
    held.end();
    await chat.close();
  }
});

test('the Skills card says "none" only once a read has come back empty', async () => {
  const held = heldReply();
  const chat = await chatDom(held.reply, { card: 'skills' });
  try {
    await chat.settle();
    assert.match(chat.cardText(), /Loading…/);
    held.release(Response.json({ skills: [] }));
    await chat.cardSays(/No skills installed/);
    assert.doesNotMatch(chat.cardText(), /Loading…/);
  } finally {
    held.end();
    await chat.close();
  }
});

test('a failed read of the skills ends the loading and says "none", as before', async () => {
  const chat = await chatDom(() => new Response('daemon busy', { status: 503 }), { card: 'skills' });
  try {
    await chat.cardSays(/No skills installed/);
    assert.doesNotMatch(chat.cardText(), /Loading…/);
  } finally {
    await chat.close();
  }
});

test('the MCP card says it is loading until its read is done, then "none" if it came back empty', async () => {
  const held = heldReply();
  const chat = await chatDom(undefined, { card: 'mcp', mcp: held.reply });
  try {
    await chat.settle();
    assert.deepEqual(chat.catalogs, ['/api/ui/mcp'], 'the card on screen reads the servers, not the skills');
    assert.match(chat.cardText(), /Loading…/);
    assert.doesNotMatch(chat.cardText(), /No MCP servers/, 'no "none" while the read runs');
    held.release(Response.json({ servers: [] }));
    await chat.cardSays(/No MCP servers/);
    assert.doesNotMatch(chat.cardText(), /Loading…/);
  } finally {
    held.end();
    await chat.close();
  }
});

test('the MCP card lists the servers once read, and a failed read says "none", as before', async () => {
  const listed = await chatDom(undefined, {
    card: 'mcp',
    mcp: () => Response.json({ servers: [{ id: 'kettle', name: 'kettle', transport_type: 'stdio', tools_count: 2 }] }),
  });
  try {
    await listed.cardSays(/kettle/);
    assert.doesNotMatch(listed.cardText(), /Loading…|No MCP servers/);
  } finally {
    await listed.close();
  }
  const failed = await chatDom(undefined, { card: 'mcp', mcp: () => Promise.reject(new TypeError('network down')) });
  try {
    await failed.cardSays(/No MCP servers/);
    assert.doesNotMatch(failed.cardText(), /Loading…/);
  } finally {
    await failed.close();
  }
});
