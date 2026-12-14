/**
 * The project card of the Projects view, second pass (the maintainer, 03/12/2026): the
 * "…" menu is always painted, every icon button has a real tooltip and no
 * `title`, the agents sit under the name and a face opens the agent's chat
 * without opening the project, the main action leaves an `https:` page to a
 * new tab, and `signals: 'hidden'` keeps only the logo, the name, the
 * activity, the agents and the menu.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '@/lib/i18n';
import { reportProblems, resetProblemsForTests, toProjectProblem } from '@/components/project-signal/problems';
import type { Agent, Project } from './types';

setLocale('en');

async function withDom<T>(run: (react: typeof import('react')) => Promise<T>): Promise<T> {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/agents?view=projects', pretendToBeVisual: true });
  const globals = globalThis as Record<string, unknown>;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('self', dom.window);
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'MutationObserver', 'Event', 'MouseEvent', 'getComputedStyle']) {
    install(key, key === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  install('fetch', quietFetch);
  const React = await import('react');
  try {
    return await run(React);
  } finally {
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globals[key];
    }
  }
}

/** The project's window reads its record when it opens: what was asked says it opened. */
const asked: string[] = [];
const quietFetch = async (input: RequestInfo | URL) => {
  asked.push(String(input));
  return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
};

async function mount(element: import('react').ReactElement, run: (host: HTMLElement, react: typeof import('react')) => Promise<void>) {
  await withDom(async (React) => {
    const { createRoot } = await import('react-dom/client');
    const host = document.getElementById('root');
    assert.ok(host);
    const root = createRoot(host);
    await React.act(async () => { root.render(element); });
    try { await run(host, React); } finally { await React.act(async () => { root.unmount(); }); }
  });
}

const project: Project = { slug: 'acme', name: 'Acme', color: '#0ea5e9', cwd: null };
const agent = (name: string, role: string): Agent => ({ name, role, project: 'acme' });
const team = [
  agent('acme.coder', 'coder'), agent('acme.reviewer', 'reviewer'), agent('acme.merger', 'merger'),
  agent('acme.ops', 'ops'), agent('acme.librarian', 'librarian'), agent('acme.research', 'research'), agent('acme.extra', 'coder'),
];

async function card(props: Partial<import('./project-card').ProjectCardProps> = {}) {
  const React = await import('react');
  const { ProjectCard } = await import('./project-card');
  return React.createElement(ProjectCard, {
    project, main: agent('acme.main', 'orchestrator'), secondaries: team, stateByAgent: new Map(),
    hidden: false, onToggleHidden: () => {}, onEdited: () => {}, lastActivity: Date.now() - 60_000, ...props,
  });
}

test('the agents sit under the name, in their order, six faces then a "+N", each opening its chat', async () => {
  await mount(await card(), async (host) => {
    const faces = Array.from(host.querySelectorAll<HTMLAnchorElement>('[data-project-agents] a[data-project-agent]'));
    assert.deepEqual(faces.map((a) => a.getAttribute('data-project-agent')), ['acme.main', 'acme.coder', 'acme.reviewer', 'acme.merger', 'acme.ops', 'acme.librarian']);
    assert.equal(faces[1]?.getAttribute('href'), '/chat?agent=acme.coder');
    assert.equal(faces[1]?.getAttribute('aria-label'), 'Open acme.coder');
    const more = host.querySelector('[data-project-agents] [aria-label="2 more agents"]');
    assert.equal(more?.textContent, '+2');
  });
});

test('the "…" menu is always painted, and no control of the card carries a bare title', async () => {
  await mount(await card({ pendingCommands: 2 }), async (host) => {
    const menu = host.querySelector('button[aria-label="Actions for Acme"]');
    assert.ok(menu, 'the menu is there at rest');
    assert.ok(!/opacity-0/.test(menu.className), 'not faded in on hover: its neighbour no longer moves');
    assert.ok(host.querySelector('[data-project-primary="timon:commands"]'), 'the commands, which no line shows, are the main action');
    assert.deepEqual(Array.from(host.querySelectorAll('[title]')).map((el) => el.outerHTML.slice(0, 80)), []);
  });
});

test('one coloured mark per card: with a line in trouble, the main action stays neutral', async () => {
  resetProblemsForTests();
  await mount(await card({ pendingCommands: 2 }), async (host) => {
    const primary = host.querySelector('[data-project-primary="timon:commands"]');
    assert.ok(primary && /text-warning/.test(primary.className), 'alone, the commands carry the tint');
  });
  reportProblems('acme', 'containers', '@timon/docker-supervision', Symbol('line'), [{ kind: 'stopped', tone: 'attention', label: '2 containers stopped' }]);
  await mount(await card({ pendingCommands: 2 }), async (host) => {
    const primary = host.querySelector('[data-project-primary="timon:commands"]');
    assert.ok(primary && !/text-warning/.test(primary.className), 'the line holds the mark');
  });
  resetProblemsForTests();
});

