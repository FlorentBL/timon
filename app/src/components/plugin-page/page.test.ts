/**
 * The one page of a plugin: its header and main action, its tabs, its warnings
 * and its permissions. What answers a click is in
 * `page-interactions.test.ts`, which has a DOM.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { ENTRY, installedPlugin, pageValue } from '@/components/marketplace/marketplace-fixture';
import { MarketplacePageHost, ProductMarketplacePage } from '@/components/marketplace/plugin-page';
import { useMarketplacePage } from '@/components/marketplace/marketplace-context';
import { PluginsAreaProvider, type PluginsArea } from '@/components/plugins-area/area-data';
import { PluginScreen } from '@/components/plugins-area/screens/plugin-screen';
import { setLocale } from '@/lib/i18n';
import type { PluginPublic } from '@/lib/plugin-gallery';
import { MARKETPLACE_PAGE_SLOT, register, resetSlotsForTests } from '@/lib/plugin-host/slots';
import { pluginViews } from '@/lib/plugin-view';
import { PluginViewContext } from './context';

// The components are compiled with the classic JSX runtime under the test runner.
(globalThis as { React?: typeof React }).React = React;

const plugin = (id: string, extra: Partial<PluginPublic> = {}): PluginPublic => ({
  ...installedPlugin(id, '1.0.0'), label: id, ...extra,
});

const MAIL = plugin('acme-mail', {
  kind: ['page'], slots: ['page', 'cockpit.widget'], route: '/mail', description: 'Read your mail.',
  permissions: ['storage:read', 'missions:transcript', 'http:outbound'],
  sensitivePermissions: ['missions:transcript'], httpHosts: ['api.acme.com'],
  categories: ['communication'],
});
const OTHER = plugin('other-chat', { categories: ['communication'], description: 'Chat.' });
const BUILTIN = plugin('shipped-thing', { builtin: true });
const UNSIGNED = plugin('loose-thing', { signed: false, state: 'skipped', reason: 'skipped:unsigned', error: 'No signature.' });
const PACK = plugin('acme-bundle', { kind: ['bundle'], contains: ['acme-mail', 'gone-thing'] });
// A module of the product has no version of its own.
const MODULE = plugin('@timon/memory', { source: 'bundled', version: '', tier: 'core', wanted: true, signed: null, kind: ['behavior'] });

const ALL = [MAIL, OTHER, BUILTIN, UNSIGNED, PACK, MODULE];

function area(extra: Partial<PluginsArea> = {}): PluginsArea {
  const views = pluginViews(ALL, []);
  return {
    installed: ALL, views, cards: views.map((v) => v.card), catalogOn: false,
    catalog: { items: [], status: null, error: null, loading: false },
    retryCatalog: () => {}, canInstall: true, fixed: false, busy: null, failure: null,
    toggle: () => {}, install: () => {}, update: () => {}, staging: null, reload: async () => {},
    ...extra,
  };
}

const router = { push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} } as never;

function framed(children: React.ReactNode, value: PluginsArea, query: string): React.ReactElement {
  return createElement(AppRouterContext.Provider, { value: router },
    createElement(PathnameContext.Provider, { value: '/plugins/catalog/x' },
      createElement(SearchParamsContext.Provider, { value: new URLSearchParams(query) },
        createElement(PluginsAreaProvider, { value }, children))));
}

function paint(id: string, query = '', extra: Partial<PluginsArea> = {}): string {
  resetSlotsForTests();
  setLocale('en');
  return renderToStaticMarkup(framed(createElement(PluginScreen, { id }), area(extra), query));
}

test('the header: one Open action for a running page plugin, its switch, and the tabs', () => {
  const html = paint('acme-mail');
  assert.match(html, /data-testid="page-open"[^>]*>Open acme-mail</);
  assert.match(html, /role="switch"/);
  assert.match(html, /data-tab="overview".*data-tab="settings".*data-tab="permissions".*data-tab="versions"/s);
  assert.match(html, /data-testid="page-where"/);
  assert.match(html, /With its own entry in the navigation: \/mail/);
  assert.match(html, /<div aria-hidden="true" class="relative grid/, 'the drawing is for the eyes, the list is read');
  assert.match(html, /In the same category/);
  assert.match(html, /data-plugin-id="other-chat"/);
  assert.doesNotMatch(html, /data-testid="page-install"|data-testid="page-update"/);
});

test('the banner: the declared cover once, never again as the first still', () => {
  const next = plugin('acme-mail', {
    ...MAIL, cover: '/plugins/acme-mail/cover?rev=c0', screenshots: ['/plugins/acme-mail/still/0?rev=c0', '/plugins/acme-mail/still/1?rev=s1'],
  });
  const html = paint('acme-mail', '', { installed: [next], views: pluginViews([next], []) });
  assert.match(html, /data-plugin-cover="acme-mail"[^>]*>.*<img src="\/api\/ui\/plugin-covers\/acme-mail\?rev=c0"/s);
  assert.equal(html.match(/<img src="\/api\/ui\/plugin-covers\//g)?.length, 1);
  assert.doesNotMatch(html, /plugin-stills\/acme-mail\/0/);
  assert.match(html, /plugin-stills\/acme-mail\/1/);
});

test('the banner: a declared palette paints it, a mark standing in for the picture', () => {
  const next = plugin('acme-mail', { ...MAIL, palette: ['#24292F', '#f38020'] });
  const html = paint('acme-mail', '', { installed: [next], views: pluginViews([next], []) });
  assert.match(html, /data-plugin-cover="acme-mail" data-kind="plugin"[^>]*style="background:radial-gradient\([^"]*#f38020/);
  assert.match(html, /data-cover-mark/);
});

test('an update is the one action, and says when it asks for more', () => {
  const next = plugin('acme-mail', { ...MAIL, update: { version: '1.1.0', channel: 'stable', consent: 'required' } });
  const views = pluginViews([next], []);
  const html = paint('acme-mail', '', { installed: [next], views });
  assert.match(html, /data-testid="page-update"[^>]*>Update to 1\.1\.0</);
  assert.match(html, /Asks for new permissions/);
  assert.doesNotMatch(html, /data-testid="page-open"/);
});

test('permissions: sensitive first, the hosts named; a notification link lands there', () => {
  for (const query of ['tab=permissions', 'sheet=1']) {
    const html = paint('acme-mail', query);
    const rows = html.slice(html.indexOf('data-testid="page-permission-rows"'));
    assert.ok(rows.indexOf('data-sensitive="true"') < rows.indexOf('title="storage:read"'), query);
    assert.match(rows, /It contacts api\.acme\.com\./);
    assert.match(rows, /always waits for your approval/);
  }
});

test('warnings: a missing signature and the refusal of the daemon', () => {
  const html = paint('loose-thing');
  assert.match(html, /data-testid="page-unsigned"/);
  assert.match(html, /data-testid="page-blocked"[^>]*>No signature\./);
});

test('uninstalling is offered for a package the person added, never for the product\'s own', () => {
  assert.match(paint('acme-mail', 'tab=settings'), /data-testid="page-uninstall"/);
  assert.doesNotMatch(paint('shipped-thing', 'tab=settings'), /data-testid="page-uninstall"/);
  assert.doesNotMatch(paint('acme-mail', 'tab=settings', { canInstall: false }), /data-testid="page-uninstall"/);
  const module = paint('@timon/memory', 'tab=settings');
  assert.doesNotMatch(module, /data-testid="page-uninstall"|data-tab="permissions"|data-tab="versions"/);
  assert.match(module, /Always on/);
});

test('a bundle lists what it brings, a missing one said so', () => {
  const html = paint('acme-bundle');
  assert.match(html, /data-testid="page-contains"/);
  assert.match(html, /href="\/plugins\/catalog\/acme-mail"/);
  assert.match(html, /gone-thing · /);
});

test('the product\'s own occupant of marketplace.page adds nothing under its page', () => {
  resetSlotsForTests();
  setLocale('en');
  // As `plugins-client/marketplace.tsx` registers it in the running app.
  const dispose = register({ slot: MARKETPLACE_PAGE_SLOT, pluginId: '@timon/marketplace', fallback: true }, ProductMarketplacePage);
  const view = pluginViews([MAIL], [{ ...ENTRY, id: 'acme-mail' }])[0]!;
  const html = renderToStaticMarkup(framed(
    createElement(PluginViewContext.Provider, { value: view }, createElement(MarketplacePageHost, { value: pageValue({ id: 'acme-mail' }) })),
    area(), '',
  ));
  assert.match(html, /data-testid="page-open"/);
  assert.doesNotMatch(html, /data-testid="plugin-manage"/);
  assert.equal(html.match(/role="switch"/g)?.length, 1, 'one switch, the one of the page');
  dispose();
});

test('under a redrawn marketplace.page, an installed plugin keeps its switch, settings and rights', () => {
  resetSlotsForTests();
  setLocale('en');
  function Replacement() {
    return createElement('main', { 'data-page': '' }, useMarketplacePage()?.id);
  }
  const dispose = register({ slot: MARKETPLACE_PAGE_SLOT, pluginId: 'acme-page' }, Replacement);
  const view = pluginViews([MAIL], [{ ...ENTRY, id: 'acme-mail' }])[0]!;
  const painted = (value: typeof view | null) => renderToStaticMarkup(framed(
    createElement(PluginViewContext.Provider, { value }, createElement(MarketplacePageHost, { value: pageValue({ id: 'acme-mail' }) })),
    area(), '',
  ));
  assert.match(painted(view), /data-page="">acme-mail<.*data-testid="plugin-manage".*role="switch"/s);
  assert.doesNotMatch(painted(null), /data-testid="plugin-manage"/);
  dispose();
});
