/**
 * The project panel's Usage section and token budget (issue #87): both read
 * through the web app's own proxy (`/api/ui/…`, the daemon's path answers 404
 * to a browser), who may change the project's settings sets the budget, and a
 * reader of a project with nothing to show gets no section.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { waitUntil } from '../../lib/test-wait';

type Call = { method: string; url: string; body: unknown };
type Budget = { tokens: number; period: 'day' | 'week' } | null;

function daemon({ manage, budget = null, used = 0 }: { manage: boolean; budget?: Budget; used?: number }) {
  const calls: Call[] = [];
  let stored = budget;
  const fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url === '/api/ui/auth/me') return json({ user: null, needsSetup: false, can: manage ? null : {} });
    if (url.startsWith('/api/ui/projects/acme/usage')) return json({ rows: [] });
    if (url === '/api/ui/projects/acme/budget') {
      if (method === 'PUT') stored = body as Budget;
      if (method === 'DELETE') stored = null;
      return json({ budget: stored, used: stored ? used : null, reached: stored ? used >= stored.tokens : false });
    }
    return new Response('{"error":"not_found"}', { status: 404 });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

async function mount(fake: typeof globalThis.fetch) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Element', 'Node',
    'MutationObserver', 'CustomEvent', 'Event', 'MouseEvent', 'DocumentFragment'] as const) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('getComputedStyle', dom.window.getComputedStyle.bind(dom.window));
  install('IS_REACT_ACT_ENVIRONMENT', true);
  install('fetch', fake);

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale, getLocale } = await import('@/lib/i18n');
  const previousLocale = getLocale();
  setLocale('en');
  const { refreshMe } = await import('@/hooks/use-me');
  await refreshMe();
  const { UsageSection } = await import('./usage-section');

  const root = createRoot(document.getElementById('root')!);
  await React.act(async () => {
    root.render(React.createElement(UsageSection, { slug: 'acme', project: null, data: {} as never, lead: null, onClose: () => {} }));
  });
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const click = async (selector: string) => {
    await React.act(async () => { document.querySelector<HTMLElement>(selector)!.click(); });
  };
  const unmount = async () => {
    await React.act(async () => { root.unmount(); });
    setLocale(previousLocale);
    dom.window.close();
    for (const [k, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, k, descriptor);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  };
  return { React, until, click, unmount };
}

const text = () => document.getElementById('root')?.textContent ?? '';

test('every address the section reads has its route in the web app', () => {
  for (const name of ['usage', 'budget']) {
    assert.ok(existsSync(join(process.cwd(), 'src', 'app', 'api', 'ui', 'projects', '[slug]', name, 'route.ts')), name);
  }
});

test('who may change the settings sees the budget of a project that consumed nothing, and removes it', async () => {
  const fake = daemon({ manage: true, budget: { tokens: 2000, period: 'week' }, used: 2500 });
  const m = await mount(fake.fetch);
  try {
    await m.until(() => document.querySelector('[data-project-budget="week"]') !== null, 'the budget row');
    assert.match(text(), /2,500 of 2,000 tokens · last 7 days · reached, no new task starts/);
    await m.click('[data-project-budget-edit]');
    const remove = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Remove')!;
    await m.React.act(async () => { remove.click(); });
    await m.until(() => document.querySelector('[data-project-budget="none"]') !== null, 'no budget');
    assert.ok(fake.calls.some((c) => c.method === 'DELETE' && c.url === '/api/ui/projects/acme/budget'));
  } finally {
    await m.unmount();
  }
});

test('a reader sees the figure without a control, and no section when there is nothing', async () => {
  const withBudget = await mount(daemon({ manage: false, budget: { tokens: 2000, period: 'day' }, used: 10 }).fetch);
  try {
    await withBudget.until(() => document.querySelector('[data-project-budget="day"]') !== null, 'the budget row');
    assert.equal(document.querySelectorAll('[data-project-budget-edit]').length, 0);
  } finally {
    await withBudget.unmount();
  }

  const fake = daemon({ manage: false });
  const empty = await mount(fake.fetch);
  try {
    await empty.until(() => fake.calls.length >= 3 && text() === '', 'nothing painted');
  } finally {
    await empty.unmount();
  }
});
