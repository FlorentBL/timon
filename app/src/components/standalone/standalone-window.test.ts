/**
 * The window of a standalone app: its title bar, the page of its plugin alone,
 * and the states that replace a blank window (Timon not answering, a session
 * that ended, an app uninstalled, a plugin turned off). Then what the page may
 * ask of the window through `useStandaloneApp()`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import type { StandaloneAppState } from '@/lib/standalone-app';
import type { StandaloneAppValue } from './standalone-app-context';

Object.defineProperty(globalThis, 'React', { value: React, configurable: true, writable: true });

const ID = 'app_0123456789abcdef';
const LOGO = 'data:image/svg+xml;base64,PHN2Zy8+';
const APP = { id: ID, pluginId: 'acme-mail', name: 'My Mail', logo: LOGO };
const READY: StandaloneAppState = { kind: 'ready', app: APP, pagePath: '/acme-mail/inbox', permissions: ['badge'] };

async function withDom(t: test.TestContext, desktop: Record<string, unknown> | null = null) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: `http://localhost/standalone/${ID}`, pretendToBeVisual: true });
  if (desktop) Object.defineProperty(dom.window, 'timonDesktop', { value: { restartAfterSetup: async () => {}, ...desktop }, configurable: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['window', 'document', 'navigator', 'sessionStorage', 'HTMLElement', 'Element', 'Node', 'SVGElement', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'CustomEvent', 'NodeFilter', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'IS_REACT_ACT_ENVIRONMENT']) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === 'window' ? dom.window : key === 'IS_REACT_ACT_ENVIRONMENT' ? true : Reflect.get(dom.window, key);
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const slots = await import('@/lib/plugin-host/slots');
  slots.resetSlotsForTests();
  const undeclare = slots.declareSlot('page', 'keyed', 'standalone-test');
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const act = async (fn: () => unknown) => { await React.act(async () => { await fn(); }); };
  t.after(async () => {
    await act(() => root.unmount());
    undeclare();
    slots.resetSlotsForTests();
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  return { dom, root, act, slots, doc: dom.window.document };
}

/** A daemon whose answers the test hands out one by one; the last one repeats. */
function daemon(...answers: StandaloneAppState[]) {
  const calls: string[] = [];
  return {
    calls,
    load: async (id: string): Promise<StandaloneAppState> => {
      calls.push(id);
      return answers.length > 1 ? answers.shift()! : answers[0]!;
    },
  };
}

function text(doc: Document): string {
  return doc.body.textContent ?? '';
}

function button(doc: Document, label: string): HTMLButtonElement {
  const found = Array.from(doc.querySelectorAll('button')).find((b) => b.textContent === label);
  assert.ok(found, `a "${label}" button`);
  return found as HTMLButtonElement;
}

test('Timon not answering gets a reconnection screen, never a blank window, and the page once it answers', async (t) => {
  const { root, act, slots, doc } = await withDom(t);
  sessionStorage.setItem(`timon:standalone-app:${ID}`, JSON.stringify({ name: 'My Mail', logo: LOGO }));
  slots.register({ slot: 'page', pluginId: 'acme-mail', key: '/acme-mail/inbox' }, () => React.createElement('p', { 'data-page': '' }, 'Inbox of Acme'));
  const fake = daemon({ kind: 'unreachable' }, READY);
  const { StandaloneWindow } = await import('./standalone-window');
  await act(() => root.render(React.createElement(StandaloneWindow, { id: ID, load: fake.load })));
  assert.match(text(doc), /Timon is not answering/);
  assert.match(text(doc), /My Mail needs Timon to run/, 'the window still says whose window it is');
  assert.ok(doc.querySelector('[role="status"]'), 'a screen reader hears that it changes by itself');
  assert.ok(!doc.querySelector('[data-page]'));

  await act(() => button(doc, 'Try again now').click());
  assert.deepEqual(fake.calls, [ID, ID]);
  assert.equal(doc.querySelector('[data-page]')?.textContent, 'Inbox of Acme');
  const bar = doc.querySelector('header[data-standalone-bar]');
  assert.ok(bar?.classList.contains('timon-topbar-bar'), 'the bar is the window\'s drag area');
  assert.equal(bar?.querySelector('h1')?.textContent, 'My Mail');
  assert.equal(bar?.querySelector('img')?.getAttribute('src'), LOGO);
  assert.equal(doc.title, 'My Mail');
  assert.ok(doc.querySelector('[data-timon-layout="app-frame"]'));
});

test('the page stays mounted when Timon stops answering, and the bar says it reconnects', async (t) => {
  const { root, act, slots, doc, dom } = await withDom(t);
  slots.register({ slot: 'page', pluginId: 'acme-mail', key: '/acme-mail/*' }, () => React.createElement('input', { 'data-page': '', defaultValue: 'draft' }));
  const fake = daemon(READY, { kind: 'unreachable' });
  const { StandaloneWindow } = await import('./standalone-window');
  await act(() => root.render(React.createElement(StandaloneWindow, { id: ID, load: fake.load })));
  assert.ok(doc.querySelector('[data-page]'), 'a wildcard page of the plugin serves its sub-route');
  await act(() => { doc.dispatchEvent(new dom.window.Event('visibilitychange')); });
  assert.ok(doc.querySelector('[data-page]'), 'nothing the person typed is lost');
  assert.match(doc.querySelector('header')?.textContent ?? '', /Reconnecting/);
});

