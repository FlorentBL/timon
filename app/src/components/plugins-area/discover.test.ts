/**
 * Discover and the results: the search over the catalog and what is installed,
 * the bento and the rule of each section, what the screens say of a catalog
 * that is empty, unread or unreadable, and the draft left for an agent.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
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
import { SHIPPED_FEATURES } from '@/lib/discover-featured';
import {
  bentoSpans, categoryCards, communityViews, featuredPlugins, popularViews, subscriptionViews,
  type BentoGroup, type BentoSpan,
} from '@/lib/plugin-discover';
import type { AreaSpace } from '@/lib/area-spaces';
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

const EVERY_SPACE: AreaSources = { ...SOURCES, offered: ['plugins', 'connectors', 'skills'] };

function paint(Component: () => ReactElement, value: PluginsArea, pathname = '/plugins', query = '', sources = SOURCES): string {
  resetSlotsForTests();
  setLocale('en');
  const router = { push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} } as never;
  return renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: router },
      createElement(PathnameContext.Provider, { value: pathname },
        createElement(SearchParamsContext.Provider, { value: new URLSearchParams(query) },
          createElement(PluginsAreaProvider, { value },
            createElement(AreaSourcesProvider, { value: sources }, createElement(Component)))))),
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

/** The markup of one card of the bento. */
function card(html: string, id: string): string {
  const found = html.split('<article').find((part) => part.includes(`data-bento="${id}"`));
  assert.ok(found, `no card ${id}`);
  return found.slice(0, found.indexOf('</article>'));
}

const cardIds = (html: string): string[] => [...html.matchAll(/data-bento="([^"]+)"/g)].map((match) => match[1]!);

const links = (html: string): string[] => [...html.matchAll(/<a [^>]*href="([^"]*)"/g)].map((match) => match[1]!);

/** A plugin the catalog puts forward: a field the signed index does not carry yet. */
const designated = (id: string, rank: unknown, patch: Partial<CatalogEntry> = {}): CatalogEntry =>
  Object.assign(entry(id, patch), { featured: rank });

test('each section of Discover follows its rule, and an unknown count ranks nothing', () => {
  const views = pluginViews([], CATALOG);
  assert.deepEqual(subscriptionViews(views).map((v) => v.id), ['grok']);
  const above = new Set(['mail']);
  assert.deepEqual(popularViews(views, above).map((v) => v.id), ['doctor', 'papier', 'notes', 'forge']);
  assert.deepEqual(communityViews(views, above).map((v) => v.id), ['papier', 'mascots']);
  assert.deepEqual(categoryCards(views).map(({ category, count }) => [category, count]), [
    ['communication', 1], ['development', 2], ['appearance', 2], ['monitoring', 1],
  ], 'AI and voice have their own cards, an empty category none');
  assert.deepEqual(popularViews(pluginViews([], [REVOKED, TOO_NEW]), new Set()), []);
});

test('the plugins put forward are the shipped ones until the catalog designates its own', () => {
  const ids = (items: CatalogEntry[]): string[] => featuredPlugins(pluginViews([], items)).map((feature) => feature.id);
  assert.deepEqual(ids([]), SHIPPED_FEATURES.map((feature) => feature.id));
  assert.deepEqual(ids(CATALOG), ['timon-mail', 'growth-studio'], 'a catalog that designates nothing changes nothing');
  assert.deepEqual(ids([...CATALOG, designated('second', 2), designated('first', 1), designated('third', true)]), ['first', 'second']);
  assert.deepEqual(ids([designated('only', true)]), ['only']);
  // Any other shape designates nothing, and neither does what cannot be had.
  assert.deepEqual(ids([designated('odd', 'yes'), designated('nan', Number.NaN), designated('off', false), Object.assign({ ...REVOKED }, { featured: 1 })]),
    ['timon-mail', 'growth-studio']);
  const html = paint(DiscoverScreen, area([], [designated('grok', 1, { label: 'Grok', description: 'Said by the catalog.' })]));
  assert.match(card(html, 'grok'), />Grok<\/h2>[\s\S]*Said by the catalog\./);
  assert.doesNotMatch(html, /data-bento="(timon-mail|growth-studio)"/);
});

