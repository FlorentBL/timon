/**
 * The Installed screen: the groups and their one action per row, and "Update
 * all", which never grants anything and goes on after a failure.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { installedPlugin } from '@/components/marketplace/marketplace-fixture';
import { setLocale } from '@/lib/i18n';
import type { PreparedUpdate } from '@/lib/marketplace';
import type { PluginPublic } from '@/lib/plugin-gallery';
import { resetSlotsForTests } from '@/lib/plugin-host/slots';
import type { PluginPreview } from '@/lib/plugin-install';
import { applyWithoutNewAgreement, attentionReason, releaseNoteLine, type PendingUpdate, type UpdateDeps } from '@/lib/plugin-installed';
import { groupInstalled, matchesName, pluginViews } from '@/lib/plugin-view';
import { PluginsAreaProvider, type PluginsArea } from './area-data';
import { InstalledScreen } from './screens/installed-screen';
import { outcomeKey, resetUpdateAllForTests, startUpdateAll, useUpdateAll } from './update-all';

// The components are compiled with the classic JSX runtime under the test runner.
(globalThis as { React?: typeof React }).React = React;

const outdated = (id: string, consent: 'required' | 'none' | 'unknown' = 'unknown'): PluginPublic => ({
  ...installedPlugin(id, '1.0.0'), update: { version: '1.1.0', channel: 'stable', consent },
});

const refused: PluginPublic = { ...installedPlugin('home-made', '1.0.0'), signed: false, state: 'skipped', reason: 'skipped:unsigned', error: 'not signed' };

const module_ = (name: string): PluginPublic => ({
  ...installedPlugin(`@timon/${name}`, '1.0.0'), source: 'bundled', tier: 'std', wanted: true, signed: null, label: name,
});

function area(installed: PluginPublic[], extra: Partial<PluginsArea> = {}): PluginsArea {
  const views = pluginViews(installed, []);
  return {
    installed,
    views,
    cards: views.map((view) => view.card),
    catalogOn: true,
    catalog: { items: [], status: null, error: null, loading: false },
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

function paint(Component: () => ReactElement, value: PluginsArea, query = ''): string {
  resetSlotsForTests();
  setLocale('en');
  const router = { push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} } as never;
  return renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: router },
      createElement(PathnameContext.Provider, { value: '/plugins/installed' },
        createElement(SearchParamsContext.Provider, { value: new URLSearchParams(query) },
          createElement(PluginsAreaProvider, { value }, createElement(Component))))),
  );
}

test('the groups in their order, each row with its one action', () => {
  resetUpdateAllForTests();
  const installed: PluginPublic[] = [
    installedPlugin('on-one', '1.0.0'),
    { ...installedPlugin('off-one', '1.0.0'), state: 'disabled' },
    outdated('old-one'),
    outdated('old-two', 'required'),
    refused,
    module_('memory'),
  ];
  const html = paint(InstalledScreen, area(installed));
  assert.deepEqual([...html.matchAll(/data-group="(\w+)"/g)].map((match) => match[1]), ['attention', 'updates', 'active', 'disabled']);
  assert.match(html, />Unsigned: Timon did not load it\.</);
  assert.match(html, /aria-label="View Acme Notes"/);
  assert.equal(html.match(/data-plugin-install="update"/g)?.length, 2);
  assert.equal(html.match(/role="switch"/g)?.length, 2, 'the switches of the two rows that offer nothing else');
  assert.equal(html.match(/>Needs your approval</g)?.length, 1);
  assert.match(html, />Update all</);
  assert.doesNotMatch(html, /data-plugin-row="@timon\/memory"/, 'the modules have their own screen');
});

test('no "Update all" for one update, for agreements only, or without the right to install', () => {
  resetUpdateAllForTests();
  assert.doesNotMatch(paint(InstalledScreen, area([outdated('old-one')])), />Update all</);
  assert.doesNotMatch(paint(InstalledScreen, area([outdated('a', 'required'), outdated('b', 'required')])), />Update all</);
  const member = paint(InstalledScreen, area([outdated('a'), outdated('b')], { canInstall: false }));
  assert.doesNotMatch(member, />Update all</);
  assert.equal(member.match(/role="switch"/g)?.length, 2);
});

test('an unsigned package the daemon runs is on or off like any other, marked and with its switch', () => {
  resetUpdateAllForTests();
  const unsigned: PluginPublic = { ...installedPlugin('home-made', '1.0.0'), signed: false };
  const running = paint(InstalledScreen, area([unsigned]));
  assert.deepEqual([...running.matchAll(/data-group="(\w+)"/g)].map((match) => match[1]), ['active']);
  assert.match(running, />Unsigned</);
  assert.equal(running.match(/role="switch"/g)?.length, 1);

  const off = paint(InstalledScreen, area([{ ...unsigned, state: 'disabled' }]));
  assert.deepEqual([...off.matchAll(/data-group="(\w+)"/g)].map((match) => match[1]), ['disabled']);
  assert.match(off, />Unsigned</);

  // A package shipped with Timon is not marked.
  assert.doesNotMatch(paint(InstalledScreen, area([{ ...unsigned, builtin: true }])), />Unsigned</);
});

test('to check is only what does not run although wanted: refused, or waiting for an approval here', () => {
  setLocale('en');
  const [blocked] = pluginViews([refused], []);
  assert.deepEqual(groupInstalled([blocked!]).map((entry) => entry.group), ['attention']);
  const [running] = pluginViews([installedPlugin('remote-one', '1.0.0')], []);
  const awaiting = { ...running!, card: { ...running!.card, awaitingApproval: true } };
  assert.deepEqual(groupInstalled([awaiting]).map((entry) => entry.group), ['attention']);
  assert.equal(attentionReason(awaiting), 'To approve on this computer');
  assert.deepEqual(groupInstalled([{ ...awaiting, state: 'disabled' }]).map((entry) => entry.group), ['disabled']);
});

test('the filter reads names, and a name nobody has offers the wider search', () => {
  const [view] = pluginViews([{ ...installedPlugin('agenda', '1.0.0'), label: 'Éphéméride' }], []); // french-ok: accent folding needs an accented name
  assert.equal(matchesName(view!, 'ephe'), true);
  assert.equal(matchesName(view!, 'weather'), false);
  const installed = [installedPlugin('acme-notes', '1.0.0')];
  const html = paint(InstalledScreen, area(installed), 'q=weather');
  assert.match(html, />Nothing by that name among the installed</);
  assert.match(html, />It may be in the marketplace\.</);
  assert.match(html, />Search the whole marketplace</);
  const off = paint(InstalledScreen, area(installed, { catalogOn: false }), 'q=weather');
  assert.match(off, />Nothing by that name among the installed</);
  assert.doesNotMatch(off, />It may be in the marketplace/, 'no promise of a catalog that is off');
});

test('a version\'s notes in one plain line', () => {
  assert.equal(releaseNoteLine('## 1.1.0\n\n- Adds **accounts** and [undo](https://example.com).\n- More'), 'Adds accounts and undo.');
  assert.equal(releaseNoteLine('  '), null);
  assert.equal(releaseNoteLine(null), null);
});

const SURFACE: PreparedUpdate['diff']['added'] = { permissions: [], hosts: [], binaries: [], secrets: [], slots: [], publicRoutes: [], webhooks: [] };

function prepared(id: string, added: Partial<PreparedUpdate['diff']['added']> = {}): PreparedUpdate {
  const preview = { token: `token-${id}`, installable: true, signature: { state: 'signed', keyId: 'k' } } as unknown as PluginPreview;
  return {
    id, from: '1.0.0', to: '1.1.0', preview,
    diff: { added: { ...SURFACE, ...added }, removed: SURFACE, requiresConsent: false },
  };
}

function deps(log: string[], over: Partial<UpdateDeps> = {}): UpdateDeps {
  return {
    prepare: async (id) => {
      log.push(`prepare ${id}`);
      if (id === 'broken') throw new Error('archive unreadable');
      return prepared(id, id === 'greedy' ? { hosts: ['example.com'] } : {});
    },
    confirm: async (token) => {
      log.push(`confirm ${token}`);
      return { ok: true } as Awaited<ReturnType<UpdateDeps['confirm']>>;
    },
    discard: (preview) => { log.push(`discard ${preview.token}`); },
    ...over,
  };
}

const pending = (id: string, consent: PendingUpdate['consent'] = 'unknown'): PendingUpdate => ({ id, version: '1.1.0', consent });

test('a refusal of the daemon after the install is a failure, said', async () => {
  setLocale('en');
  const refusedOutcome = { ok: false, refused: 'skipped:import' } as Awaited<ReturnType<UpdateDeps['confirm']>>;
  const outcome = await applyWithoutNewAgreement('a', deps([], { confirm: async () => refusedOutcome }));
  assert.equal(outcome.kind, 'failed');
  assert.match(outcome.kind === 'failed' ? outcome.message : '', /skipped:import/);
});

test('Update all confirms only what asks for nothing new, and a failure stops nothing', async () => {
  resetUpdateAllForTests();
  setLocale('en');
  const log: string[] = [];
  let reloads = 0;
  await startUpdateAll(
    [pending('broken'), pending('greedy'), pending('known', 'required'), pending('quiet', 'none')],
    async () => { reloads += 1; },
    deps(log),
  );
  assert.deepEqual(log, [
    'prepare broken',
    'prepare greedy', 'discard token-greedy',
    'prepare quiet', 'confirm token-quiet',
  ]);
  assert.equal(reloads, 1);

  let seen: ReturnType<typeof useUpdateAll> | null = null;
  renderToStaticMarkup(createElement(() => { seen = useUpdateAll(); return null; }));
  const state = seen as ReturnType<typeof useUpdateAll> | null;
  assert.equal(state?.running, false);
  assert.deepEqual(state?.outcomes, {
    [outcomeKey('broken', '1.1.0')]: { kind: 'failed', message: 'archive unreadable' },
    [outcomeKey('greedy', '1.1.0')]: { kind: 'consent' },
    [outcomeKey('known', '1.1.0')]: { kind: 'consent' },
    [outcomeKey('quiet', '1.1.0')]: { kind: 'done' },
  });

  // The rows still waiting say so: what failed, and what needs an agreement.
  const html = paint(InstalledScreen, area([outdated('broken'), outdated('greedy')]));
  assert.match(html, />archive unreadable</);
  assert.equal(html.match(/>Needs your approval</g)?.length, 1);
  resetUpdateAllForTests();
});
