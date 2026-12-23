/**
 * Discover and the results: the search over the catalog and what is installed,
 * the rule of each section, what the screens say of a catalog that is empty,
 * unread or unreadable, and the draft left for an agent.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { ENTRY, REVOKED, TOO_NEW, installedPlugin } from '@/components/marketplace/marketplace-fixture';
import { setLocale } from '@/lib/i18n';
import { CatalogReadError, type CatalogEntry, type MarketplaceStatus } from '@/lib/marketplace';
import { resetSlotsForTests } from '@/lib/plugin-host/slots';
import { highlightParts, searchTerms } from '@/lib/plugin-search';
import { communityViews, featuredViews, popularViews, subscriptionViews } from '@/lib/plugin-discover';
import { filterViews, pluginViews, sortViews } from '@/lib/plugin-view';
import type { PluginPublic } from '@/lib/plugin-gallery';
import { PluginsAreaProvider, type CatalogData, type PluginsArea } from './area-data';
import { DiscoverScreen } from './screens/discover-screen';
import { ListScreen } from './screens/list-screen';
import { AreaSourcesProvider, type AreaSources } from './sources';

// The components are compiled with the classic JSX runtime under the test runner.
(globalThis as { React?: typeof React }).React = React;

const entry = (id: string, patch: Partial<CatalogEntry> = {}): CatalogEntry =>
  ({ ...ENTRY, id, label: id, description: null, ...patch });

const MAIL = entry('mail', {
  label: 'Mail', trust: 'official', categories: ['communication'], description: 'Your mailboxes in Timon.',
  keywords: ['gmail', 'imap'], installs: 1800, screenshots: ['/api/marketplace/plugins/mail/screenshots/0?rev=0123456789abcdef'],
});
const CATALOG = [
  MAIL,
  entry('grok', { categories: ['ai'], installs: 900 }),
  entry('doctor', { categories: ['monitoring'], installs: 700 }),
  entry('quiet', { categories: ['development'], installs: null }),
  entry('papier', { trust: 'community', categories: ['appearance'], installs: 350 }),
  entry('mascots', { trust: 'community', categories: ['appearance'], installs: null }),
  entry('notes', { categories: ['other'], installs: 100 }),
  entry('forge', { categories: ['development'], installs: 50 }),
];

const STATUS: MarketplaceStatus = {
  online: true,
  origin: 'https://timon-ai.com',
  index: { seq: 3, expiresAt: null, expired: false, source: 'network', keyId: 'k', lastSeq: 3 },
  lastRefresh: null,
};

function area(installed: PluginPublic[], items: CatalogEntry[], catalog: Partial<CatalogData> = {}, catalogOn = true): PluginsArea {
  const views = pluginViews(installed, items);
  return {
    installed, views, cards: [], catalogOn,
    catalog: { items, status: catalogOn ? STATUS : null, error: null, loading: false, ...catalog },
    retryCatalog: () => {}, canInstall: true, fixed: false, busy: null, failure: null,
    toggle: () => {}, install: () => {}, update: () => {}, staging: null, reload: async () => {},
  };
}

/** The results of the plugins alone: no connector nor skill to add under them. */
const EMPTY = { items: [], partial: false, status: 'ready' as const, slow: false, retry: () => {} };
const SOURCES: AreaSources = { offered: ['plugins'], connectors: EMPTY, skills: EMPTY };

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

test('the search folds accents, drops the small words and the plural, and needs every word', () => {
  assert.deepEqual(searchTerms('Lire mes mails'), ['lire', 'mail']);
  assert.deepEqual(searchTerms('Thèmes'), ['theme']); // french-ok: accent folding needs an accented word
  assert.deepEqual(searchTerms('de'), ['de'], 'small words alone are still looked for');
  assert.deepEqual(highlightParts('Une Dictée locale', ['dictee']), [ // french-ok: accented text to mark
    { text: 'Une ', mark: false }, { text: 'Dictée', mark: true }, { text: ' locale', mark: false }, // french-ok: the same text, cut
  ]);
  const views = pluginViews([installedPlugin('mail', '1.0.0')], CATALOG);
  assert.equal(views.filter((view) => view.id === 'mail').length, 1, 'installed and listed: once');
  assert.deepEqual(filterViews(views, { q: 'read my gmail' }).map((v) => v.id), []);
  assert.deepEqual(filterViews(views, { q: 'the mail' }).map((v) => v.id), ['mail']);
  assert.deepEqual(filterViews(views, { q: 'gmail imap' }).map((v) => v.id), ['mail']);
  assert.equal(sortViews(views, 'relevance', 'mail')[0]?.id, 'mail', 'a name answers before the installs');
});

test('each section of Discover follows its rule, and an unknown count ranks nothing', () => {
  const views = pluginViews([], CATALOG);
  const featured = featuredViews(views);
  assert.deepEqual(featured.map((v) => v.id), ['mail', 'doctor', 'papier'], 'official with a screenshot first, then installs');
  assert.deepEqual(subscriptionViews(views).map((v) => v.id), ['grok']);
  assert.deepEqual(popularViews(views, featured).map((v) => v.id), ['notes', 'forge']);
  assert.deepEqual(communityViews(views, featured).map((v) => v.id), ['mascots']);
  assert.deepEqual(featuredViews(pluginViews([], [entry('quiet', { installs: null })])), []);
  assert.deepEqual(featuredViews(pluginViews([], [REVOKED, TOO_NEW])), [], 'what cannot be had is not put forward');
});

