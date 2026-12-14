import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AGENTS_VIEW_SLOT, agentsViewHref, agentsViews, canonicalAgentsViewKey, resolveAgentsView,
} from './agents-views';
import { setLocale } from './i18n';
import './i18n-test-locales';
import { declareLayoutSlots } from './plugin-host/client-plugin-host';
import { clientContext } from './plugin-host/loader';
import { resetSlotsForTests, slotEntries, slotEntry, register, slotKind } from './plugin-host/slots';
import { mountBundledClients } from '../plugins-client/mount';
import { isSlotAdmissible } from './plugin-host/slot-compat';
import type { Capabilities } from './capabilities';

const views = () => agentsViews(slotEntries(AGENTS_VIEW_SLOT));

test('an address names a view by its key; the former names of Projects still open it', () => {
  assert.equal(canonicalAgentsViewKey('grid'), 'projects');
  // The Workspaces view became the sections of Projects.
  assert.equal(canonicalAgentsViewKey('workspaces'), 'projects');
  for (const view of ['canvas', 'projects', 'company', 'acme-3d']) assert.equal(canonicalAgentsViewKey(view), view);
  for (const value of [null, undefined, '', 'Canvas', '../x', 'a b', 'x'.repeat(65)]) assert.equal(canonicalAgentsViewKey(value), null, String(value));
});

test('the product lists Canvas then Projects, and opens on the canvas', () => {
  resetSlotsForTests();
  declareLayoutSlots();
  setLocale('en');
  const dispose = mountBundledClients(null);
  const list = views();
  assert.deepEqual(list.map((view) => [view.key, view.label, view.pluginId, view.isDefault]), [
    ['canvas', 'Canvas', '@timon/agents', true],
    ['projects', 'Projects', '@timon/agents-projects', false],
  ]);
  for (const view of list) assert.ok(view.Icon, `${view.key} has a picto`);
  // The bare route is the default view's address; the others carry their key.
  assert.equal(agentsViewHref(list, 'canvas'), '/agents');
  assert.equal(agentsViewHref(list, 'projects'), '/agents?view=projects');
  assert.equal(agentsViewHref(list, 'gone'), '/agents');
  assert.equal(resolveAgentsView(list, null)?.key, 'canvas');
  assert.equal(resolveAgentsView(list, 'projects')?.key, 'projects');
  assert.equal(resolveAgentsView(list, 'gone')?.key, 'canvas', 'a view nobody holds falls back on the default');
  dispose();
  assert.deepEqual(views(), []);
  assert.equal(resolveAgentsView([], 'canvas'), null);
});

test('a plugin view joins the selector with what it says about itself', () => {
  resetSlotsForTests();
  declareLayoutSlots();
  setLocale('en');
  const off = mountBundledClients(null);
  // Through the context a third-party half receives: `view` travels with the registration.
  const ctx = clientContext('acme-3d', [AGENTS_VIEW_SLOT]);
  ctx.slots.register({ slot: AGENTS_VIEW_SLOT, key: 'space', view: { label: '  3D space  ', icon: '<svg/>', order: 15 } }, () => null);
  ctx.slots.register({ slot: AGENTS_VIEW_SLOT, key: 'bare' }, () => null);
  ctx.slots.register({ slot: AGENTS_VIEW_SLOT, key: 'Not A Key', view: { label: 'Unreachable' } }, () => null);
  ctx.slots.register({ slot: AGENTS_VIEW_SLOT, key: 'long', view: { label: 'x'.repeat(60), order: Number.NaN } }, () => null);
  const list = views();
  assert.deepEqual(list.map((view) => view.key), ['canvas', 'space', 'projects', 'bare', 'long'],
    'ranked views first, then the others in registration order; a key that cannot be addressed is left out');
  const space = list.find((view) => view.key === 'space');
  assert.deepEqual([space?.label, space?.icon, space?.Icon, space?.pluginId, space?.isDefault], ['3D space', '<svg/>', null, 'acme-3d', false]);
  const bare = list.find((view) => view.key === 'bare');
  assert.deepEqual([bare?.label, bare?.icon], ['Bare', null], 'no label: the key, capitalised');
  assert.equal(list.find((view) => view.key === 'long')?.label.length, 40);
  assert.equal(list.filter((view) => view.isDefault).length, 1);
  assert.equal(agentsViewHref(list, 'space'), '/agents?view=space');
  ctx.dispose();
  assert.deepEqual(views().map((view) => view.key), ['canvas', 'projects']);
  off();
});