test('a plugin put forward leads to its page, never into the plugin', () => {
  const soon = paint(DiscoverScreen, area([], CATALOG));
  for (const id of ['timon-mail', 'growth-studio']) {
    assert.match(card(soon, id), /data-status="soon"[\s\S]*>Coming soon</);
    assert.deepEqual(links(card(soon, id)), [], 'no dead link');
    assert.doesNotMatch(card(soon, id), /<button|data-plugin-install/);
  }

  const listed = paint(DiscoverScreen, area([], [entry('timon-mail', { installs: 3 })]));
  const available = card(listed, 'timon-mail');
  assert.match(available, /data-status="available"/);
  assert.doesNotMatch(available, /data-plugin-install/, 'installing is said on the page');
  assert.match(available, />View plugin</);
  assert.deepEqual(links(available), ['/plugins/catalog/timon-mail'], 'one link a card');

  const here: PluginPublic[] = [{ ...installedPlugin('growth-studio', '1.0.0'), route: '/growth', categories: ['publishing'] }];
  const installed = card(paint(DiscoverScreen, area(here, [])), 'growth-studio');
  assert.match(installed, /data-status="installed"[\s\S]*>View plugin</);
  assert.deepEqual(links(installed), ['/plugins/catalog/growth-studio'], 'it runs and has a screen: still its page');
  assert.doesNotMatch(installed, /data-plugin-install/);

  const off: PluginPublic[] = [{ ...here[0]!, state: 'disabled', wanted: false }];
  const disabled = card(paint(DiscoverScreen, area(off, [])), 'growth-studio');
  assert.deepEqual(links(disabled), ['/plugins/catalog/growth-studio'], 'turned off: its page, where it is turned on');
  assert.match(disabled, />Turned off</);

  // Still reading the catalog: nothing is claimed either way.
  const pending = paint(DiscoverScreen, area([], [], { status: null, loading: true }));
  assert.doesNotMatch(pending, />Coming soon</);
  assert.match(card(pending, 'timon-mail'), />Timon Mail</);
});

test('the bento is there whatever the catalog answers, and the ranked sections only with data', () => {
  const never = { ...STATUS, index: { ...STATUS.index, seq: null } };
  const states: Array<[string, Partial<CatalogData>]> = [
    ['empty', {}],
    ['never read', { status: never }],
    ['unreachable', { status: null, error: new CatalogReadError('unavailable', 'No answer') }],
  ];
  for (const [name, catalog] of states) {
    const html = paint(DiscoverScreen, area([], [], catalog), '/plugins', '', EVERY_SPACE);
    assert.deepEqual(cardIds(html), ['timon-mail', 'growth-studio', 'connectors', 'skills'], name);
    assert.doesNotMatch(html, />Most installed<|>From the community</, name);
  }
  const unread = paint(DiscoverScreen, area([], [], { status: never }));
  assert.match(unread, /data-testid="discover-never-read"/);
  const lost = paint(DiscoverScreen, area([], [], { status: { ...never, lastRefresh: { at: 'x', outcome: 'failed', error: 'http' } } }));
  assert.match(lost, /could not be read/);
  const failed = paint(DiscoverScreen, area([], [], { status: null, error: new CatalogReadError('unavailable', 'No answer') }));
  assert.match(failed, /data-failure="unavailable"[\s\S]*>Try again</);
  const offline = paint(DiscoverScreen, area([], CATALOG, { status: { ...STATUS, online: false } }));
  assert.match(offline, /data-testid="discover-stale"/);
  assert.match(offline, />Most installed</, 'the last known catalog is still shown');

  const full = paint(DiscoverScreen, area([], CATALOG));
  assert.match(full, />Most installed</);
  assert.match(full, />From the community</);
  assert.match(full, /data-plugin-row="notes"[\s\S]*data-plugin-install="install"/, 'a row of the shelf carries its action');
  const unknown = paint(DiscoverScreen, area([], [entry('quiet', { installs: null })]));
  assert.doesNotMatch(unknown, />Most installed<|>From the community</, 'no count, no ranking');
});

