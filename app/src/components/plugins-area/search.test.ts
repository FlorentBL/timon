/**
 * The one search over the three spaces: counts on the switch, the two other
 * spaces under the results, and a source that fails or drags saying so without
 * holding the others back.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { installedPlugin } from '@/components/marketplace/marketplace-fixture';
import { setLocale } from '@/lib/i18n';
import { resetSlotsForTests } from '@/lib/plugin-host/slots';
import { pluginViews } from '@/lib/plugin-view';
import { AlsoIn } from './also-in';
import { PluginsAreaProvider, type PluginsArea } from './area-data';
import { connectorEntries, loadConnectors } from './connectors/source';
import { skillEntries } from './skills/source';
import { AreaSourcesProvider, type AreaSources } from './sources';
import { SpaceSwitch } from './space-switch';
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
  catalogOn: false,
  catalog: { items: [], status: null, error: null, loading: false },
  canInstall: false,
  fixed: false,
  busy: null,
  failure: null,
  reload: async () => {},
  retryCatalog: () => {},
} as unknown as PluginsArea;

function paint(value: AreaSources, space: 'plugins' | 'connectors', query = 'q=notes'): string {
  resetSlotsForTests();
  setLocale('en');
  const router = { push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} } as never;
  return renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: router },
      createElement(PathnameContext.Provider, { value: '/plugins/search' },
        createElement(SearchParamsContext.Provider, { value: new URLSearchParams(query) },
          createElement(PluginsAreaProvider, { value: AREA },
            createElement(AreaSourcesProvider, { value },
              createElement('div', null, createElement(SpaceSwitch, { space }), createElement(AlsoIn, { space }))))))),
  );
}

test('the switch counts the three, each link leading to its own results', () => {
  const html = paint(sources(), 'plugins');
  assert.match(html, /href="\/plugins\/search\?q=notes"/);
  assert.match(html, /href="\/plugins\/connectors\/search\?q=notes"/);
  assert.match(html, /href="\/plugins\/skills\/search\?q=notes"/);
  assert.equal(html.match(/tabular-nums[^>]*>1</g)?.length, 3);
  assert.match(html, /data-also-in="connectors"/);
  assert.match(html, /data-item-row="notes-server"/);
  assert.match(html, /data-also-in="skills"/);
  assert.match(html, /data-item-row="notes-writer"/);
  assert.doesNotMatch(html, /data-also-in="plugins"/);
});

test('a source that fails says so, the others answer', () => {
  const html = paint(sources({ connectors: source([], { status: 'failed' }) }), 'plugins');
  assert.match(html, /data-source-failed="connectors"/);
  assert.match(html, />Try again</);
  assert.match(html, /data-item-row="notes-writer"/);
  assert.doesNotMatch(html, /data-source-failed="skills"/);
});

test('a slow source says it is slow, one with nothing to show stays quiet', () => {
  const slow = paint(sources({ skills: source([], { status: 'loading', slow: true }) }), 'connectors');
  assert.match(slow, /data-source-slow="skills"/);
  assert.match(slow, /data-also-in="plugins"/);
  assert.doesNotMatch(paint(sources({ skills: source([]) }), 'plugins'), /data-also-in="skills"/);
  assert.equal(paint(sources(), 'plugins', '').match(/data-also-in/g), null);
});

test('a single space has a title, no switch', () => {
  const html = paint(sources({ offered: ['plugins'] }), 'plugins');
  assert.doesNotMatch(html, /aria-current/);
  assert.match(html, />Plugins<\/h2>/);
  assert.doesNotMatch(html, /data-also-in/);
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
