/**
 * Timon Pro on screen: the presentation is whole without a licence and without
 * a catalog, what it offers follows the licence and who is reading, and each
 * refusal of a download comes with its own words and gesture.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { loadLocale, setLocale } from '@/lib/i18n';
import '@/lib/i18n-test-locales';
import { installErrorMessage } from '@/lib/plugin-install';
import { PRICING_URL, PRO_REFUSALS, isProPlugin, proGesture, proStanding, type ProStanding } from '@/lib/plugin-pro';
import type { PublicLicense } from '@/lib/license';
import { ENTRY, installedPlugin, pageValue } from '@/components/marketplace/marketplace-fixture';
import { MarketplacePageHost } from '@/components/marketplace/plugin-page';
import { PluginViewContext } from '@/components/plugin-page/context';
import { pageModel } from '@/components/plugin-page/model';
import type { CatalogEntry } from '@/lib/marketplace';
import { resetSlotsForTests } from '@/lib/plugin-host/slots';
import { groupInstalled, matchesName, matchesView, pluginViews } from '@/lib/plugin-view';
import { pluginCoverSource } from './plugin-banner';
import { ProGate } from './pro-actions';
import { proFace, ShippedProPage } from './pro-plugin';
import { attentionHref } from './screens/installed-screen';

// The components are compiled with the classic JSX runtime under the test runner.
(globalThis as { React?: typeof React }).React = React;

const FREE: ProStanding = { licensed: false, canActivate: true, ended: false };
const HOLDER: ProStanding = { licensed: true, canActivate: true, ended: false };

function paint(element: ReactElement): string {
  setLocale('en');
  const router = { push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} } as never;
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router }, element));
}

const page = (standing: ProStanding) => paint(createElement(ShippedProPage, { id: 'multi-user', standing }));

test('the page of a Pro plugin is whole without a licence, with both ways in', () => {
  const html = page(FREE);
  assert.match(html, />Multi-user/);
  assert.match(html, /data-testid="pro-benefits"/);
  assert.match(html, /data-testid="page-permissions"/);
  assert.match(html, /Included in Timon Pro/);
  assert.ok(html.includes(`href="${PRICING_URL}"`));
  assert.match(html, /<a data-pro-action="activate"[^>]*href="\/license"/);
  assert.doesNotMatch(html, /pluginsPro\./, 'every sentence exists');
});

test('someone who cannot manage the licence gets no activation button', () => {
  const html = page({ ...FREE, canActivate: false });
  assert.doesNotMatch(html, /href="\/license"/);
  assert.ok(html.includes(`href="${PRICING_URL}"`));
});

test('with a licence the catalog does not serve yet, the plugin is announced, not sold', () => {
  const html = page(HOLDER);
  assert.match(html, /data-testid="pro-soon"/);
  assert.doesNotMatch(html, /data-testid="pro-upgrade"/);
  assert.doesNotMatch(html, /Included in Timon Pro/);
});

test('nothing is offered while the licence is being read', () => {
  const html = page({ licensed: null, canActivate: true, ended: false });
  assert.doesNotMatch(html, /data-testid="pro-(upgrade|soon)"/);
});

test('a licence that ended says accounts are suspended and data kept', () => {
  const standing = proStanding({ status: 'unlicensed', restrictedAccounts: 2 } as PublicLicense, true);
  assert.equal(standing.ended, true);
  assert.match(paint(createElement(ProGate, { standing, refused: false })), /suspended, never deleted, and their data is kept/);
  assert.equal(proStanding({ status: 'unlicensed' } as PublicLicense, true).ended, false);
});

/** `multi-user` as the catalog serves it: English words and an icon of its own. */
const LISTED: CatalogEntry = {
  ...ENTRY, id: 'multi-user', publisher: 'timon', access: 'pro', label: 'Multi-user',
  description: 'Invite your team.', categories: ['agents'], icon: '/api/marketplace/plugins/multi-user/media/icon',
};

