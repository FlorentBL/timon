import assert from 'node:assert/strict';
import { waitUntil } from './test-wait';
import test from 'node:test';

/**
 * Activity › Missions shows what fits on screen first (40 rows), then the
 * whole page (200), which replaces it: the first rows stay on top in the same
 * order, no row is doubled or lost, the sums and the count say "…" while the
 * list fills, a filter with no match says it is loading instead of "none",
 * and a poll after the whole read never cuts the list back. A route that does
 * not say `has_more` is read whole after a full first batch.
 *
 * Same harness as `missions-deep-link.test.ts`.
 */
type Raw = { id: string; mission: string; title: string; agent_name: string; status: string; running: boolean; started_at: number; ended_at: number; total_cost_usd: number };

const NAMES = ['Alex', 'Sable', 'Cannelle', 'Indigo', 'Mousse', 'Prune'];
const now = Date.now();
const page: Raw[] = Array.from({ length: 200 }, (_, i) => ({
  id: `${String(i).padStart(8, '0')}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
  mission: `${NAMES[i % NAMES.length]} plan ${i}`,
  title: `${NAMES[i % NAMES.length]} plan ${i}`,
  agent_name: 'sable.main', status: 'completed', running: false,
  started_at: now - 60_000 - i * 1000, ended_at: now - 30_000 - i * 1000,
  total_cost_usd: 0.01,
}));

async function mount(answer: (limit: number) => unknown) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/missions', pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    if (!saved.has(key)) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  install('window', dom.window);
  install('self', dom.window);
  for (const key of ['document', 'navigator', 'HTMLElement', 'Element', 'Node', 'DocumentFragment', 'MutationObserver', 'NodeFilter', 'HTMLInputElement', 'SVGElement', 'Event', 'CustomEvent', 'FocusEvent', 'MouseEvent', 'KeyboardEvent', 'InputEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
    install(key, (dom.window as unknown as Record<string, unknown>)[key]);
  }
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const reads: number[] = [];
  let release: (() => void) | null = null;
  install('fetch', async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith('/api/ui/missions?')) {
      const limit = Number(new URLSearchParams(url.split('?')[1]).get('limit'));
      reads.push(limit);
      // The whole page waits for the test, so the first batch can be looked at.
      if (limit === 200 && reads.filter((l) => l === 200).length === 1) await new Promise<void>((r) => { release = r; });
      return Response.json(answer(limit));
    }
    if (url === '/api/ui/agents') return Response.json({ agents: [{ name: 'sable.main', project: 'atelier' }] });
    return Response.json({});
  });
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { AppRouterContext } = await import('next/dist/shared/lib/app-router-context.shared-runtime');
  const { SearchParamsContext, PathnameContext } = await import('next/dist/shared/lib/hooks-client-context.shared-runtime');
  const { resetSlotsForTests } = await import('./plugin-host/slots');
  resetSlotsForTests();
  const { setLocale } = await import('./i18n');
  setLocale('en');
  const { MissionsClient } = await import('../app/(main)/missions/missions-client');
  const router = { back() {}, forward() {}, refresh() {}, prefetch() {}, push() {}, replace() {} };
  const root = createRoot(document.getElementById('root')!);
  await React.act(async () => {
    root.render(
      React.createElement(AppRouterContext.Provider, { value: router as never },
        React.createElement(PathnameContext.Provider, { value: '/missions' },
          React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams('') as never },
            React.createElement(MissionsClient)))),
    );
  });
  const titles = () => Array.from(document.querySelectorAll('tbody tr.cursor-pointer')).map((tr) => tr.children[1]?.textContent ?? '');
  const text = () => document.body.textContent ?? '';
  const search = async (value: string) => {
    const input = document.querySelector('input[placeholder]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!;
    await React.act(async () => {
      setter.call(input, value);
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const teardown = async () => {
    release?.();
    await React.act(async () => { root.unmount(); });
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    resetSlotsForTests();
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  };
  return { reads, titles, text, search, until, release: () => { release?.(); }, teardown };
}

test('40 rows first, then the whole page in their place: same order, nothing doubled, sums once whole', async () => {
  const s = await mount((limit) => ({ missions: page.slice(0, limit), has_more: limit < 200 || false, next_cursor: null }));
  try {
    await s.until(() => s.titles().length === 40, 'the first batch on screen');
    assert.deepEqual(s.reads, [40, 200]);
    assert.deepEqual(s.titles(), page.slice(0, 40).map((m) => m.title));
    assert.match(s.text(), /…\s*missions/, 'the count waits for the whole list');

    // A search with no match among the first rows: loading, not "none".
    await s.search('no such plan');
    assert.equal(s.titles().length, 0);
    assert.match(s.text(), /Loading the missions…/);
    assert.doesNotMatch(s.text(), /No missions/);
    await s.search('');

    s.release();
    await s.until(() => s.titles().length === 200, 'the whole page');
    const shown = s.titles();
    assert.deepEqual(shown.slice(0, 40), page.slice(0, 40).map((m) => m.title), 'the first rows stay on top');
    assert.equal(new Set(shown).size, 200, 'no row doubled');
    assert.match(s.text(), /200\s*missions/);

    // Whole now: a search with no match says so.
    await s.search('no such plan');
    assert.match(s.text(), /No missions/);
    assert.doesNotMatch(s.text(), /Loading the missions…/);
  } finally {
    await s.teardown();
  }
});

test('a route without `has_more` is read whole after a full first batch; a short one is complete', async () => {
  // Older answers: no `has_more`, the rows asked for.
  const s = await mount((limit) => ({ missions: page.slice(0, limit) }));
  try {
    await s.until(() => s.titles().length === 40, 'the first batch');
    s.release();
    await s.until(() => s.titles().length === 200, 'the whole page');
    assert.deepEqual(s.reads.slice(0, 2), [40, 200]);
  } finally {
    await s.teardown();
  }
  const few = await mount(() => ({ missions: page.slice(0, 7) }));
  try {
    await few.until(() => few.titles().length === 7, 'the short list');
    assert.deepEqual(few.reads, [40], 'no second read for a list shorter than a screen');
    assert.match(few.text(), /7\s*missions/);
  } finally {
    await few.teardown();
  }
});
