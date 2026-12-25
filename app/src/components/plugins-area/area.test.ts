/**
 * The Plugins area: its addresses (old ones included), the one model the
 * screens read, and what the sidebar and the screens show with the marketplace
 * on and off.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { setLocale } from '@/lib/i18n';
import { ENTRY, REVOKED, installedPlugin } from '@/components/marketplace/marketplace-fixture';
import { resetSlotsForTests } from '@/lib/plugin-host/slots';
import { categoryOf } from '@/lib/plugin-categories';
import { categoryCounts, directoryViews, filterViews, groupInstalled, moduleViews, pluginViews, sortViews } from '@/lib/plugin-view';
import {
  browseHref, browseState, categoryHref, legacyCategoryTarget, legacyTarget, listHref, pluginHref, pluginIdFromSegments,
  pluginsLocation, readFilters,
} from '@/lib/plugins-routes';
import type { PluginPublic } from '@/lib/plugin-gallery';
import { PluginsAreaProvider, type PluginsArea } from './area-data';
import { PluginsSidebar } from './sidebar';
import { AreaSourcesProvider, type AreaSources } from './sources';
import { InstalledScreen } from './screens/installed-screen';
import { ListScreen } from './screens/list-screen';
import { ModulesScreen } from './screens/modules-screen';
import { visit } from './trail';

// The components are compiled with the classic JSX runtime under the test runner.
(globalThis as { React?: typeof React }).React = React;

const module_ = (name: string): PluginPublic => ({
  ...installedPlugin(`@timon/${name}`, '1.0.0'), source: 'bundled', tier: 'std', wanted: true, signed: null, label: name,
});

const INSTALLED: PluginPublic[] = [
  { ...installedPlugin('acme-notes', '1.1.0', '1.2.0'), kind: ['theme'], categories: ['appearance'] },
  { ...installedPlugin('@scope/voice-box', '1.0.0'), kind: ['dictation'], state: 'disabled' },
  module_('memory'),
];

test('each view has its address, and a scoped id keeps a real slash', () => {
  assert.equal(pluginHref('@scope/name'), '/plugins/catalog/@scope/name');
  assert.equal(pluginIdFromSegments(['%40scope', 'name']), '@scope/name');
  assert.equal(pluginIdFromSegments(['%40scope%2Fname']), '@scope/name', 'the old encoded form');
  assert.deepEqual(pluginsLocation('/plugins/catalog/@scope/name'), { view: 'plugin', id: '@scope/name' });
  assert.deepEqual(pluginsLocation('/plugins/category/voice'), { view: 'category', category: 'voice' });
  assert.deepEqual(pluginsLocation('/plugins/category/nope'), { view: 'home' });
  assert.deepEqual(pluginsLocation('/plugins/publishers/acme'), { view: 'publisher', handle: 'acme' });
  const href = listHref('voice', { q: 'open code', type: 'app', trust: 'verified', only: 'available', sort: 'name' });
  assert.equal(href, '/plugins/category/voice?q=open+code&type=app&trust=verified&only=available&sort=name');
  assert.deepEqual(readFilters(new URL(href, 'http://x').searchParams), { q: 'open code', type: 'app', trust: 'verified', only: 'available', sort: 'name' });
  assert.equal(listHref(null), '/plugins/search');
  assert.equal(readFilters(new URLSearchParams('type=widget')).type, null, 'an unknown type filters nothing');
});

test('a type and a domain combine in the address; MCP connectors keep theirs', () => {
  assert.equal(browseHref({ type: null, domain: null }), '/plugins');
  assert.equal(browseHref({ type: 'ai', domain: null }), '/plugins/search?type=ai');
  assert.equal(browseHref({ type: 'app', domain: 'development' }), '/plugins/category/development?type=app');
  assert.equal(browseHref({ type: 'mcp', domain: null }), '/plugins/connectors');
  assert.equal(browseHref({ type: 'mcp', domain: 'development' }), '/plugins/connectors/category/code');
  assert.equal(browseHref({ type: 'mcp', domain: null, q: 'git' }), '/plugins/connectors/search?q=git');
  assert.equal(browseHref({ type: 'mcp', domain: 'voice' }), '/plugins/category/voice?type=mcp', 'no connector category for it');
  const state = (href: string) => {
    const url = new URL(href, 'http://x');
    return browseState(url.pathname, url.searchParams);
  };
  assert.deepEqual(state('/plugins/category/development?type=app&q=git'), { type: 'app', domain: 'development', q: 'git' });
  assert.deepEqual(state('/plugins/connectors/category/business'), { type: 'mcp', domain: 'payments', q: '' });
  assert.deepEqual(state('/plugins/connectors/search?q=git'), { type: 'mcp', domain: null, q: 'git' });
  assert.deepEqual(state('/plugins?type=ai'), { type: null, domain: null, q: '' }, 'a home filters nothing');
});

test('the old categories that are now types still lead to their list', () => {
  const to = (category: string, query = '') => legacyCategoryTarget(category, new URLSearchParams(query));
  assert.equal(to('ai'), '/plugins/search?type=ai');
  assert.equal(to('appearance', 'q=dark&sort=name'), '/plugins/search?q=dark&type=look&sort=name');
  assert.equal(to('voice'), null);
  assert.equal(categoryHref('ai'), '/plugins/search?type=ai');
  assert.equal(categoryHref('voice'), '/plugins/category/voice');
});

test('the addresses of the old one-page gallery still lead somewhere', () => {
  const to = (query: string) => legacyTarget(new URLSearchParams(query));
  assert.equal(to(''), null);
  assert.equal(to('v=discover'), null, 'Discover is the home');
  assert.equal(to('plugin=acme-notes'), '/plugins/catalog/acme-notes?sheet=1');
  assert.equal(to('plugin=%40scope%2Fx'), '/plugins/catalog/@scope/x?sheet=1');
  assert.equal(to('t=team&q=acme'), '/plugins/installed?q=acme&t=team');
  assert.equal(to('p=marketplace'), '/plugins/installed?p=marketplace');
  assert.equal(to('q=%40timon%2Fmachines'), '/plugins/modules?q=%40timon%2Fmachines');
});

test('the trail names the view behind, and coming back takes a step off', () => {
  const there = visit(visit(['/plugins'], '/plugins/category/ai'), '/plugins/catalog/x');
  assert.deepEqual(there, ['/plugins', '/plugins/category/ai', '/plugins/catalog/x']);
  assert.deepEqual(visit(there, '/plugins/category/ai'), ['/plugins', '/plugins/category/ai']);
});

test('one model for the catalog and what is installed', () => {
  const views = pluginViews(INSTALLED, [ENTRY, REVOKED]);
  assert.deepEqual(views.map((v) => v.id), ['acme-notes', '@scope/voice-box', '@timon/memory', 'evil-thing']);
  const [notes, voice, memory, evil] = views;
  assert.equal(notes?.update, '1.2.0');
  assert.equal(notes?.trust, 'verified', 'the catalog vouches for what is installed from it');
  assert.equal(notes?.category, 'appearance');
  assert.equal(voice?.state, 'disabled');
  assert.equal(voice?.category, 'voice');
  assert.equal(memory?.bundled, true);
  assert.equal(evil?.state, 'refused');
  assert.equal(evil?.revoked, true);
  assert.equal(categoryOf(['nope', 'monitoring'], ['theme']), 'monitoring');
  assert.equal(categoryOf(undefined, ['widget']), 'other');
  // Modules stay out of the categories; an empty category is not listed.
  assert.deepEqual(moduleViews(views).map((v) => v.id), ['@timon/memory']);
  assert.deepEqual(categoryCounts(directoryViews(views)).map((c) => c.category), ['voice', 'appearance', 'other']);
  assert.deepEqual(filterViews(views, { only: 'available' }).map((v) => v.id), ['evil-thing']);
  assert.deepEqual(filterViews(views, { q: 'voice' }).map((v) => v.id), ['@scope/voice-box']);
  assert.deepEqual(sortViews(directoryViews(views), 'name').map((v) => v.name).length, 3);
  assert.deepEqual(groupInstalled(views).map((g) => g.group), ['updates', 'disabled']);
});

function area(catalogOn: boolean, extra: Partial<PluginsArea> = {}): PluginsArea {
  const views = pluginViews(INSTALLED, catalogOn ? [ENTRY, REVOKED] : []);
  return {
    installed: INSTALLED,
    views,
    cards: views.filter((v) => v.installed).map((v) => v.card),
    catalogOn,
    catalog: { items: catalogOn ? [ENTRY, REVOKED] : [], status: null, error: null, loading: false },
    retryCatalog: () => {},
    canInstall: true,
    fixed: false,
    busy: null,
    failure: null,
    toggle: () => {},
    install: () => {},
    update: () => {},
    staging: null,
    reload: async () => {},
    ...extra,
  };
}

/** A viewer of the three spaces, with no connector nor skill yet. */
const EMPTY = { items: [], partial: false, status: 'ready' as const, slow: false, retry: () => {} };
const SOURCES: AreaSources = { offered: ['plugins', 'connectors', 'skills'], connectors: EMPTY, skills: EMPTY };

