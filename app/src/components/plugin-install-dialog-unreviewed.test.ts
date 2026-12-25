import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * A `community` plugin of the catalog is signed by Timon after automated
 * checks only. Its sheet says "Unverified"; when it (or a child its bundle
 * brings) asks for a sensitive permission, those permissions are listed with a
 * box of their own, Install installs nothing until it is ticked and says what is
 * missing, and the click then tells the daemon they were acknowledged. `official` and `verified` get none of it.
 */
test('unverified catalog plugin: warning, sensitive permissions and their own box', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/plugins' });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'NodeFilter', 'MutationObserver', 'CustomEvent', 'Event', 'FocusEvent', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'DocumentFragment']) {
    install(key, Reflect.get(dom.window, key));
  }
  // jsdom lays nothing out: the scroll to the box is a no-op, the focus is what is checked.
  dom.window.Element.prototype.scrollIntoView = () => {};
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('AsyncLocalStorage', AsyncLocalStorage);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { PluginInstallDialog } = await import('./plugin-install-dialog');
  const { unreviewedCatalogRisk } = await import('@/lib/plugin-install');
  type Preview = import('@/lib/plugin-install').PluginPreview;
  type Facts = import('@/lib/plugin-install').CatalogFacts;

  const facts = (over: Partial<Facts> = {}): Facts => ({
    id: 'shell-helper', version: '1.0.0', channel: 'stable', publisher: 'acme', trust: 'community',
    permissions: ['usage:read', 'host:exec'], sensitive: ['host:exec'],
    size: 1024, publishedAt: '2026-12-10T10:00:00Z',
    checks: [{ check: 'index-signed' }, { check: 'review', reviewed: false }],
    ...over,
  });
  const base: Preview = {
    token: 'a'.repeat(48), origin: 'catalog', format: 'archive', pkg: '@acme/shell-helper', version: '1.0.0', id: 'shell-helper',
    label: 'Shell helper', description: null, author: 'Acme', kind: ['widget'], permissions: ['usage:read', 'host:exec'],
    slots: [], route: null, declares: {}, modifies: [], contains: [], settings: [], webhooks: [], licenseRequired: false,
    provider: null, icon: null, cover: null, signature: { state: 'signed', keyId: 'timon-marketplace-2026-12' }, manifestError: null, installed: null,
    installable: true, blocked: null,
    catalog: facts(),
    catalogChildren: [],
  };
  const installs: unknown[][] = [];
  const root = createRoot(document.getElementById('root')!);
  const render = async (p: Preview) => React.act(async () => root.render(React.createElement(PluginInstallDialog, {
    preview: p, open: true, busy: false, onOpenChange: () => {}, onInstall: (...args: unknown[]) => { installs.push(args); },
  })));
  const dialog = () => document.querySelector('[role="dialog"]')!;
  const installButton = () => Array.from(dialog().querySelectorAll('button')).find((b) => b.textContent === 'Install') as HTMLButtonElement;
  const disclaimer = () => dialog().querySelector('[data-testid="install-disclaimer"]')!;
  const missing = () => dialog().querySelector('[data-testid="install-missing"]');
  const riskBlock = () => dialog().querySelector('[data-testid="unreviewed-risk"]');
  try {
    // Community with a sensitive permission: warned, listed, and a box to tick before Install.
    await render(base);
    assert.equal(disclaimer().getAttribute('data-unverified'), 'true');
    assert.match(disclaimer().textContent ?? '', /^Unverified/);
    assert.match(disclaimer().textContent ?? '', /checked this plugin automatically and signed it, but no person at Timon reviewed its code/);
    assert.ok(riskBlock(), 'the sensitive permissions get a block of their own');
    assert.match(riskBlock()!.textContent ?? '', /Sensitive permissions nobody reviewed/);
    assert.match(riskBlock()!.textContent ?? '', /Run programs on this computer/);
    assert.equal(missing(), null, 'nothing is asked before the click');
    await React.act(async () => installButton().click());
    assert.equal(installs.length, 0, 'Install waits for the box');
    assert.match(missing()?.textContent ?? '', /Accept the sensitive permissions/);
    const box = dialog().querySelector('[data-testid="accept-unreviewed"]') as HTMLInputElement;
    assert.ok(document.activeElement === box, 'the click leads to the box');

    await React.act(async () => box.click());
    assert.equal(missing(), null);
    await React.act(async () => installButton().click());
    assert.equal(installs.length, 1);
    assert.equal(installs[0]?.[5], false, 'acknowledging permissions is not allowing missions to start');
    assert.equal(installs[0]?.[6], true, 'the daemon is told the permissions were acknowledged');

    // A new preview starts unticked.
    await render({ ...base, token: 'c'.repeat(48) });
    installs.length = 0;
    await React.act(async () => installButton().click());
    assert.equal(installs.length, 0, 'the box of the previous preview does not count');

    // Community without a sensitive permission: the warning, and a plain click.
    installs.length = 0;
    await render({ ...base, token: 'd'.repeat(48), catalog: facts({ permissions: ['usage:read'], sensitive: [] }) });
    assert.match(disclaimer().textContent ?? '', /^Unverified/);
    assert.equal(riskBlock(), null);
    await React.act(async () => installButton().click());
    assert.equal(installs.length, 1);
    assert.equal(installs[0]?.[6], false);

    // Verified and official: their own words, no unverified warning, no box, even with a sensitive permission.
    for (const trust of ['verified', 'official'] as const) {
      await render({ ...base, token: 'e'.repeat(48), catalog: facts({ trust }) });
      assert.equal(disclaimer().getAttribute('data-unverified'), null);
      assert.doesNotMatch(dialog().textContent ?? '', /Unverified|nobody reviewed/);
      assert.equal(riskBlock(), null);
      installs.length = 0;
      await React.act(async () => installButton().click());
      assert.equal(installs.length, 1, 'a plain click installs');
    }

    // A verified bundle bringing an unreviewed child: the child's sensitive permissions need the box too.
    const child = { id: 'shell-child', state: 'staged' as const, preview: { ...base, token: 'f'.repeat(48) }, catalog: facts({ id: 'shell-child', permissions: ['agents:write'], sensitive: ['agents:write'] }) };
    const bundle: Preview = { ...base, token: 'b'.repeat(48), kind: ['bundle'], catalog: facts({ trust: 'verified' }), catalogChildren: [child] };
    assert.deepEqual(unreviewedCatalogRisk(bundle), { unreviewed: true, rootUnreviewed: false, sensitive: ['agents:write'] });
    await render(bundle);
    assert.match(disclaimer().textContent ?? '', /A plugin this bundle brings is unverified/);
    assert.ok(riskBlock());
    installs.length = 0;
    await React.act(async () => installButton().click());
    assert.equal(installs.length, 0);
  } finally {
    await React.act(async () => root.unmount());
    await new Promise((done) => setTimeout(done, 50));
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