test('the examples/plugin-agents-view template adds its view with the SDK alone', async (t) => {
  const { readFileSync, mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, resolve } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { UI_KIT } = await import('./plugin-host/ui-kit');
  const { AgentsViewContext } = await import('./agents-views');
  resetSlotsForTests();
  declareLayoutSlots();
  setLocale('en');
  const off = mountBundledClients(null);
  const pkg = JSON.parse(readFileSync(resolve(process.cwd(), '..', 'examples', 'plugin-agents-view', 'package.json'), 'utf8')) as {
    timon: { id: string; client: { slots: string[] } };
  };
  const source = readFileSync(resolve(process.cwd(), '..', 'examples', 'plugin-agents-view', 'lib', 'client.js'), 'utf8');
  const platform = source
    .replace(/import React from 'react'\n/, 'const React = globalThis.__agentsViewTestReact\n')
    .replace(/import \{([^}]*)\} from '@timon\/ui'\n/, 'const {$1} = globalThis.__agentsViewTestUi\n');
  assert.notEqual(platform, source, 'the client still imports react and @timon/ui');
  Object.assign(globalThis, { __agentsViewTestReact: React, __agentsViewTestUi: UI_KIT });
  const dir = mkdtempSync(join(tmpdir(), 'agents-view-example-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'client.mjs');
  writeFileSync(file, platform);
  const mod = await import(pathToFileURL(file).href) as { apply: (ctx: unknown) => () => void };
  // Admitted by the slots its own manifest declares, like any third-party half.
  const ctx = clientContext(pkg.timon.id, pkg.timon.client.slots);
  mod.apply(ctx);
  const list = views();
  assert.deepEqual(list.map((view) => view.key), ['canvas', 'projects', 'orbit']);
  const orbit = list.find((view) => view.key === 'orbit')!;
  assert.deepEqual([orbit.label, orbit.pluginId, orbit.isDefault], ['Orbit', 'example-agents-view', false]);
  assert.ok(orbit.icon?.startsWith('<svg'));
  assert.equal(agentsViewHref(list, 'orbit'), '/agents?view=orbit');
  // Painted by the page: it reads the page through `useAgentsView()` and offers the other views.
  const page = { active: 'orbit', views: list.map(({ key, label, icon }) => ({ key, label, icon })), select: () => {} };
  const html = renderToStaticMarkup(React.createElement(AgentsViewContext.Provider, { value: page }, React.createElement(orbit.Component)));
  assert.match(html, /data-example-agents-view="orbit"/);
  for (const key of ['canvas', 'projects']) assert.match(html, new RegExp(`data-example-open-view="${key}"`));
  assert.doesNotMatch(html, /data-example-open-view="orbit"/);
  // Its entry of a workspace's menu reads the workspace, and stays away from an empty one.
  const { AgentsWorkspaceMenuContext } = await import('./agents-workspace-menu');
  const [entry] = slotEntries('agents.workspace.menu');
  assert.equal(entry?.pluginId, 'example-agents-view');
  const paint = (projects: string[]) => renderToStaticMarkup(React.createElement(AgentsWorkspaceMenuContext.Provider, {
    value: { workspace: { slug: 'ops', name: 'Ops', color: '#22c55e', lead: null, projects }, focused: false, canManage: true },
  }, React.createElement(entry!.Component)));
  assert.match(paint(['shop']), /data-example-workspace-entry="ops"[^>]*>.*Open in Orbit/);
  assert.equal(paint([]), '');
  ctx.dispose();
  assert.deepEqual(views().map((view) => view.key), ['canvas', 'projects']);
  assert.equal(slotEntries('agents.workspace.menu').length, 0);
  off();
});

test('without the canvas, the first view of the list is the one the page opens on', () => {
  resetSlotsForTests();
  declareLayoutSlots();
  register({ slot: AGENTS_VIEW_SLOT, key: 'b', pluginId: 'p', view: { order: 2 } }, () => null);
  register({ slot: AGENTS_VIEW_SLOT, key: 'a', pluginId: 'p', view: { order: 1 } }, () => null);
  const list = views();
  assert.deepEqual(list.map((view) => [view.key, view.isDefault]), [['a', true], ['b', false]]);
  assert.equal(agentsViewHref(list, 'a'), '/agents');
});

test('a product label is a key of the locale files, read when the selector paints', () => {
  resetSlotsForTests();
  declareLayoutSlots();
  const dispose = mountBundledClients(null);
  setLocale('fr');
  assert.equal(views().find((view) => view.key === 'projects')?.label, 'Projets');
  setLocale('en');
  assert.equal(views().find((view) => view.key === 'projects')?.label, 'Projects');
  dispose();
});

test('a viewer who may not open /agents gets none of its views', () => {
  resetSlotsForTests();
  declareLayoutSlots();
  const caps: Capabilities = { edition: 'full', profile: 'local', capabilities: [], modules: [], ui: { hidden: [], home: '/' }, kernel: true, developer: { unsignedPlugins: false }, surfaces: { pages: ['/kanban'], widgets: [], nav: [], plugins: [], themes: [], layouts: [] } };
  const dispose = mountBundledClients(caps);
  assert.deepEqual(views(), []);
  dispose();
});

test('Projects is independently disabled and restored through plugin lifecycle', () => {
  resetSlotsForTests();
  declareLayoutSlots();
  const dispose = mountBundledClients(null);
  assert.equal(slotEntry('agents.view', 'projects')?.pluginId, '@timon/agents-projects');
  dispose();
  const caps: Capabilities = { edition: 'full', profile: 'local', capabilities: [], modules: [{ id: '@timon/agents-projects', tier: 'std', active: false, reason: 'disabled', missing: [] }], ui: { hidden: [], home: '/' }, kernel: true, developer: { unsignedPlugins: false } };
  const off = mountBundledClients(caps);
  assert.equal(slotEntry('agents.view', 'projects'), null);
  assert.equal(slotKind('agents.left.widget'), 'list', 'the sidebar hosts survive removing a view');
  off();
  const on = mountBundledClients(null);
  assert.ok(slotEntry('agents.view', 'projects'));
  on();
});

test('Company is an exact plugin slot and disappears when its package is disposed', () => {
  resetSlotsForTests();
  declareLayoutSlots();
  assert.equal(isSlotAdmissible(['cockpit.widget'], 'agents.view'), false);
  assert.equal(isSlotAdmissible(['agents.view'], 'agents.view'), true);
  const dispose = register({ slot: 'agents.view', key: 'company', pluginId: 'company' }, () => null);
  assert.equal(slotEntry('agents.view', 'company')?.pluginId, 'company');
  dispose();
  assert.equal(slotEntry('agents.view', 'company'), null);
});

test('Company ships with the app but stays hidden until its ui option says otherwise', () => {
  resetSlotsForTests();
  declareLayoutSlots();
  // Beta 12/09/2026: the module ships and runs, its surfaces do not.
  const dispose = mountBundledClients(null);
  assert.equal(slotEntry('agents.view', 'company'), null);
  assert.equal(slotEntry('page', '/company'), null);
  dispose();
  const caps: Capabilities = { edition: 'full', profile: 'local', capabilities: [], modules: [{ id: '@timon/company', tier: 'std', active: false, reason: 'disabled', missing: [] }], ui: { hidden: [], home: '/' }, kernel: true, developer: { unsignedPlugins: false } };
  const off = mountBundledClients(caps);
  assert.equal(slotEntry('agents.view', 'company'), null);
  off();
});

test('Company comes back whole when the config opts into its ui option', () => {
  resetSlotsForTests();
  declareLayoutSlots();
  const caps: Capabilities = { edition: 'full', profile: 'local', capabilities: [], modules: [{ id: '@timon/company', tier: 'std', active: true, reason: null, missing: [], options: { ui: true } }], ui: { hidden: [], home: '/' }, kernel: true, developer: { unsignedPlugins: false } };
  const on = mountBundledClients(caps);
  assert.equal(slotEntry('agents.view', 'company')?.pluginId, '@timon/company');
  assert.equal(slotEntry('page', '/company')?.pluginId, '@timon/company');
  on();
  assert.equal(slotEntry('agents.view', 'company'), null);
});
