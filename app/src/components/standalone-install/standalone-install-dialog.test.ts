/**
 * The "Install as an app" view, rendered inside a dialog as the plugin's sheet
 * swaps it in: one main button records the app and
 * writes its launcher in one gesture, then a confirmation offers to open it;
 * in a browser the same button records only and the dialog says where the
 * launcher comes from. A launcher that fails shows its reason; an app of the
 * account without a launcher here is installed on this computer; a missing
 * launcher is repaired from the status line; uninstalling asks once more; the
 * drafts an agent drew and a file the person imported are shown.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import type { StandaloneInstallView } from '@/lib/standalone-install';

Object.defineProperty(globalThis, 'React', { value: React, configurable: true, writable: true });

const ID = 'app_0123456789abcdef';
const ICON = 'data:image/svg+xml;base64,PHN2Zy8+';
const DRAFT = (n: number) => `data:image/svg+xml;base64,${Buffer.from(`<svg viewBox="0 0 8 8"><rect width="${n}" height="8"/></svg>`).toString('base64')}`;
const OFFER: StandaloneInstallView = { eligible: { pluginId: 'acme-mail', label: 'Mail', defaultName: 'Acme Mail', icon: ICON }, app: null, takenNames: ['Notes'] };
const INSTALLED: StandaloneInstallView = { ...OFFER, app: { id: ID, pluginId: 'acme-mail', name: 'My Mail', logo: ICON, available: true } };

type Desktop = {
  state: (id: string) => Promise<unknown>;
  install: (id: string) => Promise<unknown>;
  uninstall: (id: string) => Promise<unknown>;
  open: (id: string) => Promise<{ opened: boolean }>;
};

/** A desktop bridge; `install` says how writing a launcher ends: written, refused for a file in the way, or a broken bridge. */
function fakeDesktop(state: { installed: boolean; launcherMissing?: boolean; install?: 'ok' | 'conflict' | 'throw' }) {
  const calls: string[] = [];
  const desktop: Desktop = {
    state: async (id) => { calls.push(`state ${id}`); return { supported: true, installed: state.installed, launcherMissing: state.launcherMissing ?? false, desktopShortcut: false, windowOpen: false }; },
    install: async (id) => {
      calls.push(`install ${id}`);
      if (state.install === 'throw') throw new Error('bridge gone');
      if (state.install === 'conflict') return { status: 'failed', code: 'launcher_conflict' };
      state.installed = true;
      state.launcherMissing = false;
      return { status: 'installed', iconSource: 'logo' };
    },
    uninstall: async (id) => { calls.push(`uninstall ${id}`); return { status: 'uninstalled', removed: 1, kept: 0 }; },
    open: async (id) => { calls.push(`open ${id}`); return { opened: true }; },
  };
  return { desktop, calls };
}