test('a click on a face opens its chat, not the project; a click on the card still does', async () => {
  await mount(await card(), async (host, React) => {
    asked.length = 0;
    const opened = () => asked.some((url) => url.includes('/api/ui/projects'));
    // The navigation itself is next/link's: stop it before it runs, the card's own handler still sees the click.
    const stop = (event: Event) => { if ((event.target as Element).closest('a')) event.preventDefault(); };
    document.addEventListener('click', stop, true);
    try {
      const face = host.querySelector<HTMLAnchorElement>('a[data-project-agent="acme.reviewer"]');
      assert.ok(face);
      await React.act(async () => { face.click(); });
      assert.equal(opened(), false, 'the face does not open the project');
      const article = host.querySelector('article');
      assert.ok(article);
      await React.act(async () => { article.click(); });
      assert.equal(opened(), true, 'the rest of the card opens it');
    } finally {
      document.removeEventListener('click', stop, true);
    }
  });
});

test('signals hidden: logo, name, activity, agents and menu only — no line, no main action', async () => {
  await mount(await card({ pendingCommands: 2, signals: 'hidden' }), async (host) => {
    const article = host.querySelector('article');
    assert.equal(article?.getAttribute('data-project-signals-shown'), 'hidden');
    assert.ok(!host.querySelector('[data-project-signals]'));
    assert.ok(!host.querySelector('[data-project-primary]'));
    assert.ok(host.querySelector('[data-project-agents]'));
    assert.ok(host.querySelector('button[aria-label="Actions for Acme"]'));
  });
});

test('no health dot beside the activity, on a card or a list row, whatever the problems (the maintainer, 03/12/2026)', async () => {
  for (const props of [
    { pendingCommands: 2, signals: 'hidden' as const },
    { pendingCommands: 2 },
    { pendingCommands: 2, layout: 'row' as const },
    { pendingCommands: 2, layout: 'row' as const, signals: 'hidden' as const },
  ]) {
    await mount(await card(props), async (host) => {
      assert.ok(!host.querySelector('[data-project-health]'));
      const activity = Array.from(host.querySelectorAll('span')).find((el) => el.textContent?.startsWith('active ') && el.children.length === 0);
      assert.ok(activity, 'the activity is said');
      // Compared as strings: a failing assertion on a jsdom node inspects the whole document.
      assert.equal(activity.previousElementSibling?.tagName ?? 'none', 'BUTTON', 'only the name stands above it');
      assert.equal(activity.parentElement?.children.length ?? 0, 2, 'the name and the activity, nothing else');
    });
  }
});

test('the main action opens a page outside the app in a new tab, never through the chat navigation', async () => {
  const React = await import('react');
  const { CardPrimaryAction } = await import('./project-card');
  const { TooltipProvider } = await import('@/components/ui/tooltip');
  const external = toProjectProblem('timon', { kind: 'ci', tone: 'broken', label: 'CI is red', action: { label: 'Open the build', href: 'https://ci.example.com/acme' } });
  const inApp = toProjectProblem('timon', { kind: 'commands', tone: 'attention', label: '2 commands', action: { label: 'Decide', href: '/chat?agent=acme.main' } });
  assert.ok(external && inApp);
  const paint = (problem: NonNullable<typeof external>) => React.createElement(TooltipProvider, null,
    React.createElement(CardPrimaryAction, { problem, busy: false, onRun: () => {} }));

  await mount(paint(external), async (host, act) => {
    const link = host.querySelector<HTMLAnchorElement>('a[data-project-primary="timon:ci"]');
    assert.ok(link);
    assert.equal(link.getAttribute('href'), 'https://ci.example.com/acme');
    assert.equal(link.getAttribute('target'), '_blank');
    assert.equal(link.getAttribute('rel'), 'noreferrer');
    assert.equal(link.getAttribute('title'), null, 'a tooltip, not a title');
    assert.equal(link.getAttribute('aria-label'), 'Open the build');
    const before = { href: window.location.href, length: window.history.length };
    let prevented: boolean | null = null;
    const watch = (event: Event) => { prevented = event.defaultPrevented; event.preventDefault(); };
    window.addEventListener('click', watch);
    try {
      await act.act(async () => { link.click(); });
    } finally {
      window.removeEventListener('click', watch);
    }
    assert.equal(prevented, false, 'the browser opens the tab: nothing in the app cancels the click to route it');
    assert.deepEqual({ href: window.location.href, length: window.history.length }, before, 'the page does not move');
  });

  await mount(paint(inApp), async (host) => {
    const link = host.querySelector<HTMLAnchorElement>('a[data-project-primary="timon:commands"]');
    assert.ok(link);
    assert.equal(link.getAttribute('target'), null, 'an address of the app stays in the app');
  });
});

test('the address test of the gestures matches the SDK: a web page is http: or https:, nothing else', async () => {
  const { isExternalHref } = await import('@/components/project-signal/signal-line');
  assert.equal(isExternalHref('https://ci.example.com'), true);
  assert.equal(isExternalHref('http://localhost:3000'), true);
  assert.equal(isExternalHref('/chat?agent=a'), false);
  assert.equal(isExternalHref('javascript:alert(1)'), false);
  assert.equal(isExternalHref('//evil.example.com'), false);
});
