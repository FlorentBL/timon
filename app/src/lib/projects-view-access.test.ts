import assert from 'node:assert/strict';
import test from 'node:test';
import { AGENTS_VIEW_SLOT, agentsViewHref, agentsViews, resolveAgentsView } from './agents-views';
import { setLocale } from './i18n';
import './i18n-test-locales';
import { declareLayoutSlots } from './plugin-host/client-plugin-host';
import { resetSlotsForTests, slotEntries } from './plugin-host/slots';
import { AGENTS_ACTION_MENU_SLOT } from './agents-actions';
import { mountBundledClients } from '../plugins-client/mount';
import { isPageRouteAllowed, isPageSurfaceAllowed, type Capabilities } from './capabilities';

/** A restricted account: `surfaces` lists what it may see, as `/api/capabilities` answers it. */
function restricted(pages: string[], plugins: string[] = []): Capabilities {
  return {
    edition: 'expert',
    profile: 'host',
    capabilities: [],
    modules: [],
    ui: { hidden: [], home: '/' },
    kernel: true,
    developer: { unsignedPlugins: false },
    surfaces: { pages, widgets: [], nav: [], plugins, themes: [], layouts: ['ui-layout'] },
  };
}

function mount(caps: Capabilities | null) {
  resetSlotsForTests();
  declareLayoutSlots();
  setLocale('en');
  const dispose = mountBundledClients(caps);
  const views = agentsViews(slotEntries(AGENTS_VIEW_SLOT));
  const nav = slotEntries('nav.item').map((entry) => [entry.key, entry.pluginId]);
  return { dispose, views, nav };
}

test('a role granted the former /projects page opens /agents on the Projects view alone', () => {
  const caps = restricted(['/', '/projects']);
  assert.equal(isPageSurfaceAllowed(caps, '/agents'), false);
  assert.equal(isPageRouteAllowed(caps, '/agents'), true, 'the route opens for the view it holds');

  const { dispose, views, nav } = mount(caps);
  assert.deepEqual(views.map((view) => view.key), ['projects'], 'no canvas');
  // The bare address is that view: nothing else to open on.
  assert.equal(resolveAgentsView(views, null)?.key, 'projects');
  assert.equal(agentsViewHref(views, 'projects'), '/agents');
  // It keeps the menu entry it had, and gets no Agents entry.
  assert.ok(nav.some(([key, plugin]) => key === '/projects' && plugin === '@timon/agents-projects'));
  assert.ok(!nav.some(([key]) => key === '/agents'));
  // The "+" menu comes with the canvas: nobody holds it here.
  assert.equal(slotEntries(AGENTS_ACTION_MENU_SLOT).length, 0);
  dispose();
});

test('the catalogue route of the view (`page:/agents?view=projects`) opens it the same way', () => {
  const caps = restricted(['/', '/agents?view=projects'], ['@timon/agents-projects']);
  assert.equal(isPageRouteAllowed(caps, '/agents'), true);
  const { dispose, views, nav } = mount(caps);
  assert.deepEqual(views.map((view) => view.key), ['projects']);
  assert.ok(nav.some(([key]) => key === '/projects'));
  dispose();
});

test('a role without any of the three grants is refused the route and sees no view', () => {
  const caps = restricted(['/', '/chat', '/projectsX', '/agentsX']);
  assert.equal(isPageRouteAllowed(caps, '/agents'), false);
  // A former page opens only the route it moved to, never another one.
  assert.equal(isPageRouteAllowed(restricted(['/projects']), '/kanban'), false);
  const { dispose, views, nav } = mount(caps);
  assert.deepEqual(views, []);
  assert.ok(!nav.some(([key]) => key === '/projects' || key === '/agents'));
  dispose();
});

test('a role granted /agents keeps the whole page and one Agents entry, never a second Projects one', () => {
  const caps = restricted(['/', '/agents', '/projects'], ['@timon/agents']);
  const { dispose, views, nav } = mount(caps);
  assert.deepEqual(views.map((view) => view.key), ['canvas', 'projects']);
  assert.ok(nav.some(([key]) => key === '/agents'));
  assert.ok(!nav.some(([key]) => key === '/projects'));
  assert.equal(slotEntries(AGENTS_ACTION_MENU_SLOT).length, 1);
  dispose();
});

test('an unrestricted account is unchanged: every view, the Agents entry alone', () => {
  assert.equal(isPageRouteAllowed(null, '/agents'), true);
  const { dispose, views, nav } = mount(null);
  assert.deepEqual(views.map((view) => view.key), ['canvas', 'projects']);
  assert.ok(!nav.some(([key]) => key === '/projects'));
  dispose();
});