async function withDom(t: test.TestContext, desktop: Desktop | null, answer: (url: string, init?: RequestInit) => Response) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/plugins', pretendToBeVisual: true });
  if (desktop) Object.defineProperty(dom.window, 'timonDesktop', { value: { standaloneApps: desktop }, configurable: true });
  const fetches: { url: string; method: string; body: unknown }[] = [];
  const opened: string[] = [];
  Object.defineProperty(dom.window, 'open', { value: (url: string) => { opened.push(url); return null; }, configurable: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const globals: Record<string, unknown> = {
    fetch: async (url: string, init?: RequestInit) => {
      fetches.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return answer(url, init);
    },
  };
  const elementClasses = Object.getOwnPropertyNames(dom.window).filter((k) => /^(HTML|SVG)\w*Element$/.test(k));
  for (const key of [...elementClasses, 'window', 'document', 'navigator', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'PointerEvent', 'CustomEvent', 'NodeFilter', 'MutationObserver', 'ResizeObserver', 'DocumentFragment', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'File', 'Blob', 'IS_REACT_ACT_ENVIRONMENT', 'fetch']) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key in globals ? globals[key] : key === 'window' ? dom.window : key === 'IS_REACT_ACT_ENVIRONMENT' ? true : Reflect.get(dom.window, key);
    Object.defineProperty(globalThis, key, { value: value ?? class {}, configurable: true, writable: true });
  }
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(dom.window.document.getElementById('root')!);
  const act = async (fn: () => unknown) => { await React.act(async () => { await fn(); }); };
  t.after(async () => {
    await act(() => root.unmount());
    // The dialog gives focus back on a timer: it must run while jsdom's events are still the globals.
    await new Promise((resolve) => setTimeout(resolve, 20));
    dom.window.close();
    for (const [key, d] of saved) { if (d) Object.defineProperty(globalThis, key, d); else Reflect.deleteProperty(globalThis, key); }
  });
  const doc = dom.window.document;
  const { StandaloneInstallPanel } = await import('./standalone-install-dialog');
  const { Dialog, DialogContent } = await import('@/components/ui/dialog');
  const changed: number[] = [];
  const closed: number[] = [];
  const backs: number[] = [];
  const locks: boolean[] = [];
  // The view lives inside the plugin's sheet dialog: rendered in one, as there.
  const render = (view: StandaloneInstallView) => act(() => root.render(React.createElement(Dialog, { open: true },
    React.createElement(DialogContent, null, React.createElement(StandaloneInstallPanel, {
      view, pluginLabel: 'Mail', onChanged: () => changed.push(1), onBack: () => backs.push(1), onClose: () => closed.push(1),
      onLockedChange: (locked: boolean) => locks.push(locked),
    })))));
  return { dom, doc, act, render, fetches, opened, changed, closed, backs, locks };
}

/** The dialog as it stands: what it says, which buttons it shows. */
const state = (doc: Document) => doc.querySelector('[data-standalone-install]')?.getAttribute('data-standalone-install');
const settle = (act: (fn: () => unknown) => Promise<void>) => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

const text = (doc: Document) => doc.body.textContent ?? '';

function button(doc: Document, label: string | RegExp): HTMLButtonElement | null {
  return (Array.from(doc.querySelectorAll('button')).find((b) => (typeof label === 'string' ? b.textContent === label : label.test(b.textContent ?? ''))) ?? null) as HTMLButtonElement | null;
}

