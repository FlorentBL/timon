/**
 * The one search of the area: plugins, MCP connectors and skills in one
 * list, the count of each type, what each right leaves out,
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

const chip = (html: string, id: string): string => html.match(new RegExp(`<a[^>]*data-type="${id}"[^>]*>.*?</a>`))?.[0] ?? '';
const chips = (html: string): string[] => [...html.matchAll(/data-type="([a-z]+)"/g)].map((match) => match[1]!);

test('the types: each counts what answers the words and leads to its own results, the words kept', () => {
  const html = paint(AreaHead, sources());
  assert.deepEqual(chips(html), ['all', 'app', 'mcp', 'skill', 'ai', 'look']);
  assert.match(chip(html, 'all'), /aria-current="page"/);
  assert.match(chip(html, 'app'), />1<\/span>/);
  assert.match(chip(html, 'mcp'), /href="\/plugins\/connectors\/search\?q=notes"[^>]*>.*?MCP connectors.*>1<\/span>/);
  assert.match(chip(html, 'skill'), />1<\/span>/);
  assert.match(chip(html, 'ai'), /href="\/plugins\/search\?q=notes&amp;type=ai"/);
});

test('neither on a plugin\'s page', () => {
  assert.equal(paint(AreaHead, sources(), { pathname: '/plugins/catalog/acme-notes', query: '' }), '');
});

test('one list for plugins, connectors and skills', () => {
  const html = paint(ListScreen, sources());
  assert.match(html, /data-plugin-row="acme-notes"/);
  assert.match(html, /data-item-row="notes-server"/);
  assert.match(html, />MCP connector</);
  assert.doesNotMatch(html, /data-item-row="mail"/);
  assert.match(html, /data-item-row="notes-writer"/);
  assert.doesNotMatch(html, /data-also-in=/, 'nothing is left elsewhere');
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
  assert.equal(head, '', 'one type only: nothing to choose');
});

test('an account without the plugins sees connectors and skills, no plugin, no modules', () => {
  const value = sources({ offered: ['connectors', 'skills'] });
  const at = { pathname: '/plugins/connectors', query: '' };
  const head = paint(AreaHead, value, at);
  assert.deepEqual(chips(head), ['mcp', 'skill'], 'no mixed list, so no "All"');
  assert.match(chip(head, 'mcp'), /href="\/plugins\/connectors"/);
  assert.match(chip(head, 'mcp'), />2<\/span>/);
  const sidebar = paint(PluginsSidebar, value, at);
  assert.match(sidebar, /href="\/plugins\/connectors\/connected"/);
  assert.doesNotMatch(sidebar, /href="\/plugins\/(installed|modules)"/);
  const list = paint(ListScreen, value, { pathname: '/plugins/connectors/search', query: 'q=notes' });
  assert.match(list, /data-item-row="notes-server"/);
  assert.doesNotMatch(list, /data-plugin-row/);
  assert.match(list, /data-also-in="skills"/, 'what the skills answer comes under it');
});

test('an account without the connectors sees none, and no MCP chip', () => {
  const value = sources({ offered: ['plugins', 'skills'] });
  assert.deepEqual(chips(paint(AreaHead, value)), ['all', 'app', 'skill', 'ai', 'look']);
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
