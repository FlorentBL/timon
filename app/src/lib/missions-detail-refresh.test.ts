import assert from 'node:assert/strict';
import test from 'node:test';
import { waitUntil } from './test-wait';
import { announceAccount } from './account-change';

/**
 * The Missions page's open panel reads the mission's full journal. The list
 * polls every 3 s and rebuilds an equal row each time: the panel reads again
 * only when the row really changed (new events, new status). And a change of
 * account closes the panel and drops `?selected=` from the address, so the
 * new account never reopens the previous one's mission.
 *
 * Same harness as `missions-deep-link.test.ts`; the 3 s poll is captured and
 * fired by hand instead of waited for.
 */
async function missionsPage() {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/missions', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('window', dom.window);
  install('self', dom.window);
  for (const key of ['document', 'navigator', 'HTMLElement', 'Element', 'Node', 'DocumentFragment', 'MutationObserver', 'NodeFilter', 'HTMLInputElement', 'SVGElement', 'Event', 'CustomEvent', 'FocusEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const polls: Array<() => void> = [];
  const realSetInterval = setInterval;
  install('setInterval', (fn: () => void, ms?: number) => {
    if (ms === 3000) { polls.push(fn); return 0; }
    return realSetInterval(fn, ms);
  });

  const now = Date.now();
  const row = { id: '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa', mission: 'Sable', title: 'Sable', agent_name: 'alex.coder', status: 'running', running: true, started_at: now - 60_000, ended_at: null, event_count: 3 };
  const detailReads: string[] = [];
  install('fetch', async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith('/api/ui/missions?')) return Response.json({ missions: [{ ...row }] });
    if (url === '/api/ui/agents') return Response.json({ agents: [{ name: 'alex.coder', project: 'alex' }] });
    if (url.endsWith('?view=status')) return Response.json({ ...row });
    const detail = /^\/api\/ui\/missions\/([^/?]+)$/.exec(url);
    if (detail) {
      detailReads.push(url);
      return Response.json({ ...row, events: [], children: [], parent_mission_id: null });
    }
    return Response.json({});
  });

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { SearchParamsContext, PathnameContext } = await import('next/dist/shared/lib/hooks-client-context.shared-runtime');
  const { resetSlotsForTests } = await import('./plugin-host/slots');
  resetSlotsForTests();
  const { MissionsClient } = await import('../app/(main)/missions/missions-client');
  const replaced: string[] = [];
  const router = { back() {}, forward() {}, refresh() {}, prefetch() {}, push() {}, replace(href: string) { replaced.push(href); } };
  const root = createRoot(document.getElementById('root')!);
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  await React.act(async () => {
    root.render(
      React.createElement(AppRouterContext.Provider, { value: router as never },
        React.createElement(PathnameContext.Provider, { value: '/missions' },
          React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams(`selected=${row.id}`) as never },
            React.createElement(MissionsClient)))),
    );
  });
  const panelOpen = () => document.querySelector('[role="dialog"]') !== null;
  await until(() => panelOpen() && detailReads.length > 0, 'the deep-linked mission to open and be read');
  return {
    row, detailReads, replaced, until, panelOpen,
    /** One poll of the list, as the 3 s interval runs it, and its answer painted. */
    async poll() {
      await React.act(async () => { for (const fn of polls) fn(); await new Promise((resolve) => setTimeout(resolve, 10)); });
      await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    },
    act: React.act,
    async close() {
      await React.act(async () => { root.unmount(); });
      await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
      resetSlotsForTests();
      dom.window.close();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
}

test('the open panel reads the journal again only when its row really changed', async () => {
  const page = await missionsPage();
  try {
    const first = page.detailReads.length;
    for (let i = 0; i < 4; i++) await page.poll();
    assert.equal(page.detailReads.length, first, 'an identical row on every poll: no new read');
    page.row.event_count = 5;
    await page.poll();
    await page.until(() => page.detailReads.length === first + 1, 'new events to cause one read');
    Object.assign(page.row, { status: 'completed', running: false });
    await page.poll();
    await page.until(() => page.detailReads.length === first + 2, 'a new status to cause one read');
    await page.poll();
    assert.equal(page.detailReads.length, first + 2, 'and nothing after');
  } finally {
    await page.close();
  }
});

test('a change of account closes the panel and drops ?selected= from the address', async () => {
  announceAccount('alex');
  const page = await missionsPage();
  try {
    page.replaced.length = 0;
    await page.act(async () => { announceAccount('sable'); });
    await page.until(() => !page.panelOpen(), 'the panel to close');
    assert.equal(page.replaced.at(-1), '/missions', 'the address loses the previous account\'s mission');
  } finally {
    await page.close();
    announceAccount(null);
  }
});
