/**
 * The plugin catalog in the app (CDC F-APP-4 to F-APP-7): the states a card
 * and a page read (available, installed, update, revoked, withdrawn,
 * incompatible, offline, empty catalog), the three slots declared at boot
 * with the product as occupant and a plugin as replacement, and the README
 * sanitised so that nothing loads from elsewhere.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  MARKETPLACE_CARD_SLOT,
  MARKETPLACE_PAGE_SLOT,
  MARKETPLACE_SECTION_SLOT,
  register,
  resetSlotsForTests,
  slotEntries,
  slotKind,
} from '@/lib/plugin-host/slots';
import { setLocale } from '@/lib/i18n';
import {
  catalogIsStale,
  catalogState,
  matchesCatalogFilter,
  readmeHtml,
  type MarketplaceStatus,
} from '@/lib/marketplace';
import { toCardData } from '@/lib/plugin-gallery';
import { MarketplaceCardHost } from './marketplace-card';
import { MarketplacePageHost } from './plugin-page';
import { discoverCards } from './discover-tab';
import { publisherEntries, publisherSiteUrl } from './publisher-page';
import { useMarketplaceCard, useMarketplacePage } from './marketplace-context';
import { ENTRY, REVOKED, TOO_NEW, YANKED, cardValue, installedPlugin, pageValue } from './marketplace-fixture';

// The components are compiled with the classic JSX runtime under the test runner.
(globalThis as { React?: typeof React }).React = React;

test('a plugin of the catalog stands available, installed, with an update, or refused', () => {
  assert.equal(catalogState(ENTRY, null, null), 'available');
  assert.equal(catalogState(ENTRY, { version: '1.2.0' }, null), 'installed');
  assert.equal(catalogState(ENTRY, { version: '1.1.0' }, { version: '1.2.0' }), 'update');
  assert.equal(catalogState(REVOKED, null, null), 'refused');
  // Installed before its revocation: the gallery's own red card says it, not the catalog.
  assert.equal(catalogState(REVOKED, { version: '1.2.0' }, null), 'installed');
});

test('the filters keep a trust level and where the plugin stands here', () => {
  const local = [installedPlugin('acme-notes', '1.1.0', '1.2.0')];
  const all = [ENTRY, REVOKED, YANKED, TOO_NEW];
  const ids = (trust: 'all' | 'verified' | 'community' | 'official', state: 'all' | 'available' | 'installed' | 'update') =>
    discoverCards(all, local, { trust, state }).map((c) => c.entry.id);
  assert.deepEqual(ids('all', 'all'), ['acme-notes', 'evil-thing', 'old-thing', 'future-thing']);
  assert.deepEqual(ids('verified', 'all'), ['acme-notes', 'evil-thing']);
  assert.deepEqual(ids('all', 'update'), ['acme-notes']);
  assert.deepEqual(ids('all', 'installed'), ['acme-notes'], 'an update is installed too');
  assert.deepEqual(ids('all', 'available'), []);
  assert.equal(matchesCatalogFilter(ENTRY, 'available', { trust: 'all', state: 'available' }), true);
});

test('the product card: trust badge, Install button, update badge, and no picture of the catalog', () => {
  resetSlotsForTests();
  setLocale('en');
  const available = renderToStaticMarkup(createElement(MarketplaceCardHost, { value: cardValue(ENTRY) }));
  assert.match(available, /Acme Notes/);
  assert.match(available, /data-trust="verified"/);
  assert.match(available, /aria-label="Install Acme Notes"/);
  assert.match(available, /aria-label="Open the page of Acme Notes"/);
  assert.doesNotMatch(available, /<img/, 'a catalog card loads no picture');
  assert.doesNotMatch(available, /role="switch"/, 'the catalog runs nothing: no switch');

  const update = renderToStaticMarkup(createElement(MarketplaceCardHost, { value: cardValue(ENTRY, installedPlugin('acme-notes', '1.1.0', '1.2.0')) }));
  assert.match(update, /data-update="1.2.0"/);
  assert.match(update, /Update 1.2.0/);
  assert.match(update, /acme-notes · 1.1.0/, 'the card reads the version installed here');
  assert.doesNotMatch(update, /aria-label="Install/);

  const installed = renderToStaticMarkup(createElement(MarketplaceCardHost, { value: cardValue(ENTRY, installedPlugin('acme-notes', '1.2.0')) }));
  assert.match(installed, />Installed</);
});

test('a revoked plugin reads in red, a withdrawn or incompatible one in amber, none offered', () => {
  resetSlotsForTests();
  setLocale('en');
  const revoked = renderToStaticMarkup(createElement(MarketplaceCardHost, { value: cardValue(REVOKED) }));
  assert.match(revoked, /bg-destructive\/10 text-destructive/);
  assert.match(revoked, /Revoked by Timon: it cannot be installed\./);
  assert.doesNotMatch(revoked, /aria-label="Install/);
  const yanked = renderToStaticMarkup(createElement(MarketplaceCardHost, { value: cardValue(YANKED) }));
  assert.match(yanked, /bg-amber-500\/10/);
  assert.match(yanked, /Withdrawn by its publisher\./);
  const tooNew = renderToStaticMarkup(createElement(MarketplaceCardHost, { value: cardValue(TOO_NEW) }));
  assert.match(tooNew, /Requires a Timon newer than 0\.1\.16\./);
  assert.match(tooNew, /data-trust="official"/);
});

test('the installed gallery card carries the update the catalog offers', () => {
  setLocale('en');
  assert.deepEqual(toCardData(installedPlugin('acme-notes', '1.1.0', '1.2.0')).update, { version: '1.2.0' });
  assert.equal(toCardData(installedPlugin('acme-notes', '1.1.0')).update, null);
});

test('offline, or with a refresh that failed, the catalog is the copy this machine kept', () => {
  const index = { seq: 4, expiresAt: '2026-12-20T00:00:00.000Z', expired: false, source: 'cache' as const, keyId: 'k', lastSeq: 4 };
  const base: MarketplaceStatus = { online: true, origin: 'https://timon-ai.com', index, lastRefresh: { at: 'x', outcome: 'unchanged', error: null } };
  assert.equal(catalogIsStale(base), false);
  assert.equal(catalogIsStale({ ...base, online: false }), true);
  assert.equal(catalogIsStale({ ...base, lastRefresh: { at: 'x', outcome: 'failed', error: 'network' } }), true);
  assert.equal(catalogIsStale({ ...base, index: { ...index, expired: true } }), true);
  // An empty catalog is a fact, never-read is a wait: both list nothing.
  assert.deepEqual(discoverCards([], [], { trust: 'all', state: 'all' }), []);
});

test('the README is sanitised again: no script, no style, no remote image, links apart', () => {
  setLocale('en');
  const html = readmeHtml('<h2>Use</h2><script>alert(1)</script><p style="background:url(https://t.example/x)">Hi</p>'
    + '<img src="https://cdn.example/track.png" alt="Diagram"><a href="https://acme.example">site</a><a href="javascript:alert(1)">x</a>'
    + '<iframe src="https://evil.example"></iframe>');
  assert.doesNotMatch(html, /<script|<iframe|style=|<img|cdn\.example|javascript:/);
  assert.match(html, /<h2>Use<\/h2>/);
  assert.match(html, /Diagram/, 'an image becomes its caption');
  assert.match(html, /<a href="https:\/\/acme\.example" target="_blank" rel="noopener noreferrer">site<\/a>/);
});

test('the three slots are declared at boot: two single, one list', () => {
  resetSlotsForTests();
  assert.equal(slotKind(MARKETPLACE_CARD_SLOT), 'single');
  assert.equal(slotKind(MARKETPLACE_PAGE_SLOT), 'single');
  assert.equal(slotKind(MARKETPLACE_SECTION_SLOT), 'list');
  assert.equal(slotEntries(MARKETPLACE_CARD_SLOT).length, 0);
});

test('a plugin that takes marketplace.card paints every card, and leaves it to the product', () => {
  resetSlotsForTests();
  setLocale('en');
  function Replacement() {
    const host = useMarketplaceCard();
    return createElement('div', { 'data-replacement': '' }, `${host?.entry.id}:${host?.state}`);
  }
  const dispose = register({ slot: MARKETPLACE_CARD_SLOT, pluginId: 'acme-cards' }, Replacement);
  assert.match(renderToStaticMarkup(createElement(MarketplaceCardHost, { value: cardValue(REVOKED) })), /data-replacement="">evil-thing:refused</);
  assert.throws(() => register({ slot: MARKETPLACE_CARD_SLOT, pluginId: 'second' }, Replacement), 'a single slot takes one replacement');
  dispose();
  assert.doesNotMatch(renderToStaticMarkup(createElement(MarketplaceCardHost, { value: cardValue(ENTRY) })), /data-replacement/);
});

test('the product page: README, permissions in plain words, Install, and the sections plugins add', () => {
  resetSlotsForTests();
  setLocale('en');
  const html = renderToStaticMarkup(createElement(MarketplacePageHost, { value: pageValue() }));
  assert.match(html, /data-testid="page-readme"/);
  assert.match(html, /<h1>Acme Notes<\/h1>/);
  assert.match(html, /Reach the internet/);
  assert.match(html, /data-testid="page-install"/);
  assert.doesNotMatch(html, /cdn\.example/, 'the icon the page names is never loaded');
  assert.doesNotMatch(html, /price|buy|purchase/i, 'the catalog is free: nothing to buy');

  function Section() {
    const page = useMarketplacePage();
    return createElement('p', { 'data-section': '' }, `section:${page?.id}`);
  }
  const dispose = register({ slot: MARKETPLACE_SECTION_SLOT, pluginId: 'acme-sections', key: 'one' }, Section);
  assert.match(renderToStaticMarkup(createElement(MarketplacePageHost, { value: pageValue() })), /data-section="">section:acme-notes</);
  dispose();
});

test('the page states: update with its consent, revert, revoked, offline copy, not yours to manage', () => {
  resetSlotsForTests();
  setLocale('en');
  const update = renderToStaticMarkup(createElement(MarketplacePageHost, {
    value: pageValue({ state: 'update', installedVersion: '1.1.0', update: { version: '1.2.0', consent: 'required' }, rollback: '1.0.0' }),
  }));
  assert.match(update, /Update to 1\.2\.0/);
  assert.match(update, /Asks for new permissions/);
  assert.match(update, /Revert to 1\.0\.0/);

  const revoked = renderToStaticMarkup(createElement(MarketplacePageHost, { value: pageValue({ entry: REVOKED, state: 'refused' }) }));
  assert.match(revoked, /data-code="revoked"/);
  assert.match(revoked, /bg-destructive\/10 text-destructive/);
  assert.doesNotMatch(revoked, /data-testid="page-install"/);

  const stale = renderToStaticMarkup(createElement(MarketplacePageHost, { value: pageValue({ stale: true }) }));
  assert.match(stale, /data-testid="page-stale"/);

  const reader = renderToStaticMarkup(createElement(MarketplacePageHost, { value: pageValue({ canManage: false, rollback: '1.0.0' }) }));
  assert.doesNotMatch(reader, /data-testid="page-install"|Revert to/);

  const offline = renderToStaticMarkup(createElement(MarketplacePageHost, {
    value: pageValue({ plugin: null, entry: null, readme: null, error: { failure: 'offline', message: 'The plugin catalog is offline.' } }),
  }));
  assert.match(offline, /data-failure="offline"/);
});

test('a plugin that takes marketplace.page redraws it from useMarketplacePage', () => {
  resetSlotsForTests();
  function Page() {
    const page = useMarketplacePage();
    return createElement('main', { 'data-page': '' }, `${page?.plugin?.label}:${page?.state}`);
  }
  const dispose = register({ slot: MARKETPLACE_PAGE_SLOT, pluginId: 'acme-page' }, Page);
  assert.match(renderToStaticMarkup(createElement(MarketplacePageHost, { value: pageValue() })), /data-page="">Acme Notes:available</);
  dispose();
  assert.match(renderToStaticMarkup(createElement(MarketplacePageHost, { value: pageValue() })), /data-testid="marketplace-page"/);
});

test('a publisher page lists their plugins and links to their page on the catalog site', () => {
  assert.deepEqual(publisherEntries({ handle: 'acme', plugins: ['old-thing'] }, [ENTRY, YANKED, TOO_NEW]).map((e) => e.id), ['acme-notes', 'old-thing']);
  assert.equal(publisherSiteUrl('https://timon-ai.com', 'acme'), 'https://timon-ai.com/@acme');
  assert.equal(publisherSiteUrl('http://timon-ai.com', 'acme'), null);
  assert.equal(publisherSiteUrl(null, 'acme'), null);
});