function paint(Component: () => ReactElement, value: PluginsArea, pathname = '/plugins', query = ''): string {
  resetSlotsForTests();
  setLocale('en');
  const router = { push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} } as never;
  return renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: router },
      createElement(PathnameContext.Provider, { value: pathname },
        createElement(SearchParamsContext.Provider, { value: new URLSearchParams(query) },
          createElement(PluginsAreaProvider, { value },
            createElement(AreaSourcesProvider, { value: SOURCES }, createElement(Component)))))),
  );
}

test('the sidebar: Discover and the catalog only with the marketplace on', () => {
  const on = paint(PluginsSidebar, area(true));
  assert.match(on, /aria-current="page"[^>]*href="\/plugins"/);
  assert.match(on, />Discover</);
  assert.match(on, /href="\/plugins\/category\/other"/);
  assert.match(on, /href="\/plugins\/modules"/);
  assert.match(on, />Install a file</);
  assert.doesNotMatch(on, /category\/monitoring/, 'an empty category is not listed');
  const off = paint(PluginsSidebar, area(false, { canInstall: false }));
  assert.doesNotMatch(off, />Discover</);
  assert.match(off, /aria-current="page"[^>]*href="\/plugins\/installed"/, 'the home is the installed list');
  assert.match(off, /href="\/plugins\/category\/voice"/);
  assert.doesNotMatch(off, /category\/appearance/, 'appearance is a type, not a domain');
  assert.doesNotMatch(off, />Install a file</);
});

