/**
 * The file links of a chat thread (#499): full path on hover, a right-click
 * menu, and the same confirmation as a click before anything outside the
 * agent's folder.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { waitUntil } from '../../lib/test-wait';
import type { EditCall } from '../../lib/file-link-targets';

const CWD = '/work/proj';

async function mount(opts: { desktop?: boolean; externalStatus?: number; calls?: EditCall[] } = {}) {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div><div id="thread"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  const install = (key: string, value: unknown) => {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of [
    'window', 'self', 'document', 'navigator', 'HTMLElement', 'HTMLAnchorElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'NodeFilter',
    'DocumentFragment', 'MutationObserver', 'CustomEvent', 'Event', 'KeyboardEvent', 'getComputedStyle',
    'requestAnimationFrame', 'cancelAnimationFrame',
  ] as const) install(key, key === 'self' ? dom.window : (dom.window as unknown as Record<string, unknown>)[key]);
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('IS_REACT_ACT_ENVIRONMENT', true);

  const log: string[] = [];
  const copied: string[] = [];
  Object.defineProperty(dom.window.navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
  install('fetch', async (url: string, init?: { method?: string; body?: string }) => {
    log.push(`${init?.method ?? 'GET'} ${url}${init?.body ? ' ' + init.body : ''}`);
    const status = url.includes('/external') ? opts.externalStatus ?? 200 : 200;
    return { ok: status < 300, status, json: async () => ({ kind: 'revealed' }), body: null };
  });
  if (opts.desktop) {
    (dom.window as unknown as { timonDesktop: unknown }).timonDesktop = {
      restartAfterSetup: async () => {},
      openInEditor: async (request: unknown) => { log.push('vscode ' + JSON.stringify(request)); return { status: 'opened' }; },
      revealPath: async (request: unknown) => { log.push('reveal ' + JSON.stringify(request)); return { status: 'opened' }; },
    };
  }
  const downloads: string[] = [];
  dom.window.HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) {
    if (this.download) downloads.push(this.getAttribute('href') ?? '');
  };

  const thread = document.getElementById('thread')!;
  thread.innerHTML = '<a id="in" href="/work/proj/src/a.ts">a.ts</a>'
    + '<a id="out" href="/etc/hosts">hosts</a><a id="web" href="https://example.com/x.ts">web</a>';

  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { FileLinkLayer } = await import('./file-link-layer');
  const root = createRoot(document.getElementById('root')!);
  await React.act(async () => {
    root.render(React.createElement(FileLinkLayer, {
      container: { current: thread }, agentId: 'demo', cwd: CWD, toolCalls: () => opts.calls ?? [],
    }));
  });

  const event = async (id: string, type: string) => {
    const e = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, button: type === 'contextmenu' ? 2 : 0, clientX: 5, clientY: 5 });
    await React.act(async () => { document.getElementById(id)!.dispatchEvent(e); });
    return e;
  };
  const items = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]'));
  const choose = async (label: string) => {
    const item = items().find((node) => node.textContent === label);
    assert.ok(item, `no menu item ${label}: ${items().map((n) => n.textContent).join(', ')}`);
    await React.act(async () => { item.click(); });
  };
  const button = (label: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent === label);
  const until = (condition: () => boolean, what: string) => waitUntil(React.act, condition, what);
  const unmount = async () => { await React.act(async () => { root.unmount(); }); };
  return { log, copied, downloads, event, items, choose, button, until, unmount, act: React.act };
}

const labels = (view: Awaited<ReturnType<typeof mount>>) => view.items().map((n) => n.textContent);

test('hovering a file link shows its full path; a web link keeps none', async () => {
  const view = await mount();
  await view.event('in', 'mouseover');
  await view.event('out', 'mouseover');
  await view.event('web', 'mouseover');
  assert.equal(document.getElementById('in')!.title, '/work/proj/src/a.ts');
  assert.equal(document.getElementById('out')!.title, '/etc/hosts');
  assert.equal(document.getElementById('web')!.title, '');
  await view.unmount();
});

test('a right click offers only what this context can do, and leaves other links alone', async () => {
  const view = await mount();
  assert.equal((await view.event('web', 'contextmenu')).defaultPrevented, false);
  assert.equal(view.items().length, 0);
  // Prevented: the desktop app's own link menu does not open over this one.
  assert.equal((await view.event('in', 'contextmenu')).defaultPrevented, true);
  assert.deepEqual(labels(view), ['Show in system explorer', 'Download', 'Copy relative path', 'Copy path']);
  await view.choose('Copy relative path');
  await view.event('in', 'contextmenu');
  await view.choose('Copy path');
  await view.until(() => view.copied.length === 2, 'both paths');
  assert.deepEqual(view.copied, ['src/a.ts', '/work/proj/src/a.ts']);
  await view.unmount();
});

test('the desktop app adds VS Code, and a file the thread edited adds its diff', async () => {
  const view = await mount({
    desktop: true,
    calls: [
      { name: 'Edit', input: { file_path: '/work/proj/src/a.ts', old_string: 'one', new_string: 'two' }, result: { isError: false } },
      { name: 'Edit', input: { file_path: '/work/proj/src/a.ts', old_string: 'refused', new_string: 'x' }, result: { isError: true } },
    ],
  });
  await view.event('in', 'contextmenu');
  assert.deepEqual(labels(view).slice(0, 2), ['Open diff', 'Open in VS Code']);
  await view.choose('Open diff');
  await view.until(() => !!document.querySelector('[data-diff="add"]'), 'the diff');
  assert.equal(document.querySelectorAll('[data-diff]').length, 2, 'the refused edit is not listed');
  await view.unmount();
});

test('every action on a file outside the folder waits for the same confirmation', async () => {
  const view = await mount({
    desktop: true,
    calls: [{ name: 'Write', input: { file_path: '/etc/hosts', content: 'x' }, result: { isError: false } }],
  });
  for (const action of ['Open diff', 'Open in VS Code', 'Show in system explorer', 'Download']) {
    await view.event('out', 'contextmenu');
    assert.ok(!labels(view).includes('Copy relative path'));
    await view.choose(action);
    assert.ok(view.button('Yes'), `${action} asks first`);
    assert.deepEqual(view.log, [], `${action} does nothing before the answer`);
    await view.act(async () => { view.button('No')!.click(); });
    assert.deepEqual(view.log, []);
    assert.deepEqual(view.downloads, []);
  }
  await view.event('out', 'contextmenu');
  await view.choose('Show in system explorer');
  await view.act(async () => { view.button('Yes')!.click(); });
  await view.until(() => view.log.length === 1, 'the reveal');
  assert.equal(view.log[0], 'reveal {"agentId":"demo","path":"/etc/hosts","external":true}');
  await view.event('out', 'contextmenu');
  await view.choose('Open in VS Code');
  await view.act(async () => { view.button('Yes')!.click(); });
  await view.until(() => view.log.length === 2, 'VS Code');
  assert.equal(view.log[1], 'vscode {"agentId":"demo","path":"/etc/hosts","external":true}');
  await view.event('out', 'contextmenu');
  await view.choose('Download');
  await view.act(async () => { view.button('Yes')!.click(); });
  await view.until(() => view.downloads.length === 1, 'the download');
  assert.equal(view.downloads[0], '/api/ui/agents/demo/files/external/raw?path=%2Fetc%2Fhosts&download=1');
  await view.unmount();
});

test('without files:external, a confirmed download or diff shows nothing', async () => {
  const view = await mount({
    externalStatus: 403,
    calls: [{ name: 'Write', input: { file_path: '/etc/hosts', content: 'x' }, result: { isError: false } }],
  });
  for (const action of ['Download', 'Open diff']) {
    const before = view.log.length;
    await view.event('out', 'contextmenu');
    await view.choose(action);
    await view.act(async () => { view.button('Yes')!.click(); });
    await view.until(() => view.log.length === before + 1, `the check of ${action}`);
  }
  assert.deepEqual(view.downloads, []);
  assert.ok(!document.querySelector('[data-diff]'));
  await view.unmount();
});
