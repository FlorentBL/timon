/**
 * Pinning from the Missions widget: "Pin" sits next to "Archive" in a row's
 * menu, the pinned row moves to the head of the list with a pin picto, and
 * "Unpin" sends it back among the others. The pins older than the list
 * (`pinned`) head it too. The Archives view offers no pin.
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
let refuse = false;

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
    if (/^\/api\/ui\/missions\/[^/?]+\/(pin|unpin)$/.test(url)) return refuse ? json({ error: 'no' }, 403) : json({ ok: true });
    if (url.startsWith('/api/ui/missions?') && url.includes('archived=only')) return json({ missions: [mission('m-9', 'Old one')] });
    return json({}, 404);
  });
  return dom;
}
let domReady: ReturnType<typeof setupDom> | null = null;

async function mount(missions: MissionSummary[], pinned?: MissionSummary[]) {
  const dom = await (domReady ??= setupDom());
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
      agentId: 'demo.main',
      missions,
      pinned,
      currentMissionId: null,
      onPick: () => {},
      onNew: () => {},
      archiveScope: { project: 'demo' },
      onMissionsChanged: () => { reloads += 1; },
    }));
  });
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-mission-row]'));
  const order = () => rows().map((node) => node.getAttribute('data-mission-row'));
  const rowOf = (id: string) => rows().find((node) => node.getAttribute('data-mission-row') === id);
  const pinMark = (id: string) => rowOf(id)?.querySelector('[data-mission-pinned]') ?? null;
  const items = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
  const item = (label: string) => items().find((b) => b.textContent?.trim() === label);
  const rightClick = async (id: string) => {
    await until(() => !!rowOf(id), `the row ${id}`);
    await React.act(async () => {
      rowOf(id)!.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
    });
    await until(() => items().length > 0, `the menu of ${id} to open`);
  };
  const click = async (node: HTMLElement) => { await React.act(async () => { node.click(); }); };
  const unmount = async () => { await React.act(async () => { root.unmount(); }); host.remove(); };
  return { dom, React, until, order, rowOf, pinMark, items, item, rightClick, click, reloads: () => reloads, unmount };
}

function mission(id: string, title: string, pinnedAt: number | null = null): MissionSummary {
  return { id, mission: title, title, status: 'completed', running: false, started_at: 1, ended_at: 2, pinned: pinnedAt !== null, pinned_at: pinnedAt };
}

test('Pin sits next to Archive, and the pinned row heads the list with its picto', async () => {
  calls.length = 0;
  const ui = await mount([mission('m-1', 'First'), mission('m-2', 'Second'), mission('m-3', 'Third')]);
  try {
    assert.deepEqual(ui.order(), ['m-1', 'm-2', 'm-3']);
    assert.equal(ui.pinMark('m-3'), null);
    await ui.rightClick('m-3');
    const labels = ui.items().map((b) => b.textContent?.trim());
    assert.equal(labels.indexOf('Pin') + 1, labels.indexOf('Archive'), 'Pin comes right before Archive');
    await ui.click(ui.item('Pin')!);
    await ui.until(() => ui.order()[0] === 'm-3', 'the pinned row to move up');
    assert.ok(ui.pinMark('m-3'), 'the row carries the pin picto');
    assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/ui/missions/m-3/pin'));
    await ui.until(() => ui.reloads() === 1, 'the chat to read its list again');
  } finally {
    await ui.unmount();
  }
});

test('Unpin sends the row back among the others by activity', async () => {
  calls.length = 0;
  const ui = await mount([mission('m-1', 'First'), mission('m-2', 'Second', 5)]);
  try {
    assert.deepEqual(ui.order(), ['m-2', 'm-1']);
    await ui.rightClick('m-2');
    assert.equal(ui.item('Pin'), undefined);
    await ui.click(ui.item('Unpin')!);
    await ui.until(() => ui.order()[0] === 'm-1', 'the unpinned row to go back');
    assert.equal(ui.pinMark('m-2'), null);
    assert.ok(calls.some((c) => c.method === 'POST' && c.url === '/api/ui/missions/m-2/unpin'));
  } finally {
    await ui.unmount();
  }
});

test('a refused pin puts the row back where it was', async () => {
  refuse = true;
  const ui = await mount([mission('m-1', 'First'), mission('m-2', 'Second')]);
  try {
    await ui.rightClick('m-2');
    await ui.click(ui.item('Pin')!);
    await ui.until(() => calls.some((c) => c.url === '/api/ui/missions/m-2/pin'), 'the pin request');
    await ui.until(() => ui.order()[0] === 'm-1' && ui.pinMark('m-2') === null, 'the row to go back');
    assert.equal(ui.reloads(), 0);
  } finally {
    refuse = false;
    await ui.unmount();
  }
});

test('pins older than the list head it, the most recent pin first', async () => {
  const ui = await mount(
    [mission('m-1', 'Recent'), mission('m-2', 'Pinned here', 10)],
    [mission('m-old', 'Pinned long ago', 20), mission('m-2', 'Pinned here', 10)],
  );
  try {
    assert.deepEqual(ui.order(), ['m-old', 'm-2', 'm-1'], 'a pin also on the page is listed once');
    assert.ok(ui.pinMark('m-old'));
  } finally {
    await ui.unmount();
  }
});

test('the Archives view offers no pin', async () => {
  const ui = await mount([mission('m-1', 'Current')]);
  try {
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Filter missions"]')!;
    await ui.React.act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new ui.dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await ui.until(() => !!document.querySelector('[data-mission-view="archives"]'), 'the view choice in the filter');
    await ui.click(document.querySelector<HTMLElement>('[data-mission-view="archives"]')!);
    await ui.until(() => !!ui.rowOf('m-9'), 'the archived mission');
    await ui.rightClick('m-9');
    assert.ok(ui.item('Restore'));
    assert.equal(ui.item('Pin'), undefined);
  } finally {
    await ui.unmount();
  }
});

test('the list follows its own props: the chat around it renders without redrawing its rows', async () => {
  await (domReady ??= setupDom());
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { MissionRail } = await import('./mission-rail');
  // Read by each render of the list, and by nothing else.
  let reads = 0;
  const archiveScope = { get project() { reads += 1; return 'demo'; } };
  const props = {
    agentId: 'demo.main', missions: [mission('m-1', 'First')], currentMissionId: null,
    onPick: () => {}, onNew: () => {}, archiveScope,
  };
  let renderChat: () => void = () => {};
  function Chat({ missions }: { missions: MissionSummary[] }) {
    const [, again] = React.useReducer((n: number) => n + 1, 0);
    renderChat = again;
    return React.createElement(MissionRail, { ...props, missions });
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await React.act(async () => { root.render(React.createElement(Chat, { missions: props.missions })); });
    await waitUntil(React.act, () => host.querySelectorAll('[data-mission-row]').length === 1, 'the row');
    reads = 0;
    await React.act(async () => { renderChat(); });
    assert.equal(reads, 0, 'the list did not render');
    await React.act(async () => { root.render(React.createElement(Chat, { missions: [...props.missions, mission('m-2', 'Second')] })); });
    await waitUntil(React.act, () => host.querySelectorAll('[data-mission-row]').length === 2, 'the new row');
    assert.ok(reads > 0, 'a new mission renders it');
  } finally {
    await React.act(async () => { root.unmount(); });
    host.remove();
  }
});
