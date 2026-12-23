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
import { setLocale } from '@/lib/i18n';
import { installErrorMessage } from '@/lib/plugin-install';
import { PRICING_URL, PRO_REFUSALS, isProPlugin, proGesture, proStanding, type ProStanding } from '@/lib/plugin-pro';
import type { PublicLicense } from '@/lib/license';
import { installedPlugin } from '@/components/marketplace/marketplace-fixture';
import { groupInstalled, pluginViews } from '@/lib/plugin-view';
import { ProGate } from './pro-actions';
import { ShippedProPage } from './pro-plugin';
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
