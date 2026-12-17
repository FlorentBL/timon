/**
 * The rail shown on the first rows of its list (`?first=`), the rest on its
 * way: no filter or empty list says "none", and the count waits for the whole
 * list instead of giving the number of rows read so far.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { MissionSummary } from './chat-types';

function install(key: string, value: unknown) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}

async function setupDom() {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  for (const key of [
    'window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'NodeFilter',
    'DocumentFragment', 'MutationObserver', 'CustomEvent', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle',
    'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage', 'sessionStorage',
  ] as const) install(key, key === 'self' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);
  // The rail's side reads (agents, stored layout) answer empty: nothing here depends on them.
  install('fetch', async () => new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } }));
  return dom;
}

function mission(id: string, title: string): MissionSummary {
  return { id, mission: title, title, status: 'completed', running: false, started_at: 1, ended_at: 2 };
}

test('while the list fills, no "none" and no count; once whole, both come back', async () => {
  await setupDom();
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { MissionRail } = await import('./mission-rail');
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const render = (missions: MissionSummary[], loading: boolean) => React.act(async () => {
    root.render(React.createElement(MissionRail, {
      agentId: 'cannelle.main', missions, loading, currentMissionId: null, onPick: () => {}, onNew: () => {},
    }));
  });
  const text = () => host.textContent ?? '';
  try {
    await render([], true);
    assert.match(text(), /Loading the missions…/);
    assert.doesNotMatch(text(), /No missions/, 'an empty first read is no empty list');
    assert.match(text(), /All · …/, 'the count waits for the whole list');

    await render([mission('m-1', 'Indigo report'), mission('m-2', 'Mousse notes')], true);
    assert.match(text(), /Indigo report/, 'the first rows are shown at once');
    assert.match(text(), /All · …/);

    await render([mission('m-1', 'Indigo report'), mission('m-2', 'Mousse notes'), mission('m-3', 'Prune draft')], false);
    assert.match(text(), /All · 3/);
    assert.match(text(), /Indigo report[\s\S]*Prune draft/);

    await render([], false);
    assert.match(text(), /No missions/, 'a whole empty list says so');
  } finally {
    await React.act(async () => { root.unmount(); });
    host.remove();
  }
});
