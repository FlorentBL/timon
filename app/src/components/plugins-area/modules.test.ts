/** The modules screen: grouped by use, a switch each, and why one does not run. */
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { installedPlugin } from '@/components/marketplace/marketplace-fixture';
import { setLocale } from '@/lib/i18n';
import type { PluginPublic } from '@/lib/plugin-gallery';
import { resetSlotsForTests } from '@/lib/plugin-host/slots';
import { pluginViews } from '@/lib/plugin-view';
import { PluginsAreaProvider, type PluginsArea } from './area-data';
import { ModulesScreen } from './screens/modules-screen';

// The components are compiled with the classic JSX runtime under the test runner.
(globalThis as { React?: typeof React }).React = React;

const module_ = (name: string, patch: Partial<PluginPublic> = {}): PluginPublic => ({
  ...installedPlugin(`@timon/${name}`, '1.0.0'), source: 'bundled', tier: 'std', wanted: true, signed: null, label: name, ...patch,
});

function paint(installed: PluginPublic[], query = ''): string {
  resetSlotsForTests();
  setLocale('en');
  const views = pluginViews(installed, []);
  const value: PluginsArea = {
    installed,
    views,
    cards: views.map((view) => view.card),
    catalogOn: false,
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
  };
  const router = { push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} } as never;
  return renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: router },
      createElement(PathnameContext.Provider, { value: '/plugins/modules' },
        createElement(SearchParamsContext.Provider, { value: new URLSearchParams(query) },
          createElement(PluginsAreaProvider, { value }, createElement(ModulesScreen))))),
  );
}

const MODULES = [
  module_('memory'),
  module_('git', { state: 'skipped', reason: 'host capability unavailable: git' }),
  module_('machines', { state: 'skipped', reason: 'not included in this licence' }),
  module_('plugins', { tier: 'core' }),
];

test('the modules by use, a switch each, and why one does not run', () => {
  const html = paint(MODULES);
  assert.deepEqual([...html.matchAll(/data-module-group="(\w+)"/g)].map((match) => match[1]), ['work', 'connections', 'foundation']);
  assert.equal(html.match(/role="switch"/g)?.length, 3);
  assert.match(html, /title="Timon needs it to work">Always on</);
  assert.match(html, />Needs Git on this machine\.</);
  assert.match(html, />Not included in your licence</);
  assert.doesNotMatch(html, />Core module, always on</);
});

test('the filter reads the name and the description, and hides the empty groups', () => {
  const html = paint(MODULES, 'q=REMEMBER');
  assert.deepEqual([...html.matchAll(/data-plugin-row="([^"]+)"/g)].map((match) => match[1]), ['@timon/memory']);
  assert.deepEqual([...html.matchAll(/data-module-group="(\w+)"/g)].map((match) => match[1]), ['work']);
  assert.match(paint(MODULES, 'q=nothing-here'), />No module matches</);
});
