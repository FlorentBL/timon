/**
 * `project.settings`: the rows plugins add to a project's window. Nothing is
 * painted while no plugin holds one; a plugin that names the slot paints its
 * row under "Integrations" and reads the project from `useProjectSettings()`;
 * a plugin that does not name it is refused, a widget included.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resetSlotsForTests, slotEntries, slotKind } from '../lib/plugin-host/slots';
import { clientContext } from '../lib/plugin-host/loader';
import { setLocale } from '../lib/i18n';
import { placeSections, projectSettingsSections, ProjectSettingsSlot, useProjectSettings } from './project-settings-slot';

function Row() {
  const settings = useProjectSettings();
  return React.createElement('div', { 'data-row': settings?.project ?? 'none' });
}

const paint = (project: string) => renderToStaticMarkup(React.createElement(ProjectSettingsSlot, { project }));

test('a list slot declared at boot, empty: the window keeps its exact markup', () => {
  resetSlotsForTests();
  assert.equal(slotKind('project.settings'), 'list');
  assert.equal(paint('acme'), '');
});

test('a plugin naming the slot paints its row for the project, under one label', () => {
  resetSlotsForTests();
  setLocale('en');
  const plugin = clientContext('acme-row', ['project.settings']);
  const dispose = plugin.slots.register({ slot: 'project.settings' }, Row);
  const html = paint('acme');
  assert.match(html, /data-project-settings/);
  assert.match(html, />Integrations</);
  assert.match(html, /data-row="acme"/);
  dispose();
  assert.equal(paint('acme'), '');
});

test('a row without a section paints exactly as before, beside rows that name one', () => {
  resetSlotsForTests();
  setLocale('en');
  const plain = clientContext('acme-row', ['project.settings']);
  plain.slots.register({ slot: 'project.settings' }, Row);
  const before = paint('acme');
  const other = clientContext('acme-ci', ['project.settings']);
  other.slots.register({ slot: 'project.settings', section: { id: 'ci', label: 'Builds', after: 'agents' } }, Row);
  assert.equal(paint('acme'), before, 'Integrations holds the same rows, in the same markup');
  assert.equal(before.match(/data-row=/g)?.length, 1);
});

test('a plugin section paints its rows under its own label; two plugins naming its id share it', () => {
  resetSlotsForTests();
  setLocale('en');
  const section = { id: 'ci', label: 'Builds', after: 'agents' };
  clientContext('acme-ci', ['project.settings']).slots.register({ slot: 'project.settings', section }, Row);
  clientContext('acme-cd', ['project.settings']).slots.register({ slot: 'project.settings', section: { id: 'ci', label: 'Other' } }, Row);
  assert.equal(paint('acme'), '', 'Integrations holds none of them');
  const html = renderToStaticMarkup(React.createElement(ProjectSettingsSlot, { project: 'acme', section }));
  assert.match(html, /data-project-settings="ci"/);
  assert.match(html, /aria-label="Builds"/);
  assert.equal(html.match(/data-row="acme"/g)?.length, 2);
  // A key of the locale files is translated when painted.
  const keyed = renderToStaticMarkup(React.createElement(ProjectSettingsSlot, { project: 'acme', section: { ...section, label: 'projectsPage.integrations' } }));
  assert.match(keyed, />Integrations</);
});

test('the sections are placed after the product section they name, an unknown one at the end', () => {
  resetSlotsForTests();
  const plugin = clientContext('acme', ['project.settings']);
  plugin.slots.register({ slot: 'project.settings', section: { id: 'late', label: 'Late', after: 'nowhere' } }, Row);
  plugin.slots.register({ slot: 'project.settings', section: { id: 'ci', label: 'Builds', after: 'agents' } }, Row);
  plugin.slots.register({ slot: 'project.settings', section: { id: 'ci', label: 'Builds again', after: 'git' } }, Row);
  plugin.slots.register({ slot: 'project.settings' }, Row);
  const named = projectSettingsSections(slotEntries('project.settings'));
  assert.deepEqual(named.map((s) => s.id), ['late', 'ci']);
  const product = ['project', 'agents', 'work', 'integrations'].map((id) => ({ id }));
  const order = placeSections(product, named).map((p) => ('plugin' in p ? `plugin:${p.plugin.id}` : p.product.id));
  assert.deepEqual(order, ['project', 'agents', 'plugin:ci', 'work', 'integrations', 'plugin:late']);
});

test('a section is read for project.settings only, with an id and a label', () => {
  resetSlotsForTests();
  const plugin = clientContext('acme', ['project.settings', 'project.signal']);
  assert.throws(() => plugin.slots.register({ slot: 'project.signal', section: { id: 'ci', label: 'Builds' } }, Row), /project\.settings` only/);
  assert.throws(() => plugin.slots.register({ slot: 'project.settings', section: { id: 'Not An Id', label: 'Builds' } }, Row), /needs an `id`/);
  assert.throws(() => plugin.slots.register({ slot: 'project.settings', section: { id: 'ci', label: ' ' } }, Row), /needs a `label`/);
});

test('a plugin that does not name the slot is refused, a widget included', () => {
  resetSlotsForTests();
  for (const declared of [[], ['cockpit.widget'], ['settings.section']]) {
    const plugin = clientContext('intruder', declared);
    assert.throws(() => plugin.slots.register({ slot: 'project.settings' }, Row), /project\.settings/, declared.join(','));
  }
  assert.equal(paint('acme'), '');
});
