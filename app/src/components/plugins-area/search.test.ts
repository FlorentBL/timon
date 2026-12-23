/**
 * The one search of the area: the counts of the two worlds, plugins and MCP
 * connectors in one list then what the skills answer, each type and each right,
 * and a source that fails or drags saying so without holding the others back.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { installedPlugin } from '@/components/marketplace/marketplace-fixture';
import { setLocale } from '@/lib/i18n';
import { resetSlotsForTests } from '@/lib/plugin-host/slots';
import { pluginViews } from '@/lib/plugin-view';
import { PluginsAreaProvider, type PluginsArea } from './area-data';
import { connectorEntries, loadConnectors } from './connectors/source';
import { AreaHead } from './head';
import { PluginsSidebar } from './sidebar';
import { ListScreen } from './screens/list-screen';
import { skillEntries } from './skills/source';
import { AreaSourcesProvider, type AreaSources } from './sources';
import type { Source } from './use-source';

// The components are compiled with the classic JSX runtime under the test runner.
(globalThis as { React?: typeof React }).React = React;

const SERVERS = [
  { id: 'notes-server', name: 'Notes server', description: 'Reads notes', enabled: true, type: 'http' },
  { id: 'mail', name: 'Mail', description: 'Sends mail', enabled: true, type: 'http' },
] as unknown as Parameters<typeof connectorEntries>[1];

const SKILLS = [
  { id: 'notes-writer', name: 'Notes writer', description: 'Writes notes', source: 'user', format: 'claude' },
] as unknown as Parameters<typeof skillEntries>[0];

const source = <T,>(items: T[], extra: Partial<Source<T>> = {}): Source<T> => (
  { items, partial: false, status: 'ready', slow: false, retry: () => {}, ...extra }
);

const sources = (extra: Partial<AreaSources> = {}): AreaSources => ({
  offered: ['plugins', 'connectors', 'skills'],
  connectors: source(connectorEntries([], SERVERS, 'en')),
  skills: source(skillEntries(SKILLS)),
  ...extra,
});

const installed = [installedPlugin('acme-notes', '1.0.0')];
const AREA = {
  installed,
  views: pluginViews(installed, []),
  catalogOn: true,
  catalog: { items: [], status: null, error: 'unreachable', loading: false },
  canInstall: false,
  fixed: false,
  busy: null,
  failure: null,
  staging: null,
  reload: async () => {},
  retryCatalog: () => {},
} as unknown as PluginsArea;

type Painted = { pathname?: string; query?: string; area?: PluginsArea };

function paint(Component: () => ReactElement | null, value: AreaSources, options: Painted = {}): string {
  const { pathname = '/plugins/search', query = 'q=notes', area = AREA } = options;
  resetSlotsForTests();
  setLocale('en');
  const router = { push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} } as never;
  return renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: router },
      createElement(PathnameContext.Provider, { value: pathname },
        createElement(SearchParamsContext.Provider, { value: new URLSearchParams(query) },
          createElement(PluginsAreaProvider, { value: area },
            createElement(AreaSourcesProvider, { value }, createElement(Component)))))),
  );
}

const world = (html: string, id: string): string | null => html.match(new RegExp(`<a[^>]*data-world="${id}"[^>]*>.*?</a>`))?.[0] ?? null;
const chips = (html: string): string[] => [...html.matchAll(/data-type="([a-z]+)"/g)].map((match) => match[1]!);

test('the two worlds count what answers the words, each leading to its own results', () => {
  const html = paint(AreaHead, sources());
  assert.match(world(html, 'plugins')!, /href="\/plugins\/search\?q=notes"/);
  assert.match(world(html, 'plugins')!, /aria-current="page"/);
  assert.match(world(html, 'plugins')!, />2<\/span>/, 'one plugin and one connector');
  assert.match(world(html, 'skills')!, /href="\/plugins\/skills\/search\?q=notes"/);
  assert.match(world(html, 'skills')!, />1<\/span>/);
});

test('the types: each counted, MCP always written, a chip keeping the words', () => {
  const html = paint(AreaHead, sources());
  assert.deepEqual(chips(html), ['all', 'app', 'mcp', 'ai', 'look']);
  assert.match(html, /data-type="mcp"[^>]*href="\/plugins\/connectors\/search\?q=notes"[^>]*>.*?MCP connectors/);
  assert.match(html, /href="\/plugins\/search\?q=notes&amp;type=ai"/);
});

test('neither on a plugin\'s page', () => {
  assert.equal(paint(AreaHead, sources(), { pathname: '/plugins/catalog/acme-notes', query: '' }), '');
});

test('one list for plugins and connectors, then what the skills answer', () => {
  const html = paint(ListScreen, sources());
  assert.match(html, /data-plugin-row="acme-notes"/);
  assert.match(html, /data-item-row="notes-server"/);
  assert.match(html, />MCP connector</);
  assert.doesNotMatch(html, /data-item-row="mail"/);
  assert.match(html, /data-also-in="skills"/);
  assert.doesNotMatch(html, /data-also-in="(plugins|connectors)"/);
});

test('a type narrows the one list', () => {
  const mcp = paint(ListScreen, sources(), { query: 'type=mcp' });
  assert.match(mcp, /data-item-row="mail"/);
  assert.doesNotMatch(mcp, /data-plugin-row/);
  const app = paint(ListScreen, sources(), { query: 'type=app' });
  assert.match(app, /data-plugin-row="acme-notes"/);
  assert.doesNotMatch(app, /data-item-row/);
});

test('a source that fails says so, the other answers', () => {
  const noConnectors = paint(ListScreen, sources({ connectors: source([], { status: 'failed' }) }));
  assert.match(noConnectors, /data-source-failed="connectors"/);
  assert.match(noConnectors, />Try again</);
  assert.match(noConnectors, /data-plugin-row="acme-notes"/);
  const noPlugins = paint(ListScreen, sources(), { area: { ...AREA, installed: null, installedFailed: true, views: [] } as PluginsArea });
  assert.match(noPlugins, /data-item-row="notes-server"/);
});

test('a slow source says it is slow', () => {
  const html = paint(ListScreen, sources({ skills: source([], { status: 'loading', slow: true }) }));
  assert.match(html, /data-source-slow="skills"/);
});

test('an account limited to skills sees no plugin nor connector', () => {
  const value = sources({ offered: ['skills'] });
  const head = paint(AreaHead, value, { pathname: '/plugins/skills', query: '' });
  assert.equal(head, '', 'one world only: no tabs');
});

test('an account limited to connectors sees no plugin, no type to choose, no modules', () => {
  const value = sources({ offered: ['connectors', 'skills'] });
  const at = { pathname: '/plugins/connectors', query: '' };
  const head = paint(AreaHead, value, at);
  assert.match(world(head, 'plugins')!, /href="\/plugins\/connectors"/);
  assert.match(world(head, 'plugins')!, />2<\/span>/, 'the connectors alone');
  assert.deepEqual(chips(head), []);
  const sidebar = paint(PluginsSidebar, value, at);
  assert.match(sidebar, /href="\/plugins\/connectors\/connected"/);
  assert.doesNotMatch(sidebar, /href="\/plugins\/(installed|modules)"/);
  const list = paint(ListScreen, value, { pathname: '/plugins/connectors/search', query: 'q=notes' });
  assert.match(list, /data-item-row="notes-server"/);
  assert.doesNotMatch(list, /data-plugin-row/);
});

test('an account without the connectors sees none, and no MCP chip', () => {
  const value = sources({ offered: ['plugins', 'skills'] });
  assert.deepEqual(chips(paint(AreaHead, value)), ['all', 'app', 'ai', 'look']);
  assert.doesNotMatch(paint(ListScreen, value), /data-item-row="notes-server"/);
});

test('one of the two connector reads failing keeps what the other said', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: string) => (
    url.endsWith('/api/ui/mcp-apps')
      ? new Response('down', { status: 500 })
      : new Response(JSON.stringify({ servers: SERVERS }), { status: 200 })
  ));
  const read = await loadConnectors(new AbortController().signal);
  assert.equal(read.partial, true);
  assert.equal(read.items.length, 2);
});
