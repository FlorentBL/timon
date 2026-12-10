/**
 * TODO #252 — deleting a mission for good from the Missions widget: "Delete"
 * in a row's menu opens a red warning that says Timon cannot get the mission back,
 * with "Archive" offered beside "Delete". Nothing is sent before the answer;
 * "Delete" calls the purge route (never `DELETE /api/ui/missions/:id`, which
 * stops a mission). A running mission, or one owned by someone else, gets no
 * "Delete" entry.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitUntil } from '../../lib/test-wait';

import type { MissionSummary } from './chat-types';
import { mayPurgeMission } from '../../lib/mission-purge';

function install(key: string, value: unknown) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}

type Call = { method: string; url: string };
const calls: Call[] = [];
let purgeStatus = 200;
const ME = { id: 'u-me', email: 'me@example.com', name: 'Me', is_superadmin: false, avatar_url: null };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function setupDom() {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  for (const key of [
    'window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'NodeFilter',
    'DocumentFragment', 'MutationObserver', 'CustomEvent', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'getComputedStyle',
    'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage', 'sessionStorage',
  ] as const) install(key, key === 'self' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  install('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push({ method, url });
    if (url.startsWith('/api/ui/auth/me')) return json({ user: ME });
    if (url.startsWith('/api/ui/prefs/dismissed-notices')) return json(method === 'GET' ? { dismissed: [] } : { ok: true });
    if (/^\/api\/ui\/missions\/[^/?]+\/purge$/.test(url)) return json(purgeStatus === 200 ? { ok: true } : { error: 'mission_running' }, purgeStatus);
    if (/^\/api\/ui\/missions\/[^/?]+\/archive$/.test(url)) return json({ ok: true });
    return json({}, 404);
  });
  return dom;
}
let domReady: ReturnType<typeof setupDom> | null = null;

async function mount(missions: MissionSummary[], currentMissionId: string | null = null) {
  const dom = await (domReady ??= setupDom());
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { MissionRail } = await import('./mission-rail');

  let reloads = 0;
  let news = 0;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await React.act(async () => {
    root.render(React.createElement(MissionRail, {
      agentId: 'demo.main',
      missions,
      currentMissionId,
      onPick: () => {},
      onNew: () => { news += 1; },
      archiveScope: { project: 'demo' },
      onMissionsChanged: () => { reloads += 1; },
    }));
  });
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const rowOf = (missionTitle: string) => Array.from(document.querySelectorAll<HTMLElement>('[data-mission-row]'))
    .find((node) => node.textContent?.includes(missionTitle));
  const items = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
  const item = (label: string) => items().find((b) => b.textContent?.trim() === label);
  const rightClick = async (missionTitle: string) => {
    await until(() => !!rowOf(missionTitle), `the row of "${missionTitle}"`);
    await React.act(async () => {
      rowOf(missionTitle)!.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    });
    await until(() => items().length > 0, `the menu of "${missionTitle}" to open`);
  };
  const closeMenu = async () => {
    await React.act(async () => {
      document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
  };
  const click = async (node: HTMLElement) => { await React.act(async () => { node.click(); }); };
  const dialog = () => document.querySelector<HTMLElement>('[data-mission-removal-dialog]');
  const choice = (key: string) => dialog()?.querySelector<HTMLButtonElement>(`[data-mission-removal-choice="${key}"]`) ?? null;
  const unmount = async () => { await React.act(async () => { root.unmount(); }); host.remove(); };
  return { until, rowOf, item, items, rightClick, closeMenu, click, dialog, choice, reloads: () => reloads, news: () => news, unmount };
}

function mission(id: string, title: string, extra: Partial<MissionSummary> = {}): MissionSummary {
  return { id, mission: title, title, status: 'completed', running: false, started_at: 1, ended_at: 2, owner: { id: ME.id, name: ME.name, avatar_url: null }, ...extra };
}

test('Delete warns in red, offers Archive beside it, and only purges on the answer', async () => {
  calls.length = 0;
  purgeStatus = 200;
  const ui = await mount([mission('m-1', 'Doomed one'), mission('m-2', 'Other one')], 'm-1');
  try {
    await ui.until(() => calls.some((c) => c.url.startsWith('/api/ui/auth/me')), 'the account to be read');
    await ui.rightClick('Doomed one');
    await ui.until(() => !!ui.item('Delete'), 'a Delete entry in the menu');
    await ui.click(ui.item('Delete')!);
    await ui.until(() => !!ui.dialog(), 'the warning');
    const box = ui.dialog()!;
    assert.ok(box.hasAttribute('data-danger'), 'the warning is the red one');
    assert.match(box.textContent ?? '', /Delete this mission for good\?/);
    assert.match(box.textContent ?? '', /cannot bring it back/);
    assert.match(box.textContent ?? '', /CLI kept of its sessions, except a session another mission still uses/, 'the CLI\'s own history is listed among what goes');
    assert.doesNotMatch(box.textContent ?? '', /is not erased/);
    assert.match(box.textContent ?? '', /Doomed one/);
    assert.ok(ui.choice('archive'), 'Archive is offered beside Delete');
    assert.equal(ui.choice('delete')?.className.includes('destructive'), true);
    assert.equal(calls.filter((c) => c.url.endsWith('/purge')).length, 0, 'nothing deleted before the answer');

    await ui.click(ui.choice('delete')!);
    await ui.until(() => !ui.rowOf('Doomed one'), 'the row to leave the list');
    assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/ui/missions/m-1/purge'));
    assert.ok(!calls.some((c) => c.method === 'DELETE'), 'the stop route is never used');
    await ui.until(() => ui.reloads() === 1, 'the chat to read its list again');
    assert.equal(ui.news(), 1, 'the open chat leaves the deleted mission');
  } finally {
    await ui.unmount();
  }
});

test('Archive in the warning archives instead, and deletes nothing', async () => {
  calls.length = 0;
  const ui = await mount([mission('m-3', 'Saved one')]);
  try {
    await ui.rightClick('Saved one');
    await ui.until(() => !!ui.item('Delete'), 'a Delete entry in the menu');
    await ui.click(ui.item('Delete')!);
    await ui.until(() => !!ui.choice('archive'), 'the warning');
    await ui.click(ui.choice('archive')!);
    await ui.until(() => calls.some((c) => c.url === '/api/ui/missions/m-3/archive'), 'the archive call');
    assert.equal(calls.filter((c) => c.url.endsWith('/purge')).length, 0);
  } finally {
    await ui.unmount();
  }
});

test('a refused purge puts the row back', async () => {
  calls.length = 0;
  purgeStatus = 409;
  const ui = await mount([mission('m-4', 'Busy one')]);
  try {
    await ui.rightClick('Busy one');
    await ui.until(() => !!ui.item('Delete'), 'a Delete entry in the menu');
    await ui.click(ui.item('Delete')!);
    await ui.until(() => !!ui.choice('delete'), 'the warning');
    await ui.click(ui.choice('delete')!);
    await ui.until(() => calls.some((c) => c.url.endsWith('/purge')), 'the purge call');
    await ui.until(() => !!ui.rowOf('Busy one'), 'the row to come back');
    assert.equal(ui.reloads(), 0);
  } finally {
    purgeStatus = 200;
    await ui.unmount();
  }
});

test('Delete is offered for a mission the person owns and that does not run', () => {
  const owned = { running: false, owner: { id: ME.id, name: ME.name, avatar_url: null } };
  assert.equal(mayPurgeMission(owned, ME), true);
  assert.equal(mayPurgeMission({ ...owned, running: true }, ME), false, 'a running mission is stopped first');
  assert.equal(mayPurgeMission({ running: false, owner: { id: 'u-other', name: 'Other', avatar_url: null } }, ME), false);
  assert.equal(mayPurgeMission({ running: false, owner: null }, ME), false, 'an unowned mission is a superadmin\'s');
  assert.equal(mayPurgeMission({ running: false, owner: null }, { ...ME, is_superadmin: true }), true);
  assert.equal(mayPurgeMission(owned, null), false, 'not while the account is unknown');
});