test('Discover: the sections with content, and only the suggestions that find something', () => {
  const html = paint(DiscoverScreen, area([], CATALOG));
  assert.match(html, /data-featured="mail"/);
  assert.match(html, /src="\/api\/ui\/marketplace\/plugins\/mail\/screenshots\/0\?rev=0123456789abcdef"/);
  assert.match(html, />Your AI subscriptions</);
  assert.match(html, />Most installed</);
  assert.match(html, />From the community</);
  const notes = html.slice(html.indexOf('data-plugin-row="notes"'), html.indexOf('data-plugin-row="forge"'));
  assert.match(notes, /data-plugin-install="install"/, 'a row of the shelf carries its action');
  assert.match(html, />Read my mail</);
  assert.doesNotMatch(html, />Dictate</, 'nothing dictates here');
  const unknown = paint(DiscoverScreen, area([], [entry('quiet', { installs: null })]));
  assert.doesNotMatch(unknown, />Most installed<|>From the community<|data-featured|installs?</);
});

test('Discover with an empty catalog lists what is installed by category', () => {
  const installed: PluginPublic[] = [{ ...installedPlugin('paper', '1.0.0'), kind: ['theme'], categories: ['appearance'] }];
  const html = paint(DiscoverScreen, area(installed, []));
  assert.match(html, />Appearance</);
  assert.match(html, /data-plugin-row="paper"/);
  const nothing = paint(DiscoverScreen, area([], []));
  assert.match(nothing, />The catalog is empty</);
  assert.match(nothing, />Ask an agent for it</);
});

test('Discover says when the catalog is loading, never read or unreadable', () => {
  assert.match(paint(DiscoverScreen, area([], [], { status: null, loading: true })), />Loading/);
  const never = { ...STATUS, index: { ...STATUS.index, seq: null } };
  const unread = paint(DiscoverScreen, area([], [], { status: never }));
  assert.match(unread, /data-testid="discover-never-read"/);
  assert.match(unread, /will show in a moment/);
  assert.doesNotMatch(unread, />The catalog is empty</);
  const lost = paint(DiscoverScreen, area([], [], { status: { ...never, lastRefresh: { at: 'x', outcome: 'failed', error: 'http' } } }));
  assert.match(lost, /could not be read/);
  assert.doesNotMatch(lost, /in a moment/);
  const failed = paint(DiscoverScreen, area([], [], { status: null, error: new CatalogReadError('unavailable', 'No answer') }));
  assert.match(failed, /data-failure="unavailable"/);
  assert.match(failed, />Try again</);
  const offline = paint(DiscoverScreen, area([], CATALOG, { status: { ...STATUS, online: false } }));
  assert.match(offline, /data-testid="discover-stale"/);
  assert.match(offline, /data-featured="mail"/, 'the last known catalog is still shown');
});

test('results: the word marked, or said when the row does not show it', () => {
  const html = paint(ListScreen, area([], CATALOG), '/plugins/search', 'q=gmail');
  assert.match(html, />1 result for “gmail”</);
  assert.match(html, /Matches “<mark[^>]*>gmail<\/mark>”/);
  const named = paint(ListScreen, area([], CATALOG), '/plugins/search', 'q=mail');
  assert.match(named, /<mark[^>]*>Mail<\/mark>/);
  assert.doesNotMatch(named, /Matches “/);
  const within = paint(ListScreen, area([], CATALOG), '/plugins/category/appearance', 'q=papier');
  assert.match(within, />Search everywhere</);
});

test('results: a plugin that cannot be had says why in place of the button', () => {
  const html = paint(ListScreen, area([], [REVOKED, TOO_NEW]), '/plugins/search');
  assert.match(html, />Revoked</);
  assert.match(html, />Incompatible</);
  assert.doesNotMatch(html, /data-plugin-install/);
});

test('no result: the offer to ask an agent, and no claim about an unread catalog', () => {
  const html = paint(ListScreen, area([], CATALOG), '/plugins/search', 'q=invoice');
  assert.match(html, />Nobody has done it yet</);
  assert.match(html, />Ask an agent for it</);
  assert.doesNotMatch(html, /role="radiogroup"/);
  const unread = paint(ListScreen, area([], [], { status: null, error: new CatalogReadError('offline', 'Offline') }), '/plugins/search', 'q=invoice');
  assert.match(unread, />No plugin found</);
});

test('asking an agent writes its box and sends nothing', async () => {
  const { JSDOM } = await import('jsdom');
  const dom = new JSDOM('<div></div>', { url: 'http://localhost/plugins/search' });
  const globals = globalThis as Record<string, unknown>;
  const before = { window: globals.window, document: globals.document, fetch: globals.fetch };
  const requests: Array<{ url: string; method: string }> = [];
  let agents = [{ name: 'nova', main: true }];
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.fetch = async (url: unknown, init?: RequestInit) => {
    requests.push({ url: String(url), method: init?.method ?? 'GET' });
    return new Response(JSON.stringify({ agents }), { status: 200 });
  };
  try {
    const { askAgentFor } = await import('./ask-agent');
    const { draftKey, loadDraft, saveDraft } = await import('@/lib/composer-draft');
    const pushed: string[] = [];
    const router = { push: (href: string) => { pushed.push(href); } };
    saveDraft(draftKey('nova'), 'Already typing.');
    assert.equal(await askAgentFor('A plugin for invoices', router), true);
    assert.equal(loadDraft(draftKey('nova')), 'Already typing.\n\nA plugin for invoices');
    assert.equal(await askAgentFor('A plugin for invoices', router), true);
    assert.equal(loadDraft(draftKey('nova')), 'Already typing.\n\nA plugin for invoices', 'written once');
    assert.deepEqual(pushed, ['/chat?agent=nova&fresh=1', '/chat?agent=nova&fresh=1']);
    assert.deepEqual(requests.filter((request) => request.method !== 'GET'), []);
    agents = [];
    assert.equal(await askAgentFor('A plugin for invoices', router), false);
  } finally {
    Object.assign(globals, before);
  }
});
