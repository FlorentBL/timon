/**
 * The Cockpit's recent-missions tile asks for the 12 rows it shows, not for
 * a 200-row page, and shows the same rows in the same order: the daemon's
 * page is newest start first, as the tile sorts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

function install(key: string, value: unknown) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}

const NAMES = ['Alex', 'Sable', 'Cannelle', 'Indigo', 'Mousse', 'Prune'];
/** The daemon's page: newest start first, as many rows as asked (200 when no limit). */
const page = (limit: number) => Array.from({ length: limit }, (_, i) => ({
  id: `m-${String(i).padStart(3, '0')}`, agent_name: 'sable', started_at: 1_000_000 - i * 1000,
  title: `${NAMES[i % NAMES.length]} review ${i}`,
}));

test('the tile reads the 12 rows it shows, and shows what a 200-row read showed', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'MutationObserver', 'getComputedStyle', 'DocumentFragment', 'CustomEvent', 'localStorage', 'sessionStorage', 'requestAnimationFrame', 'cancelAnimationFrame'] as const) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('self', dom.window);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const asked: string[] = [];
  install('fetch', async (input: string | URL) => {
    const url = String(input);
    asked.push(url);
    const limit = Number(new URL(url, 'http://localhost').searchParams.get('limit') ?? '200');
    return new Response(JSON.stringify({ missions: page(limit) }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { setLocale } = await import('@/lib/i18n');
  setLocale('en');
  const { RecentMissions } = await import('./starter-widgets');
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await React.act(async () => { root.render(React.createElement(RecentMissions)); });
    await React.act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    assert.deepEqual(asked, ['/api/ui/missions?limit=12']);
    const shown = Array.from(host.querySelectorAll('li')).map((li) => li.textContent);
    const before = page(200).slice(0, 12).map((m) => m.title);
    assert.deepEqual(shown, before, 'same rows, same order as the 200-row read');
  } finally {
    await React.act(async () => { root.unmount(); });
    host.remove();
    dom.window.close();
  }
});
