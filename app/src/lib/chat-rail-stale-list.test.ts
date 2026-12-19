/**
 * The rail's list reads on a chat's opening (`refreshMissions`), seen from the
 * requests: a list overtaken by a newer read (the agent's project arrived
 * meanwhile) is not completed for nothing, while the bind's fallback, which
 * picks from the whole list, still gets it.
 */
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { forgetAllChatMissions } from './chat-mission-cache';

afterEach(() => forgetAllChatMissions());

type Row = { id: string; agent: string; started_at: number; last_event_at: number; running: boolean };
const row = (id: string, at: number, running = false): Row => ({ id, agent: 'sable', started_at: at, last_event_at: at, running });
/** 40 conversations, newest first; the running one is the 35th, past a screenful. */
const ROWS: Row[] = Array.from({ length: 40 }, (_, i) => row(`m${i}`, 1000 - i, i === 34));

const page = (mission: string) => ({
  running: false,
  turn_active: false,
  agent_name: 'sable',
  has_more: false,
  oldest_event_id: 1,
  events: [{ id: 1, type: 'assistant', timestamp: 10, payload: { type: 'assistant', message: { content: [{ type: 'text', text: `answer of ${mission}` }] } } }],
});

type Reply = Response | Promise<Response>;

/**
 * A compact chat on agent `sable`, no mission named. `agent` answers the
 * agent's details, `latest` the daemon's light lookup of its latest mission.
 */
async function chatDom(options: { agent: () => Reply; latest: () => Reply; agentList?: Promise<void> }) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/chat?agent=sable', pretendToBeVisual: true });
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
  /** Every list read, by query. */
  const lists: URLSearchParams[] = [];
  /** Missions whose page was read. */
  const bound: string[] = [];
  install('fetch', async (url: string) => {
    if (url.startsWith('/api/ui/missions?')) {
      const query = new URL(url, 'http://localhost').searchParams;
      lists.push(query);
      if (query.has('agent') && options.agentList) await options.agentList;
      const first = query.get('first');
      return first === null
        ? Response.json({ missions: ROWS })
        : Response.json({ missions: ROWS.slice(0, Number(first)), partial: true });
    }
    if (url.startsWith('/api/ui/missions/latest?')) return options.latest();
    if (url === '/api/ui/agents/sable') return options.agent();
    const read = /^\/api\/ui\/missions\/([^/?]+)\?/.exec(url);
    if (read?.[1]) {
      bound.push(read[1]);
      return Response.json(page(read[1]));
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
  const Chat = ChatClient as React.FunctionComponent<{ forcedAgent?: string; compact?: boolean }>;
  const { getLocale, setLocale } = await import('./i18n');
  const locale = getLocale();
  setLocale('en');
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const root = createRoot(document.getElementById('root')!);
  await React.act(async () => {
    root.render(
      React.createElement(AppRouterContext.Provider, { value: router as never },
        React.createElement(PathnameContext.Provider, { value: '/chat' },
          React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams('agent=sable') as never },
            React.createElement(WidgetHost, null, React.createElement(Chat, { forcedAgent: 'sable', compact: true }))))),
    );
  });
  const settle = async () => {
    for (let i = 0; i < 8; i++) await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  };
  return {
    lists,
    bound,
    settle,
    text: () => document.body.textContent ?? '',
    /** The list reads of one scope, `agent` or `project`, cut to a screenful or whole. */
    reads(scope: 'agent' | 'project', whole: boolean) {
      return lists.filter((q) => q.has(scope) && q.has('first') !== whole).length;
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

const AGENT = { name: 'sable', project: 'mousse', backend: 'claude', model: 'opus' };

test('a list overtaken by the project arriving is not read whole', async () => {
  let release: (response: Response) => void = () => {};
  let answerAgentList: () => void = () => {};
  const chat = await chatDom({
    // The agent's list answers after its project is known: a newer read is out.
    agentList: new Promise<void>((resolve) => { answerAgentList = resolve; }),
    // The agent's details come late: the first rail read is the agent's alone.
    agent: () => new Promise<Response>((resolve) => { release = resolve; }),
    latest: () => Response.json({ mission: { id: 'm0', agent: 'sable' } }),
  });
  try {
    await chat.settle();
    assert.ok(chat.reads('agent', false) >= 1, 'the agent\'s screenful, while its project is unknown');
    release(Response.json(AGENT));
    await chat.settle();
    answerAgentList();
    await chat.settle();
    assert.ok(chat.reads('project', true) >= 1, 'the project\'s list is read whole');
    assert.equal(chat.reads('agent', true), 0, 'the agent\'s list, overtaken, is not');
    assert.deepEqual(chat.bound, ['m0']);
  } finally {
    await chat.close();
  }
});

test('without the latest lookup, the bind still picks the running conversation past a screenful', async () => {
  let release: (response: Response) => void = () => {};
  let answerAgentList: () => void = () => {};
  const chat = await chatDom({
    agentList: new Promise<void>((resolve) => { answerAgentList = resolve; }),
    agent: () => new Promise<Response>((resolve) => { release = resolve; }),
    // An older daemon, or a failed lookup: the bind falls back on the list.
    latest: () => new Response('{}', { status: 404 }),
  });
  try {
    await chat.settle();
    // The project arrives while the fallback reads the agent's list: a newer
    // read overtakes it, and the fallback still needs it whole.
    release(Response.json(AGENT));
    await chat.settle();
    answerAgentList();
    await chat.settle();
    assert.ok(chat.reads('agent', true) >= 1, 'the fallback reads the whole list it picks from');
    assert.deepEqual(chat.bound, ['m34'], 'the running conversation, the 35th row');
    assert.match(chat.text(), /answer of m34/);
  } finally {
    await chat.close();
  }
});

test('an agent with no project reads its own list whole', async () => {
  const chat = await chatDom({
    agent: () => Response.json({ ...AGENT, project: null }),
    latest: () => Response.json({ mission: { id: 'm0', agent: 'sable' } }),
  });
  try {
    await chat.settle();
    assert.equal(chat.reads('project', false) + chat.reads('project', true), 0, 'never a project scope');
    assert.ok(chat.reads('agent', true) >= 1, 'the rail gets the whole list');
    assert.deepEqual(chat.bound, ['m0']);
  } finally {
    await chat.close();
  }
});
