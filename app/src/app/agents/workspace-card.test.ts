/**
 * A workspace's card in the canvas's drawer on a phone: its projects as
 * tiles, the most recently active first with their last activity, those
 * never active last by name; no row of agent faces; a tile opens the
 * project's window, the header still chooses the workspace.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '@/lib/i18n';
import { parseProjectsActivity } from '@/lib/projects-activity';
import type { Agent, Project } from '../agents-grid/types';
import { projectsByActivity } from './workspace-card';

setLocale('en');

const HOUR = 3_600_000;

test('the projects come the most recently active first, those never active last by name', () => {
  const projects: Project[] = [
    { slug: 'zeta', name: 'Zeta' },
    { slug: 'blog', name: 'Blog', last_activity: 100 },
    { slug: 'Shop', name: 'Shop' },
    { slug: 'alpha', name: 'alpha' },
    { slug: 'api', name: 'API', last_activity: 900 },
  ];
  const activity = parseProjectsActivity({ activity: { shop: 500 } });
  assert.deepEqual(projectsByActivity(projects, activity).map(({ project, at }) => [project.slug, at]), [
    ['api', 900], ['Shop', 500], ['blog', 100], ['alpha', null], ['zeta', null],
  ]);
  assert.deepEqual(projectsByActivity(projects, null).map(({ project }) => project.slug), ['api', 'blog', 'alpha', 'Shop', 'zeta']);
});

async function withDom(run: () => Promise<void>): Promise<void> {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/agents', pretendToBeVisual: true });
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
  install('fetch', async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });
  });
  try {
    await run();
  } finally {
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globals[key];
    }
  }
}

const asked: string[] = [];

test('each project is a tile with its last activity, no agent faces, and a tile opens the project', async () => {
  await withDom(async () => {
    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { WorkspaceCard } = await import('./workspace-card');
    const now = Date.now();
    const projects: Project[] = [
      { slug: 'docs', name: 'Docs' },
      { slug: 'api', name: 'API', last_activity: now - 11 * HOUR },
    ];
    const agents: Agent[] = Array.from({ length: 9 }, (_, at) => ({ name: `agent${at}`, project: 'api' }));
    const opened: string[] = [];
    const host = document.getElementById('root')!;
    const root = createRoot(host);
    await React.act(async () => {
      root.render(React.createElement(WorkspaceCard, {
        workspace: { slug: 'client', name: 'Client', color: '#3366ff', lead_agent: null, projects: ['api', 'docs'] },
        members: { projects, agents },
        activity: null,
        deleting: false,
        onOpen: (key: string) => { opened.push(key); },
        fill: true,
      }));
    });
    try {
      const tiles = Array.from(host.querySelectorAll<HTMLButtonElement>('button[data-workspace-project]'));
      assert.deepEqual(tiles.map((tile) => tile.dataset.workspaceProject), ['api', 'docs']);
      assert.match(tiles[0]!.textContent ?? '', /API.*active 11 h ago/);
      assert.match(tiles[1]!.textContent ?? '', /Docs.*no activity yet/);
      // The list scrolls on its own, under a header that stays.
      const list = host.querySelector('ul[data-card-scroll]');
      assert.ok(list?.className.includes('overflow-y-auto'));
      assert.ok(list?.className.includes('overscroll-y-contain'));
      // The counts stay; the row of agent faces and its "+N" are gone.
      assert.match(host.textContent ?? '', /2 projects/);
      assert.match(host.textContent ?? '', /9 agents/);
      assert.ok(!host.querySelector('[data-agent-avatar], .sr-only'));
      assert.doesNotMatch(host.textContent ?? '', /\+\d/);

      // The header still chooses the workspace; a tile opens the project instead.
      const link = host.querySelector<HTMLAnchorElement>('a[href]')!;
      assert.equal(link.contains(tiles[0]!), false, 'no button inside the link');
      // The project's window reads its record when it opens: what was asked says it opened.
      asked.length = 0;
      await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      assert.equal(asked.some((url) => url.includes('/api/ui/projects')), false, 'nothing open yet');
      await React.act(async () => { tiles[0]!.click(); });
      assert.ok(asked.some((url) => url.includes('/api/ui/projects')), `the project's window opened (asked: ${asked.join(', ')})`);
      assert.deepEqual(opened, []);
    } finally {
      await React.act(async () => { root.unmount(); });
    }
  });
});
