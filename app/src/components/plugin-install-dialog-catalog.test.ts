import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The consent sheet of a catalog plugin: the publisher and its trust level,
 * the checks the daemon ran, the permissions in plain words (sensitive ones
 * flagged, the raw ids in the tooltip), the children of a bundle with why one
 * is left out, and no price anywhere: the catalog is free.
 */
test('catalog sheet: publisher, trust, checks, plain permissions, bundle children, no price', async () => {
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
  install('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  install('AsyncLocalStorage', AsyncLocalStorage);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const React = await import('react');
  install('React', React);
  const { createRoot } = await import('react-dom/client');
  const { PluginInstallDialog } = await import('./plugin-install-dialog');
  type Preview = import('@/lib/plugin-install').PluginPreview;
  type Facts = import('@/lib/plugin-install').CatalogFacts;

  const facts = (over: Partial<Facts> = {}): Facts => ({
    id: 'acme-suite', version: '1.0.0', channel: 'stable', publisher: 'acme', trust: 'verified',
    permissions: ['usage:read', 'missions:spawn', 'missions:read', 'host:exec'], sensitive: ['host:exec'],
    size: 1024, publishedAt: '2026-12-10T10:00:00Z',
    checks: [
      { check: 'index-signed' }, { check: 'archive-digest', sha256: 'a'.repeat(64) }, { check: 'package-signature', keyId: 'timon-marketplace-2026-12' },
      { check: 'not-revoked' }, { check: 'compatible', apiVersion: 29, node: '24.11.0' }, { check: 'review', reviewed: false },
    ],
    ...over,
  });
  const base: Preview = {
    token: 'a'.repeat(48), origin: 'catalog', format: 'archive', pkg: '@acme/suite', version: '1.0.0', id: 'acme-suite',
    label: 'Acme suite', description: null, author: 'Acme', kind: ['bundle'], permissions: ['usage:read', 'missions:spawn', 'missions:read', 'host:exec'],
    slots: [], route: null, declares: {}, modifies: [], contains: ['acme-child', 'acme-future', 'acme-missing'], settings: [], webhooks: [], licenseRequired: false,
    provider: null, icon: null, cover: null, signature: { state: 'signed', keyId: 'timon-marketplace-2026-12' }, manifestError: null, installed: null,
    installable: true, blocked: null,
    catalog: facts({ trust: 'community' }),
    catalogChildren: [
      { id: 'acme-child', state: 'staged', preview: { ...({} as Preview), token: 'b'.repeat(48), label: 'Acme child' }, catalog: facts({ id: 'acme-child', permissions: ['notify'], sensitive: [], trust: 'verified' }) },
      { id: 'acme-future', state: 'refused', code: 'incompatible', message: 'x', requires: { kind: 'api', apiVersion: 30, daemonApiVersion: 29, timonVersion: '0.1.15' } },
      { id: 'acme-missing', state: 'absent' },
    ],
  };
  const root = createRoot(document.getElementById('root')!);
  const render = async (p: Preview) => React.act(async () => root.render(React.createElement(PluginInstallDialog, {
    preview: p, open: true, busy: false, onOpenChange: () => {}, onInstall: () => {},
  })));
  const dialog = () => document.querySelector('[role="dialog"]')!;
  try {
    await render(base);
    const text = dialog().textContent ?? '';
    assert.match(text, /Published by acme/);
    assert.equal(dialog().querySelector('[data-testid="catalog-consent"] [data-trust]')?.textContent, 'Community');
    assert.match(text, /Automated checks only: no person has read its code yet\./);
    assert.match(text, /The download is identical to the one the catalog signed/);
    assert.match(text, /carry the catalog's signature \(timon-marketplace-2026-12\)/);
    assert.match(text, /Not reviewed by a person: automated checks only/);
    assert.match(text, /From\s*the Timon plugin catalog/);
    assert.match(text, /Unverified.*Timon checked this plugin automatically and signed it, but no person at Timon reviewed its code/, 'community: unverified, said as such');

    const lines = Array.from(dialog().querySelectorAll('[data-testid="catalog-consent"] > div:nth-child(3) li'));
    assert.equal(lines[0]?.textContent, 'Run programs on this computer(sensitive)', 'sensitive first, flagged');
    assert.equal(lines[0]?.getAttribute('data-sensitive'), 'true');
    assert.equal(lines[1]?.textContent, 'Read or record usage', 'then in the plugin\'s order');
    assert.equal(lines[2]?.textContent, 'Start, read or steer agent missions');
    assert.equal(lines[2]?.getAttribute('title'), 'missions:spawn, missions:read', 'the raw ids stay at hand');
    assert.doesNotMatch(text, /What it can do/, 'the permissions are said once');

    const children = dialog().querySelector('[data-testid="catalog-children"]')!;
    assert.match(children.querySelector('[data-child="acme-child"]')?.textContent ?? '', /Acme child.*Verified.*Send you notifications.*Nothing is granted to it on this click/);
    assert.match(children.querySelector('[data-child="acme-future"]')?.textContent ?? '', /Requires a Timon newer than 0\.1\.15\./);
    assert.match(children.querySelector('[data-child="acme-missing"]')?.textContent ?? '', /Not in the catalog/);

    assert.doesNotMatch(text, /price|buy|€|\$/i, 'free: no price, no purchase');

    // A reviewed or official plugin is not told "not reviewed by Timon".
    await render({ ...base, catalog: facts({ trust: 'verified' }) });
    assert.doesNotMatch(dialog().textContent ?? '', /not made, reviewed or guaranteed/);
    assert.match(dialog().textContent ?? '', /A person reviewed this plugin before it entered the catalog/);
    await render({ ...base, catalog: facts({ trust: 'official', publisher: 'timon' }) });
    assert.match(dialog().textContent ?? '', /Made by the Timon team\. Once installed/);

    // Outside the catalog, the sheet is the one it always was.
    await render({ ...base, origin: 'upload', catalog: undefined, catalogChildren: undefined });
    assert.ok(!dialog().querySelector('[data-testid="catalog-consent"]'));
    assert.match(dialog().textContent ?? '', /What it can do.*Run programs on this computer/, 'the same plain lines, without the publisher');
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
