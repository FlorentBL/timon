/**
 * The service worker keeps the app icon's badge right while the app is closed:
 * a push sets it to what waits in the notification drawer, a click, a swipe or
 * a `close` order lower it, and the page's "nothing unread" clears it.
 * `public/sw.js` runs here in a `vm` context with the few worker globals it touches.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const SW = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'sw.js'), 'utf8');
const ORIGIN = 'https://app.test';

type Listener = (event: Record<string, unknown>) => void;
type Shown = { tag: string; closed: boolean; close(): void };

function worker(options: { badging?: boolean } = {}) {
  const badging = options.badging !== false;
  const listeners = new Map<string, Listener>();
  const drawer: Shown[] = [];
  const badge: Array<number | 'clear'> = [];
  const navigator: Record<string, unknown> = { language: 'en' };
  if (badging) {
    navigator.setAppBadge = async (count: number) => { badge.push(count); };
    navigator.clearAppBadge = async () => { badge.push('clear'); };
  }
  const self = {
    location: { origin: ORIGIN },
    navigator,
    addEventListener: (type: string, fn: Listener) => { listeners.set(type, fn); },
    skipWaiting: () => undefined,
    registration: {
      showNotification: async (_title: string, opts: { tag: string }) => {
        const at = drawer.findIndex((n) => n.tag === opts.tag && !n.closed);
        if (at >= 0) drawer[at]!.closed = true;
        const entry: Shown = { tag: opts.tag, closed: false, close() { entry.closed = true; } };
        drawer.push(entry);
      },
      getNotifications: async (filter?: { tag?: string }) =>
        drawer.filter((n) => !n.closed && (!filter?.tag || n.tag === filter.tag)),
    },
    clients: { claim: async () => undefined, matchAll: async () => [], openWindow: async () => undefined },
  };
  const fetch = async (url: string) => {
    if (url === '/manifest.webmanifest') return { ok: true, json: async () => ({ short_name: 'Timon', icons: [{ src: '/icon.png' }] }) };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  vm.runInNewContext(SW, { self, fetch, URL, JSON, Promise, AbortSignal, setTimeout: (fn: () => void) => { fn(); return 0; }, console });

  async function dispatch(type: string, event: Record<string, unknown>): Promise<void> {
    const pending: Promise<unknown>[] = [];
    listeners.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => { pending.push(p); } });
    await Promise.all(pending);
  }
  return {
    badge,
    push: (data: unknown) => dispatch('push', { data: { json: () => data } }),
    click: (tag: string) => {
      const shown = drawer.find((n) => n.tag === tag && !n.closed)!;
      return dispatch('notificationclick', { action: '', notification: { data: { url: '/notifications', tag }, close: () => shown.close() } });
    },
    swipe: (tag: string) => {
      drawer.find((n) => n.tag === tag && !n.closed)!.close();
      return dispatch('notificationclose', {});
    },
    message: (data: unknown, source: unknown = { type: 'window' }) => dispatch('message', { data, source }),
  };
}

const card = (tag: string) => ({ kind: 'notification', id: tag, title: 'Bash?', body: '', tag, url: null, urgent: false });

test('each push raises the badge to the number of notifications waiting', async () => {
  const sw = worker();
  await sw.push(card('a'));
  await sw.push(card('b'));
  // The same tag replaces the line: still two.
  await sw.push(card('b'));
  assert.deepEqual(sw.badge, [1, 2, 2]);
});

test('a click or a swipe lowers the badge, the last one clears it', async () => {
  const sw = worker();
  await sw.push(card('a'));
  await sw.push(card('b'));
  await sw.click('a');
  await sw.swipe('b');
  assert.deepEqual(sw.badge, [1, 2, 1, 'clear']);
});

test('a close order from the daemon lowers the badge', async () => {
  const sw = worker();
  await sw.push(card('a'));
  await sw.push({ kind: 'close', tag: 'a' });
  assert.deepEqual(sw.badge, [1, 'clear']);
});

test('the page reporting zero unread clears the badge; a positive count or a foreign sender is ignored', async () => {
  const sw = worker();
  await sw.push(card('a'));
  await sw.message({ type: 'timon:unread', count: 3 });
  await sw.message({ type: 'timon:unread', count: 0 }, null);
  await sw.message({ type: 'other', count: 0 });
  assert.deepEqual(sw.badge, [1]);
  await sw.message({ type: 'timon:unread', count: 0 });
  assert.deepEqual(sw.badge, [1, 'clear']);
});

test('without the Badging API the notification still shows and nothing throws', async () => {
  const sw = worker({ badging: false });
  await sw.push(card('a'));
  await sw.click('a');
  await sw.message({ type: 'timon:unread', count: 0 });
  assert.deepEqual(sw.badge, []);
});
