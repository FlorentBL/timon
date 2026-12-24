/** "Where it appears": read from the manifest alone, an unknown slot left out. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { pluginPlaces } from './places';

const ids = (manifest: Partial<Parameters<typeof pluginPlaces>[0]>) =>
  pluginPlaces({ kinds: [], slots: [], route: null, ...manifest }).map((place) => place.id);

test('slots, route and kind give the places, in one order whatever the manifest says', () => {
  assert.deepEqual(ids({ slots: ['cockpit.widget', 'page', 'settings.section'], route: '/mail' }), ['page', 'widget', 'settings']);
  assert.deepEqual(ids({ slots: ['settings.provider.section', 'providers.cli', 'model.picker'] }), ['model', 'settings', 'providers']);
  assert.deepEqual(ids({ slots: ['chat.message.action', 'kanban.card', 'island.content', 'overlay'] }), ['island', 'conversation', 'overlay', 'kanban']);
  assert.deepEqual(ids({ kinds: ['theme'] }), ['everywhere']);
  assert.deepEqual(ids({ kinds: ['provider'] }), ['model']);
  assert.deepEqual(ids({ kinds: ['dictation'], slots: ['dictation.engine'] }), ['composer']);
});

test('a slot this version does not know is ignored, and nothing to show is nothing', () => {
  assert.deepEqual(ids({ slots: ['future.thing', 'nav.item'] }), ['nav']);
  assert.deepEqual(ids({ slots: ['future.thing'], kinds: ['behavior'] }), []);
});

test('a page also lights the navigation that leads to it', () => {
  assert.deepEqual(pluginPlaces({ kinds: ['page'], slots: ['page'], route: '/x' })[0]?.zones, ['page', 'nav']);
});