async function type(act: (fn: () => unknown) => Promise<void>, input: HTMLInputElement, value: string): Promise<void> {
  await act(() => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

test('in a browser, "Install" records the app and says its launcher comes from the desktop app', async (t) => {
  const { doc, act, render, opened, fetches, closed } = await withDom(t, null, (_url, init) => (
    init?.method === 'POST' ? Response.json({ id: ID }, { status: 201 }) : Response.json({})
  ));
  await render(OFFER);
  assert.match(text(doc), /Its launcher is added from Timon's desktop app/);
  assert.equal((doc.querySelector('input[aria-label="Name"]') as HTMLInputElement).value, 'Acme Mail');
  await act(() => button(doc, 'Install as an app')!.click());
  assert.deepEqual(fetches.map((f) => `${f.method} ${f.url}`), ['POST /api/ui/standalone-apps']);
  assert.equal(state(doc), 'done');
  assert.match(text(doc), /Acme Mail is in your account/);
  assert.match(text(doc), /Add its launcher from Timon's desktop app/);
  await act(() => button(doc, 'Open in a tab')!.click());
  assert.deepEqual(opened, [`/standalone/${ID}`]);
  assert.equal(closed.length, 1, 'the dialog goes once the app is open');
});

test('in a browser, an installed app opens in a tab and can be uninstalled', async (t) => {
  const { doc, act, render, opened, fetches, backs, closed } = await withDom(t, null, () => new Response(null, { status: 204 }));
  await render(INSTALLED);
  assert.match(text(doc), /Installed: its launcher is added from the desktop app/);
  assert.equal(button(doc, 'Install as an app'), null);
  assert.equal(button(doc, 'Update')!.disabled, true, 'nothing changed yet');
  await act(() => button(doc, 'Open in a tab')!.click());
  assert.deepEqual(opened, [`/standalone/${ID}`]);
  await act(() => button(doc, 'Uninstall as an app')!.click());
  await act(() => button(doc, 'Uninstall the app')!.click());
  assert.deepEqual(fetches.map((f) => `${f.method} ${f.url}`), [`DELETE /api/ui/standalone-apps/${ID}`]);
  assert.deepEqual([backs.length, closed.length], [1, 0], 'back to the plugin\'s sheet, which stays open');
});

test('the view sits in the sheet\'s own dialog, with a way back to the sheet', async (t) => {
  const { doc, act, render, backs } = await withDom(t, null, () => Response.json({}));
  await render(OFFER);
  assert.equal(doc.querySelectorAll('[role="dialog"]').length, 1, 'never a second dialog over the sheet');
  assert.equal(doc.querySelector('[role="dialog"] h2')?.textContent, 'Install as an app');
  await act(() => button(doc, 'Back to Mail')!.click());
  assert.equal(backs.length, 1);
});

test('uninstalling asks first, and says the plugin stays installed', async (t) => {
  const { desktop, calls } = fakeDesktop({ installed: true });
  const { doc, act, render, fetches } = await withDom(t, desktop, () => new Response(null, { status: 204 }));
  await render(INSTALLED);
  await settle(act);
  await act(() => button(doc, 'Uninstall as an app')!.click());
  const ask = doc.querySelector('[data-standalone-confirm]')?.textContent ?? '';
  assert.match(ask, /Uninstall My Mail as an app\?/);
  assert.match(ask, /The Mail plugin stays installed/);
  await act(() => button(doc, 'Cancel')!.click());
  assert.ok(!doc.querySelector('[data-standalone-confirm]'));
  assert.ok(button(doc, 'Uninstall as an app'));
  assert.equal(calls.filter((c) => c.startsWith('uninstall')).length + fetches.length, 0, 'nothing removed');
});

test('a daemon out of reach is said in words, and "Try again" runs the gesture again', async (t) => {
  let up = false;
  const { doc, act, render, fetches } = await withDom(t, null, () => (
    up ? Response.json({ id: ID }, { status: 201 }) : Response.json({ error: 'daemon_unreachable' }, { status: 502 })
  ));
  await render(OFFER);
  await act(() => button(doc, 'Install as an app')!.click());
  const alert = doc.querySelector('[role="alert"]')?.textContent ?? '';
  assert.match(alert, /Timon's service did not answer/);
  assert.doesNotMatch(alert, /daemon_unreachable/);
  up = true;
  await act(() => button(doc, 'Try again')!.click());
  assert.equal(fetches.length, 2);
  assert.equal(state(doc), 'done');
});

test('a refusal that a second try cannot change offers no "Try again"', async (t) => {
  const { doc, act, render } = await withDom(t, null, () => Response.json({ error: 'standalone_name_taken' }, { status: 409 }));
  await render(OFFER);
  await act(() => button(doc, 'Install as an app')!.click());
  assert.ok(doc.querySelector('[role="alert"]'));
  assert.doesNotMatch(doc.querySelector('[role="alert"]')!.textContent ?? '', /standalone_name_taken/);
  assert.equal(button(doc, 'Try again'), null);
});

test('on the desktop one "Install" records the app, writes its launcher, then confirms with "Open"', async (t) => {
  const { desktop, calls } = fakeDesktop({ installed: false });
  const { doc, act, render, fetches, changed, closed } = await withDom(t, desktop, (url, init) => (
    init?.method === 'POST' ? Response.json({ id: ID }, { status: 201 }) : Response.json({})
  ));
  await render(OFFER);
  const name = doc.querySelector('input[aria-label="Name"]') as HTMLInputElement;
  assert.equal(name.value, 'Acme Mail', 'the plugin\'s default name');
  const install = () => button(doc, 'Install as an app')!;
  assert.equal(install().disabled, false);
  assert.equal(button(doc, /on this computer$/), null, 'one main button, no second install');

  await type(act, name, 'notes');
  assert.match(text(doc), /Another of your apps has this name/);
  assert.equal(install().disabled, true);
  await type(act, name, 'a/b');
  assert.match(text(doc), /cannot hold < > :/);
  await type(act, name, 'My Mail');
  assert.equal(install().disabled, false);

  assert.equal(doc.querySelectorAll('[data-standalone-preview] img').length, 6, '16, 32 and 128 px, light and dark');
  await act(() => install().click());
  assert.deepEqual(fetches.map((f) => `${f.method} ${f.url}`), ['POST /api/ui/standalone-apps']);
  assert.deepEqual(fetches[0]!.body, { pluginId: 'acme-mail', name: 'My Mail', logo: null }, 'the plugin\'s own logo is sent as null');
  assert.deepEqual(calls, [`install ${ID}`, `state ${ID}`]);
  assert.equal(changed.length, 1);

  assert.equal(state(doc), 'done');
  assert.match(text(doc), /My Mail is installed/);
  assert.match(text(doc), /Its launcher is with your applications/);
  await act(() => button(doc, 'Open')!.click());
  assert.equal(calls.at(-1), `open ${ID}`);
  assert.equal(closed.length, 1);
});

test('a launcher that cannot be written says why, and the next gesture installs it on this computer', async (t) => {
  const fake = fakeDesktop({ installed: false, install: 'conflict' });
  const { doc, act, render, fetches } = await withDom(t, fake.desktop, () => Response.json({ id: ID }, { status: 201 }));
  await render(OFFER);
  await act(() => button(doc, 'Install as an app')!.click());
  assert.match(text(doc), /A file of yours stands where the launcher goes/);
  assert.notEqual(state(doc), 'done');

  // The list read again: the account has the app, this computer has no launcher.
  await render({ ...INSTALLED, app: { ...INSTALLED.app!, name: 'Acme Mail' } });
  await settle(act);
  assert.match(text(doc), /Installed in your account, not on this computer/);
  assert.equal(button(doc, 'Install as an app'), null);
  fake.calls.length = 0;
  await act(() => button(doc, 'Install the app on this computer')!.click());
  assert.match(text(doc), /A file of yours stands where the launcher goes/, 'the reason stays in sight');
  assert.equal(fetches.filter((f) => f.method !== 'POST').length, 0);
});

test('a desktop bridge that throws is never silent', async (t) => {
  const { desktop } = fakeDesktop({ installed: false, install: 'throw' });
  const { doc, act, render } = await withDom(t, desktop, () => Response.json({}));
  await render(INSTALLED);
  await settle(act);
  await act(() => button(doc, 'Install the app on this computer')!.click());
  assert.match(text(doc), /The launcher could not be written on this computer/);
  assert.notEqual(state(doc), 'done');
});

test('an app of the account installed on another computer: one button installs it on this one', async (t) => {
  const { desktop, calls } = fakeDesktop({ installed: false });
  const { doc, act, render, fetches } = await withDom(t, desktop, () => Response.json({ id: ID }));
  await render(INSTALLED);
  await settle(act);
  assert.equal(button(doc, 'Install here'), null);
  await act(() => button(doc, 'Install the app on this computer')!.click());
  assert.equal(fetches.length, 0, 'nothing changed: nothing sent to the daemon');
  assert.ok(calls.includes(`install ${ID}`));
  assert.equal(state(doc), 'done');
  assert.match(text(doc), /My Mail is installed/);
});

test('the initial badge is sent as a drawn logo; an imported file shows in the preview', async (t) => {
  const { desktop } = fakeDesktop({ installed: false });
  const { doc, act, render, fetches } = await withDom(t, desktop, () => Response.json({ id: ID }, { status: 201 }));
  await render(OFFER);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8"/></svg>';
  const input = doc.querySelector('input[type="file"]') as HTMLInputElement;
  const file = { name: 'mine.svg', size: svg.length, arrayBuffer: async () => new TextEncoder().encode(svg).buffer };
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new window.Event('change', { bubbles: true })); await new Promise((r) => setTimeout(r, 0)); });
  assert.match(text(doc), /mine\.svg/);
  const preview = doc.querySelector('[data-standalone-preview] img') as HTMLImageElement;
  assert.equal(preview.getAttribute('src'), `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`);

  const bad = { name: 'evil.svg', size: 40, arrayBuffer: async () => new TextEncoder().encode('<svg onload="x()"></svg>').buffer };
  Object.defineProperty(input, 'files', { value: [bad], configurable: true });
  await act(async () => { input.dispatchEvent(new window.Event('change', { bubbles: true })); await new Promise((r) => setTimeout(r, 0)); });
  assert.match(text(doc), /holds a script or a link/);

  await act(() => button(doc, /^Initial badge/)!.click());
  await act(() => button(doc, 'Install as an app')!.click());
  const logo = (fetches[0]!.body as { logo: string }).logo;
  assert.match(Buffer.from(logo.split(',')[1]!, 'base64').toString('utf8'), />A<\/text><\/svg>$/, 'the initial of "Acme Mail"');
});

test('an agent\'s drafts are offered, the first one picked', async (t) => {
  const { desktop } = fakeDesktop({ installed: false });
  const { doc, act, render, fetches } = await withDom(t, desktop, (url) => (
    url.endsWith('/logo-drafts') ? Response.json({ drafts: [DRAFT(1), DRAFT(2), DRAFT(3)] }) : Response.json({})
  ));
  await render(OFFER);
  await act(() => button(doc, /^Generate a logo/)!.click());
  await type(act, doc.querySelector('input[aria-label^="Describe"]') as HTMLInputElement, 'a team inbox');
  await act(() => button(doc, 'Monogram')!.click());
  await act(() => button(doc, 'Generate')!.click());
  assert.deepEqual(fetches.at(-1), {
    url: '/api/ui/standalone-apps/logo-drafts', method: 'POST',
    body: { pluginId: 'acme-mail', name: 'Acme Mail', description: 'a team inbox', style: 'monogram' },
  });
  const drafts = doc.querySelectorAll('[aria-label="Generated logos"] [role="radio"]');
  assert.equal(drafts.length, 3);
  assert.equal(drafts[0]!.getAttribute('aria-checked'), 'true');
  assert.ok(button(doc, 'Generate again'));
});

test('an installed app: a missing launcher is repaired, a change updates, uninstalling asks once more', async (t) => {
  const { desktop, calls } = fakeDesktop({ installed: true, launcherMissing: true });
  const { doc, act, render, fetches } = await withDom(t, desktop, (_url, init) => (
    init?.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json({ id: ID })
  ));
  await render(INSTALLED);
  await settle(act);
  assert.match(text(doc), /Its launcher is missing on this computer/);
  assert.equal(button(doc, 'Update')!.disabled, true, 'nothing changed yet');
  assert.ok(button(doc, 'Open'), 'the app still opens without its launcher');
  await act(() => button(doc, 'Repair')!.click());
  assert.ok(calls.includes(`install ${ID}`));
  assert.match(text(doc), /Installed on this computer/);
  assert.equal(button(doc, 'Repair'), null);

  calls.length = 0;
  await type(act, doc.querySelector('input[aria-label="Name"]') as HTMLInputElement, 'Post');
  await act(() => button(doc, 'Update')!.click());
  assert.deepEqual(fetches.at(-1), { url: `/api/ui/standalone-apps/${ID}`, method: 'PATCH', body: { name: 'Post' } });
  assert.deepEqual(calls, [`install ${ID}`, `state ${ID}`], 'the launcher here takes the new name');
  assert.notEqual(state(doc), 'done', 'an update stays on the form');

  calls.length = 0;
  await act(() => button(doc, 'Uninstall as an app')!.click());
  assert.equal(calls.length, 0, 'the first click only asks');
  await act(() => button(doc, 'Uninstall the app')!.click());
  assert.deepEqual(calls, [`uninstall ${ID}`], 'the launchers go first');
  assert.deepEqual(fetches.at(-1), { url: `/api/ui/standalone-apps/${ID}`, method: 'DELETE', body: undefined });
});

/** The options of the logo group, by title, with the one checked. */
function logoOptions(doc: Document): { titles: string[]; checked: string[] } {
  const radios = Array.from(doc.querySelectorAll('[role="radiogroup"][aria-label="Logo"] > div > div > [role="radio"]'));
  const title = (r: Element) => r.querySelector('.font-medium')?.textContent ?? '';
  return { titles: radios.map(title), checked: radios.filter((r) => r.getAttribute('aria-checked') === 'true').map(title) };
}

// The form stays open after a record when the launcher could not be written:
// it must then show what the daemon holds, with nothing left to send.

test('recorded with the plugin\'s logo, the form left open still checks one option it shows, and sends nothing again', async (t) => {
  const { desktop } = fakeDesktop({ installed: false, install: 'conflict' });
  const { doc, act, render, fetches } = await withDom(t, desktop, () => Response.json({ id: ID }, { status: 201 }));
  await render(OFFER);
  assert.deepEqual(logoOptions(doc).checked, ['Plugin logo']);
  await act(() => button(doc, 'Install as an app')!.click());
  // The list read again: the app wears the plugin's icon, so "Current logo" is not offered.
  await render({ ...INSTALLED, app: { ...INSTALLED.app!, name: 'Acme Mail' } });
  const options = logoOptions(doc);
  assert.ok(!options.titles.includes('Current logo'));
  assert.deepEqual(options.checked, ['Plugin logo'], 'exactly one radio checked, the plugin\'s');
  await act(() => button(doc, 'Install the app on this computer')!.click());
  assert.equal(fetches.length, 1, 'only the first record: nothing to update');
});

test('recorded with another logo, the form left open checks "Current logo"', async (t) => {
  const { desktop } = fakeDesktop({ installed: false, install: 'conflict' });
  const { doc, act, render, fetches } = await withDom(t, desktop, () => Response.json({ id: ID }, { status: 201 }));
  await render(OFFER);
  await act(() => button(doc, /^Initial badge/)!.click());
  await act(() => button(doc, 'Install as an app')!.click());
  const stored = (fetches[0]!.body as { logo: string }).logo;
  await render({ ...INSTALLED, app: { ...INSTALLED.app!, name: 'Acme Mail', logo: stored } });
  assert.deepEqual(logoOptions(doc).checked, ['Current logo']);
  await act(() => button(doc, 'Install the app on this computer')!.click());
  assert.equal(fetches.length, 1);
});

test('an app keeping the plugin\'s missing icon opens on the plugin option, never on no option at all', async (t) => {
  const { desktop } = fakeDesktop({ installed: true });
  const { doc, render } = await withDom(t, desktop, () => Response.json({}));
  await render({ eligible: { ...OFFER.eligible!, icon: null }, app: { ...INSTALLED.app!, logo: null }, takenNames: [] });
  assert.deepEqual(logoOptions(doc).checked, ['Plugin logo']);
});

test('the initial badge previewed before installing is the badge stored, and the one previewed after', async (t) => {
  const { desktop } = fakeDesktop({ installed: false, install: 'conflict' });
  const { doc, act, render, fetches } = await withDom(t, desktop, () => Response.json({ id: ID }, { status: 201 }));
  await render(OFFER);
  const badgePreview = () => (button(doc, /^Initial badge/)!.querySelector('img') as HTMLImageElement).getAttribute('src');
  const before = badgePreview();
  await act(() => button(doc, /^Initial badge/)!.click());
  await act(() => button(doc, 'Install as an app')!.click());
  const stored = (fetches[0]!.body as { logo: string }).logo;
  assert.equal(stored, before, 'the badge sent is the badge shown');
  await render({ ...INSTALLED, app: { ...INSTALLED.app!, name: 'Acme Mail', logo: stored } });
  assert.equal(badgePreview(), stored, 'the same colour once the app has its id');
});
