/**
 * The Kanban's rows of a project's panel: the default pipeline and the
 * project's adjustments sit in a "Pipelines" section of their own, right after
 * the product's Agents section, in that order; the pull request rows stay
 * under Integrations.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

test('the pipeline rows get a Pipelines section right after Agents, the default pipeline first', async () => {
  const slots = await import('@/lib/plugin-host/slots');
  const { setLocale, t } = await import('@/lib/i18n');
  const { kanbanClient } = await import('@/plugins-client/kanban');
  const { placeSections, projectSettingsSections } = await import('@/components/project-settings-slot');
  const { PROJECT_PANEL_SECTIONS } = await import('@/components/project-panel/project-panel');
  slots.resetSlotsForTests();
  setLocale('en');
  kanbanClient.apply({
    id: kanbanClient.module,
    realtime: { subscribe: () => () => {} } as never,
    caps: null,
    zoneVisible: () => true,
    options: {},
    register: (options, Component) => (options.slot === slots.PROJECT_SETTINGS_SLOT
      ? slots.register({ ...options, pluginId: kanbanClient.module }, Component)
      : () => {}),
    onDispose: () => {},
  });
  try {
    const entries = slots.slotEntries(slots.PROJECT_SETTINGS_SLOT);
    const named = projectSettingsSections(entries);
    assert.deepEqual(named.map((s) => s.id), ['pipelines']);
    assert.equal(t(named[0]!.label), 'Pipelines');
    const order = placeSections(PROJECT_PANEL_SECTIONS, named).map((p) => ('plugin' in p ? `plugin:${p.plugin.id}` : p.product.id));
    assert.equal(order[order.indexOf('agents') + 1], 'plugin:pipelines');
    assert.deepEqual(entries.filter((e) => e.section?.id === 'pipelines').map((e) => e.key), ['default-pipeline', 'pipeline-adjustments']);
    assert.deepEqual(entries.filter((e) => !e.section).map((e) => e.key), ['pull-requests', 'contributor-conflicts']);
  } finally {
    slots.resetSlotsForTests();
  }
});
