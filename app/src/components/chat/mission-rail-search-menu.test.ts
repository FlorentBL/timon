/**
 * A search result answers a right-click like a row of the list: an archived
 * result offers Restore, so a mission found by its words comes back without a
 * detour through the Archives view, and a live one offers Archive. The badge
 * follows the gesture at once, though the search answer is not read again.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitUntil } from '../../lib/test-wait';

import type { MissionSummary } from './chat-types';

function install(key: string, value: unknown) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}

type Call = { method: string; url: string };
const calls: Call[] = [];
const LIVE = '51e1a754-0000-4000-8000-000000000001';
const ARCHIVED = '9a0b0c0d-0000-4000-8000-000000000002';

const RESULTS = {
  q: 'noria',
  indexing: false,
  results: [
    {
      mission_id: LIVE, agent_name: 'acme.main', status: 'completed', started_at: 1, ts: Date.now() - 60_000,
      title: 'Noria live', task_id: null, task_title: null, mission: 'noria', match: 'text', role: 'assistant', fragments: 1,
      excerpt: [{ text: 'noria', match: true }],
    },
    {
      mission_id: ARCHIVED, agent_name: 'acme.main', status: 'completed', started_at: 1, ts: Date.now() - 120_000,
      title: 'Noria archived', task_id: null, task_title: null, mission: 'noria', match: 'text', role: 'assistant', fragments: 1,
      archived: true, excerpt: [{ text: 'noria', match: true }],
    },
  ],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function setupDom() {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  for (const key of [
    'window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'NodeFilter',
    'DocumentFragment', 'MutationObserver', 'CustomEvent', 'Event', 'InputEvent', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'getComputedStyle',
    'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage', 'sessionStorage',
  ] as const) install(key, key === 'self' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  install('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push({ method, url });
    if (url.startsWith('/api/ui/missions/find')) return json(RESULTS);
    // The archive explanation was already dismissed: Archive goes straight through.
    if (url.startsWith('/api/ui/prefs/dismissed-notices')) {
      return json(method === 'GET' ? { dismissed: ['@timon/missions:mission-archive-explainer'] } : { ok: true });
    }
    if (/^\/api\/ui\/missions\/[^/?]+\/(archive|unarchive)$/.test(url)) return json({ ok: true });
    return json({}, 404);
  });
  return dom;
}

function mission(id: string, title: string): MissionSummary {
  return { id, mission: title, title, status: 'completed', running: false, started_at: 1, ended_at: 2 };
}

test('a search result restores or archives from its right-click menu', async () => {
  const dom = await setupDom();
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { MissionRail } = await import('./mission-rail');
  let reloads = 0;

  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await React.act(async () => {
    root.render(React.createElement(MissionRail, {
      agentId: 'acme.main',
      missions: [mission('m-list', 'A mission of the normal list')],
      currentMissionId: null,
      onPick: () => {},
      onNew: () => {},
      archiveScope: { project: 'acme' },
      onMissionsChanged: () => { reloads += 1; },
    }));
  });
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const items = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
  const item = (label: string) => items().find((b) => b.textContent?.includes(label));
  const row = (id: string) => document.querySelector<HTMLElement>(`[data-mission-search-row="${id}"]`);
  const rightClick = async (id: string) => {
    await React.act(async () => {
      row(id)!.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    });
    await until(() => items().length > 0, 'the menu of the result to open');
  };

  try {
    await until(() => !!document.querySelector('[data-mission-search-toggle]'), 'the magnifier');
    await React.act(async () => { document.querySelector<HTMLButtonElement>('[data-mission-search-toggle]')!.click(); });
    await until(() => !!document.querySelector('input[type="search"]'), 'the search field');
    const input = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
    await React.act(async () => {
      setter.call(input, 'noria');
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await until(() => document.querySelectorAll('[data-mission-search-row]').length === 2, 'the two results');

    await rightClick(ARCHIVED);
    assert.equal(item('Archive'), undefined, 'an archived result does not offer Archive');
    await React.act(async () => { item('Restore')!.click(); });
    await until(() => !row(ARCHIVED)!.hasAttribute('data-mission-archived'), 'the badge to leave the restored result');
    assert.ok(calls.some((c) => c.method === 'POST' && c.url === `/api/ui/missions/${ARCHIVED}/unarchive`));
    await until(() => reloads === 1, 'the chat to read its list again');

    await rightClick(LIVE);
    assert.equal(item('Restore'), undefined, 'a live result does not offer Restore');
    await React.act(async () => { item('Archive')!.click(); });
    await until(() => row(LIVE)!.hasAttribute('data-mission-archived'), 'the badge on the archived result');
    assert.ok(calls.some((c) => c.method === 'POST' && c.url === `/api/ui/missions/${LIVE}/archive`));
  } finally {
    await React.act(async () => { root.unmount(); });
    host.remove();
  }
});