test('installed: grouped, one action per row, a filter from an old address removable', () => {
  const html = paint(InstalledScreen, area(true), '/plugins/installed', 't=theme');
  assert.match(html, /data-group="updates"/);
  assert.doesNotMatch(html, /data-group="disabled"/, 'the type filter keeps the theme only');
  assert.match(html, /data-plugin-install="update"/);
  assert.doesNotMatch(html, /role="switch"/, 'the row with an update offers the update alone');
  assert.match(html, /aria-label="Remove the filter/);
});

test('a category with the marketplace off lists what is installed, without catalog filters', () => {
  const html = paint(ListScreen, area(false), '/plugins/category/voice');
  assert.match(html, /data-plugin-row="@scope\/voice-box"/);
  assert.match(html, /href="\/plugins\/catalog\/@scope\/voice-box"/);
  assert.match(html, />Turned off</);
  assert.doesNotMatch(html, /role="radiogroup"/);
});

test('a search over the catalog offers Install, never for a refused plugin', () => {
  const html = paint(ListScreen, area(true, { views: pluginViews([], [ENTRY, REVOKED]) }), '/plugins/search');
  assert.match(html, /aria-label="Install Acme Notes"/);
  assert.equal(html.match(/data-plugin-install="install"/g)?.length, 1);
  assert.match(html, /role="radiogroup"/);
});

test('a row still says what the old card said with a badge or a quiet line', () => {
  const unsigned: PluginPublic = { ...installedPlugin('home-made', '1.0.0'), signed: false };
  const [view] = pluginViews([unsigned], []);
  const views = [{ ...view!, card: { ...view!.card, awaitingApproval: true, note: 'Runs without Git' } }];
  const html = paint(InstalledScreen, area(false, { installed: [unsigned], views }), '/plugins/installed');
  assert.match(html, />Unsigned</);
  assert.match(html, />To approve on this computer</);
  assert.match(html, />Runs without Git</);
});

test('the modules: a switch each, none for a core module', () => {
  const core: PluginPublic = { ...module_('plugins'), tier: 'core' };
  const views = pluginViews([module_('memory'), core], []);
  const html = paint(ModulesScreen, area(false, { installed: [core], views }), '/plugins/modules');
  assert.equal(html.match(/role="switch"/g)?.length, 1);
  assert.match(html, />Always on</);
});