test('a card whose function is not offered, or holds nothing, is left out', () => {
  const none = paint(DiscoverScreen, area([], []));
  assert.deepEqual(cardIds(none), ['timon-mail', 'growth-studio']);
  const rights = (offered: AreaSpace[]): string[] =>
    cardIds(paint(DiscoverScreen, area([], []), '/plugins', '', { ...SOURCES, offered }));
  assert.deepEqual(rights(['plugins', 'skills']), ['timon-mail', 'growth-studio', 'skills']);
  assert.deepEqual(rights(['plugins', 'connectors']), ['timon-mail', 'growth-studio', 'connectors']);

  const voice = entry('call', { categories: ['voice'], installs: 2 });
  const html = paint(DiscoverScreen, area([], [...CATALOG, voice]), '/plugins', '', EVERY_SPACE);
  assert.deepEqual(cardIds(html), [
    'timon-mail', 'growth-studio', 'connectors', 'subscriptions', 'skills', 'voice',
    'category:communication', 'category:development', 'category:appearance', 'category:monitoring',
  ]);
  assert.deepEqual(links(card(html, 'connectors')), ['/plugins/connectors']);
  assert.deepEqual(links(card(html, 'subscriptions')), ['/plugins/search?type=ai']);
  assert.deepEqual(links(card(html, 'skills')), ['/plugins/skills']);
  assert.deepEqual(links(card(html, 'voice')), ['/plugins/category/voice']);
  assert.match(card(html, 'category:development'), />2 plugins</);
});

test('the grid closes without a hole whatever is missing, wide and medium', () => {
  /** Places the cards as CSS grid does, and says whether every cell of every row is taken. */
  const closes = (spans: BentoSpan[], columns: (span: BentoSpan) => number, rows: (span: BentoSpan) => number): boolean => {
    const taken: boolean[][] = [];
    const free = (row: number, column: number, width: number, height: number): boolean =>
      column + width <= 12 && Array.from({ length: height }, (_, y) => taken[row + y] ?? [])
        .every((cells) => Array.from({ length: width }, (_, x) => cells[column + x]).every((cell) => !cell));
    let row = 0;
    let column = 0;
    for (const span of spans) {
      while (!free(row, column, columns(span), rows(span))) {
        column += 1;
        if (column >= 12) { column = 0; row += 1; }
      }
      for (let y = 0; y < rows(span); y += 1) {
        const cells = (taken[row + y] ??= []);
        for (let x = 0; x < columns(span); x += 1) cells[column + x] = true;
      }
      column += columns(span);
    }
    return taken.every((cells) => Array.from({ length: 12 }, (_, x) => cells[x]).every(Boolean));
  };
  const many = (group: BentoGroup, count: number): BentoGroup[] => Array.from({ length: count }, () => group);
  for (const featured of [1, 2]) {
    for (const connectors of [0, 1]) {
      for (const trio of [0, 1, 2, 3]) {
        for (const category of [0, 1, 2, 3, 4]) {
          const groups = [...many('featured', featured), ...many('connectors', connectors), ...many('trio', trio), ...many('category', category)];
          const spans = bentoSpans(groups);
          const which = `${featured} featured, ${connectors} connectors, ${trio} trio, ${category} categories`;
          assert.ok(closes(spans, (span) => span.columns, (span) => span.rows), `wide: ${which}`);
          assert.ok(closes(spans, (span) => span.mediumColumns, () => 1), `medium: ${which}`);
        }
      }
    }
  }
  assert.deepEqual(bentoSpans(['featured', 'featured', 'connectors'])[0], { columns: 7, mediumColumns: 12, rows: 2 });
});

test('the pictures of the shipped selection are in the package, light and dark, and load nothing', () => {
  for (const { image } of SHIPPED_FEATURES) {
    for (const path of image ? [image.light, image.dark] : []) {
      const file = resolve(process.cwd(), 'public', `.${path}`);
      assert.ok(existsSync(file), path);
      assert.ok(statSync(file).size < 20_000, `${path} is light`);
      assert.doesNotMatch(readFileSync(file, 'utf8'), /<image|<script|href=|url\(\s*['"]?http/, `${path} loads nothing`);
    }
  }
  const html = paint(DiscoverScreen, area([], []));
  assert.match(html, /src="\/discover\/growth-studio-light\.svg"[^>]*data-mode="light"/);
  assert.match(html, /src="\/discover\/growth-studio-dark\.svg"[^>]*data-mode="dark"/);
});

test('results: the word marked, or said when the row does not show it', () => {
  const html = paint(ListScreen, area([], CATALOG), '/plugins/search', 'q=gmail');
  assert.match(html, />1 result for “gmail”</);
  assert.match(html, /Matches “<mark[^>]*>gmail<\/mark>”/);
  const named = paint(ListScreen, area([], CATALOG), '/plugins/search', 'q=mail');
  assert.match(named, /<mark[^>]*>Mail<\/mark>/);
  assert.doesNotMatch(named, /Matches “/);
  const within = paint(ListScreen, area([], CATALOG), '/plugins/category/development', 'q=quiet');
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
