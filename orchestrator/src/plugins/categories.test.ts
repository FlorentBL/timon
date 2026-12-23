import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { pluginCategories, PLUGIN_CATEGORIES } = await import('./categories.js');

test('declared slugs win; an unknown one reads as `other`, once', () => {
  assert.deepEqual(pluginCategories(['ai', 'voice']), ['ai', 'voice']);
  assert.deepEqual(pluginCategories(['finance', 'games'], ['provider']), ['other']);
  assert.deepEqual(pluginCategories(['monitoring', 'finance']), ['monitoring', 'other']);
});

test('a plugin with no category is filed from its kind, else under `other`', () => {
  assert.deepEqual(pluginCategories(undefined, ['provider']), ['ai']);
  assert.deepEqual(pluginCategories([], ['theme']), ['appearance']);
  assert.deepEqual(pluginCategories([], ['dictation']), ['voice']);
  assert.deepEqual(pluginCategories([], ['widget', 'provider']), ['ai']);
  assert.deepEqual(pluginCategories([], ['behavior']), ['other']);
  assert.deepEqual(pluginCategories(), ['other']);
});

test('the table', () => {
  assert.deepEqual([...PLUGIN_CATEGORIES], ['ai', 'communication', 'development', 'publishing', 'agents', 'voice', 'monitoring', 'appearance', 'other']);
});