test('a plugin of the shipped offer keeps Timon’s words wherever the catalog lists it, and both names find it', async () => {
  await loadLocale('fr');
  try {
    const shipped = 'Multi-utilisateur'; // french-ok: the French locale under test
    const [offered] = pluginViews([], [LISTED]);
    const [installed] = pluginViews([{ ...installedPlugin('multi-user', '0.1.0'), label: 'Multi-user' }], [LISTED]);
    for (const view of [offered!, installed!]) {
      assert.equal(view.name, shipped);
      assert.equal(view.card.label, shipped);
      assert.match(view.description ?? '', /^Invitez votre équipe/); // french-ok: the French locale under test
      assert.equal(view.card.description, view.description);
      for (const query of [shipped, 'Multi-user']) {
        assert.ok(matchesView(view, query), query);
        assert.ok(matchesName(view, query), query);
      }
    }
    const model = pageModel(null, offered!, null);
    assert.equal(model.name, shipped);
    assert.equal(model.description, offered!.description);
  } finally {
    setLocale('en');
  }
});

test('the plugin page shows the shipped benefits ahead of the catalog’s README', () => {
  resetSlotsForTests();
  const value = pageValue({ id: 'multi-user', entry: LISTED, readme: { version: '0.1.0', html: '<h2>What you get</h2>' } });
  const [view] = pluginViews([], [LISTED]);
  const html = paint(createElement(PluginViewContext.Provider, { value: view! }, createElement(MarketplacePageHost, { value })));
  assert.ok(html.indexOf('data-testid="pro-benefits"') > 0);
  assert.ok(html.indexOf('data-testid="pro-benefits"') < html.indexOf('data-testid="page-readme"'));
  assert.doesNotMatch(html, /pluginsPro\./);
});

test('the offer and the plugin’s page paint the same banner from the catalog’s icon', () => {
  const [view] = pluginViews([], [LISTED]);
  const fromPage = pluginCoverSource({ ...pageModel(null, view!, null), bundled: false });
  const fromOffer = pluginCoverSource(proFace('multi-user', view!, null));
  for (const key of ['imageUrl', 'palette', 'logo', 'svgs', 'hue', 'mark'] as const) {
    assert.deepEqual(fromOffer[key], fromPage[key], key);
  }
  assert.ok(fromOffer.svgs?.[0], 'the catalog’s icon gives the colours');
});

test('a Pro plugin not loaded for want of the licence leads to the offer, catalog or not', () => {
  const refused = (id: string) => {
    const [view] = pluginViews([{ ...installedPlugin(id, '1.0.0'), state: 'skipped', reason: 'skipped:unlicensed' }], []);
    return view!;
  };
  assert.deepEqual(groupInstalled([refused('multi-user')]).map((g) => g.group), ['attention']);
  assert.equal(attentionHref(refused('multi-user')), '/plugins/pro');
  assert.equal(attentionHref(refused('acme-notes')), '/plugins/catalog/acme-notes', 'a free plugin keeps its own page');
});

test('any valid licence counts, whatever its plan is named', () => {
  assert.equal(proStanding({ status: 'valid', plan: 'Beta' } as PublicLicense, false).licensed, true);
});

test('the catalog decides what is Pro; without it, only what Timon presents', () => {
  assert.equal(isProPlugin('multi-user', null), true);
  assert.equal(isProPlugin('multi-user', {}), false);
  assert.equal(isProPlugin('other', { access: 'pro' }), true);
  assert.equal(isProPlugin('other', null), false);
});

test('each licence refusal has its own words, a 403 included, and its gesture', () => {
  setLocale('en');
  const forbidden = installErrorMessage(403, { error: 'something-else' });
  const words = PRO_REFUSALS.map((code) => installErrorMessage(code === 'not_configured' || code === 'license_unreachable' ? 503 : 403, { error: code, message: 'daemon words' }));
  assert.equal(new Set(words).size, PRO_REFUSALS.length);
  for (const sentence of words) {
    assert.notEqual(sentence, forbidden);
    assert.doesNotMatch(sentence, /pluginsPro\.|daemon words/);
  }
  assert.doesNotMatch(installErrorMessage(503, { error: 'license_unreachable' }), /not accept|no longer active|invalid/i, 'offline is not an invalid licence');
  assert.deepEqual(PRO_REFUSALS.map((code) => proGesture(code)?.kind ?? null), ['activate', 'activate', 'renew', 'plans', null, null]);
  assert.deepEqual(proGesture('update_license_inactive'), proGesture('license_inactive'), 'an update names them with a prefix');
  assert.equal(proGesture('download-failed'), null);
});
