import assert from 'node:assert/strict';
import test from 'node:test';
import type { PluginCardData } from '@/components/plugin-card';
import type { PluginRight } from './plugin-permission-requests';

const plugin: PluginCardData = {
  id: 'example-permission-request', pkg: 'example-permission-request', label: 'Permission request example',
  description: 'Requests permission to start missions and read an HTTP status service.',
  author: 'Timon', signed: false, coverUrl: null, screenshots: [], version: '1.0.0', kinds: ['behavior'],
  slots: [], route: null, declares: {}, modifies: [], contains: [], settings: [], source: 'third-party',
  tier: null, enabled: true, blockedReason: null,
};
const RIGHTS = '/api/ui/plugins/-/rights/example-permission-request';
const POLICY = '/api/ui/plugins/-/policy/example-permission-request';
const spawn = { kind: 'missions:spawn' } as const;
const host = { kind: 'http:outbound', host: 'status.example.com' } as const;
const wildcard = { kind: 'http:outbound', host: '*.reports.example.com' } as const;
const reviewId = '39a3c2a8-a550-43cb-bede-3de654aeaaf7';

test('the installed plugin sheet keeps decided rights visible and supports withdrawal and fresh approval', async (context) => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const React = await import('react');
  const browser = dom.window as unknown as Record<string, unknown>;
  browser.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const install = (name: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  };
  install('window', dom.window);
  install('self', dom.window);
  install('React', React);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  for (const name of ['document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'NodeFilter', 'MutationObserver', 'CustomEvent', 'Event', 'getComputedStyle']) {
    install(name, browser[name]);
  }
  const rights: PluginRight[] = [
    { scope: spawn, state: 'pending', requestId: reviewId },
    { scope: host, state: 'approved', withdraw: true },
    { scope: wildcard, state: 'refused' },
  ];
  install('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/ui/auth/me') return Response.json({ user: { id: 'viewer', is_superadmin: true } });
    if (url === RIGHTS) return Response.json({ rights });
    if (url === '/api/ui/plugins/-/account-links?scope=all&plugin=example-permission-request') return Response.json({ links: [] });
    if (url === `${RIGHTS}/withdraw`) {
      assert.equal(init?.method, 'POST');
      assert.deepEqual(JSON.parse(String(init?.body)), host);
      rights[1] = { scope: host, state: 'not-granted' };
      return Response.json({ rights });
    }
    if (url === POLICY) {
      assert.equal(init?.method, 'POST');
      assert.deepEqual(JSON.parse(String(init?.body)), wildcard);
      rights[2] = { scope: wildcard, state: 'approved', withdraw: true };
      return Response.json({ status: 'approved' });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  const { createRoot } = await import('react-dom/client');
  const { PluginDetailDialog } = await import('@/components/plugin-detail-dialog');
  const root = createRoot(document.getElementById('root')!);
  try {
    await React.act(async () => root.render(React.createElement(PluginDetailDialog, {
      plugin, open: true, onOpenChange() {}, onToggle() {},
    })));
    const section = document.querySelector<HTMLElement>('section[aria-label="Rights"]')!;
    assert.ok(section);
    const buttons = () => Array.from(section.querySelectorAll('button'));
    assert.deepEqual(buttons().map((button) => button.textContent), ['Allow', 'Withdraw', 'Allow']);
    assert.match(section.textContent!, /Awaiting approval.*Granted.*Refused/);

    await React.act(async () => buttons()[1]!.click());
    assert.match(section.textContent!, /status\.example\.comNot granted/);
    await React.act(async () => buttons()[2]!.click());
    const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'));
    const review = dialogs.find((dialog) => dialog.textContent?.includes('Allow plugin access'))!;
    assert.ok(review);
    assert.match(review.textContent!, /\*\.reports\.example\.com/);
    assert.doesNotMatch(review.textContent!, /Refuse/);
    const approve = Array.from(review.querySelectorAll('button')).find((button) => button.textContent === 'Allow')!;
    await React.act(async () => approve.click());
    assert.match(section.textContent!, /\*\.reports\.example\.comGranted/);
  } finally {
    await React.act(async () => {
      root.unmount();
      // Radix restores focus on the next timer after a dialog closes.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    dom.window.close();
  }
});

test('the plugin sheet grants the board of a chosen project and withdraws it again', async (context) => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const React = await import('react');
  const browser = dom.window as unknown as Record<string, unknown>;
  browser.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const install = (name: string, value: unknown) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  };
  install('window', dom.window);
  install('self', dom.window);
  install('React', React);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  for (const name of ['document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'Node', 'NodeFilter', 'MutationObserver', 'CustomEvent', 'Event', 'getComputedStyle']) {
    install(name, browser[name]);
  }
  const board = { kind: 'kanban:read:project' } as const;
  const choice: PluginRight = { scope: board, state: 'not-granted' };
  let rights: PluginRight[] = [choice];
  const posted: unknown[] = [];
  install('fetch', async (url: string, init?: RequestInit) => {
    if (url === '/api/ui/auth/me') return Response.json({ user: { id: 'viewer', is_superadmin: true } });
    if (url === RIGHTS) return Response.json({ rights });
    if (url === '/api/ui/plugins/-/account-links?scope=all&plugin=example-permission-request') return Response.json({ links: [] });
    if (url === '/api/ui/projects') return Response.json({ projects: [{ slug: 'alpha' }, { slug: 'beta' }] });
    if (url === POLICY || url === `${RIGHTS}/withdraw`) {
      assert.equal(init?.method, 'POST');
      const body = JSON.parse(String(init?.body));
      posted.push([url === POLICY ? 'grant' : 'withdraw', body]);
      rights = url === POLICY
        ? [{ scope: body, state: 'approved', withdraw: true }, choice]
        : [choice];
      return Response.json({ status: 'approved', rights });
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  const { createRoot } = await import('react-dom/client');
  const { PluginDetailDialog } = await import('@/components/plugin-detail-dialog');
  const root = createRoot(document.getElementById('root')!);
  try {
    await React.act(async () => root.render(React.createElement(PluginDetailDialog, {
      plugin, open: true, onOpenChange() {}, onToggle() {},
    })));
    const section = document.querySelector<HTMLElement>('section[aria-label="Rights"]')!;
    assert.ok(section);
    const buttons = () => Array.from(section.querySelectorAll('button'));
    assert.deepEqual(buttons().map((button) => button.textContent), ['Allow']);
    assert.match(section.textContent!, /Read a project's KanbanChoose the projects/);

    await React.act(async () => buttons()[0]!.click());
    const review = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'))
      .find((dialog) => dialog.textContent?.includes('Allow plugin access'))!;
    assert.ok(review);
    const approve = () => Array.from(review.querySelectorAll('button')).find((button) => button.textContent === 'Allow')!;
    const picker = review.querySelector('select')!;
    assert.deepEqual(Array.from(picker.options).map((option) => option.value), ['', 'alpha', 'beta']);
    assert.equal(approve().disabled, true, 'nothing is allowed before a project is chosen');
    await React.act(async () => approve().click());
    assert.deepEqual(posted, []);

    await React.act(async () => {
      picker.value = 'beta';
      picker.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
    assert.equal(approve().disabled, false);
    await React.act(async () => approve().click());
    assert.deepEqual(posted, [['grant', { ...board, project: 'beta' }]]);
    assert.match(section.textContent!, /Kanban of betaIts background jobs can read this project's tasks/);
    assert.deepEqual(buttons().map((button) => button.textContent), ['Withdraw', 'Allow']);

    await React.act(async () => buttons()[0]!.click());
    assert.deepEqual(posted[1], ['withdraw', { ...board, project: 'beta' }]);
    assert.deepEqual(buttons().map((button) => button.textContent), ['Allow']);
  } finally {
    await React.act(async () => {
      root.unmount();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    dom.window.close();
  }
});