test('a plugin turned off says so, with the way to Timon\'s plugins', async (t) => {
  const opened: unknown[] = [];
  const { root, act, doc } = await withDom(t, { openWindow: async (request: unknown) => { opened.push(request); return { opened: true }; } });
  const fake = daemon({ kind: 'unavailable', app: APP });
  const { StandaloneWindow } = await import('./standalone-window');
  await act(() => root.render(React.createElement(StandaloneWindow, { id: ID, load: fake.load })));
  assert.match(text(doc), /My Mail is unavailable/);
  assert.match(text(doc), /turned off or was uninstalled/);
  await act(() => button(doc, 'Open Timon').click());
  assert.deepEqual(opened.map((r) => (r as { route: string }).route), ['/plugins'], 'the desktop opens Timon in a window of its own');
});

test('an app no longer installed, and a session that ended, are said in words', async (t) => {
  const { root, act, doc } = await withDom(t);
  const { StandaloneWindow } = await import('./standalone-window');
  await act(() => root.render(React.createElement(StandaloneWindow, { id: ID, load: daemon({ kind: 'unknown' }).load })));
  assert.match(text(doc), /This app is no longer installed/);
  assert.ok(button(doc, 'Open Timon'));
  await act(() => root.render(React.createElement(StandaloneWindow, { id: 'app_aaaaaaaaaaaaaaaa', load: daemon({ kind: 'signed-out' }).load })));
  assert.match(text(doc), /Your session has ended/);
});

test('only the app\'s own plugin paints its window', async (t) => {
  const { root, act, slots, doc } = await withDom(t);
  slots.register({ slot: 'page', pluginId: 'intruder', key: '/acme-mail/inbox' }, () => React.createElement('p', { 'data-page': '' }, 'not mine'));
  const { StandaloneWindow } = await import('./standalone-window');
  await act(() => root.render(React.createElement(StandaloneWindow, { id: ID, load: daemon(READY).load })));
  assert.ok(!doc.querySelector('[data-page]'));
  assert.match(text(doc), /Opening the app/, 'while the plugins load, it waits for the right one');
});

test('the page sets the title, and asks the desktop for what it declared only', async (t) => {
  const badges: number[] = [];
  const notes: unknown[] = [];
  const { root, act, slots, doc } = await withDom(t, {
    standaloneApp: { setBadge: async (count: number) => { badges.push(count); }, notify: async (n: unknown) => { notes.push(n); } },
  });
  let seen: StandaloneAppValue | null = null;
  const { useStandaloneApp } = await import('./standalone-app-context');
  slots.register({ slot: 'page', pluginId: 'acme-mail', key: '/acme-mail/inbox' }, () => { seen = useStandaloneApp(); return null; });
  const { StandaloneWindow } = await import('./standalone-window');
  await act(() => root.render(React.createElement(StandaloneWindow, { id: ID, load: daemon(READY).load })));
  const app = seen as StandaloneAppValue | null;
  assert.ok(app);
  assert.equal(app.id, ID);
  assert.equal(app.name, 'My Mail');
  assert.deepEqual(app.permissions, ['badge']);

  await act(() => app.setTitle('Inbox\n(3)'));
  assert.equal(doc.title, 'Inbox (3) — My Mail');
  assert.match(doc.querySelector('header')?.textContent ?? '', /Inbox \(3\)/);

  assert.equal(await app.setBadge(3), true);
  assert.equal(await app.setBadge(null), true);
  assert.deepEqual(badges, [3, 0]);
  assert.equal(await app.notify({ title: 'New mail' }), false, '`notifications` was not declared');
  assert.deepEqual(notes, []);
  assert.equal(app.mailHandler, null, 'a desktop without the email-app bridge offers no setting');
});

test('the email-app setting goes through the desktop, which answers whether the app holds the links', async (t) => {
  const asked: unknown[] = [];
  let active = false;
  const { root, act, slots } = await withDom(t, {
    standaloneApp: {
      setBadge: async () => {}, notify: async () => {},
      mailHandler: {
        get: async () => ({ active }),
        set: async (enabled: unknown) => { asked.push(enabled); active = enabled === true; return { active }; },
      },
    },
  });
  let seen: StandaloneAppValue | null = null;
  const { useStandaloneApp } = await import('./standalone-app-context');
  slots.register({ slot: 'page', pluginId: 'acme-mail', key: '/acme-mail/inbox' }, () => { seen = useStandaloneApp(); return null; });
  const { StandaloneWindow } = await import('./standalone-window');
  await act(() => root.render(React.createElement(StandaloneWindow, { id: ID, load: daemon(READY).load })));
  const mail = (seen as StandaloneAppValue | null)?.mailHandler;
  assert.ok(mail);
  assert.equal(await mail.get(), false);
  assert.equal(await mail.set(true), true);
  assert.equal(await mail.get(), true);
  assert.equal(await mail.set(false), false);
  assert.deepEqual(asked, [true, false]);
});

test('outside an app\'s window the hook is null, the main layout included', async (t) => {
  const { root, act } = await withDom(t);
  const { useStandaloneApp } = await import('./standalone-app-context');
  let seen: unknown = 'unset';
  const Probe = () => { seen = useStandaloneApp(); return null; };
  await act(() => root.render(React.createElement(Probe)));
  assert.equal(seen, null);
});
