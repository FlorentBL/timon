import assert from 'node:assert/strict';
import { test } from 'node:test';

import { hiddenOf, setHidden } from './nav-hidden';
import { mergedNavRow } from './nav-merged';
import { navLayoutOf } from './nav-order';

test('a menu that placed both entries keeps the place of Plugins', () => {
  const row = mergedNavRow({ pinned: true, order: ['/', '/capabilities', '/kanban', '/plugins'], footer: [] });
  assert.deepEqual(navLayoutOf(row), { order: ['/', '/kanban', '/plugins'], footer: [] });
  assert.equal(row.pinned, true);
});

test('the merged entry takes the place of Capabilities when the menu placed only that one', () => {
  const row = mergedNavRow({ order: ['/', '---', '/kanban'], footer: ['/capabilities', '/terminal'] });
  assert.deepEqual(navLayoutOf(row), { order: ['/', '---', '/kanban'], footer: ['/plugins', '/terminal'] });
});

test('whoever had hidden Plugins and kept Capabilities keeps it where Capabilities was', () => {
  const row = mergedNavRow({ hidden: ['/plugins', '/dreams'], order: ['/capabilities', '/', '/plugins'], footer: [] });
  assert.deepEqual(navLayoutOf(row).order, ['/plugins', '/']);
  assert.deepEqual(hiddenOf(row), ['/dreams']);
});

test('the entry is hidden only if both were', () => {
  assert.deepEqual(hiddenOf(mergedNavRow({ hidden: ['/capabilities'] })), []);
  assert.deepEqual(hiddenOf(mergedNavRow({ hidden: ['/plugins'] })), []);
  assert.deepEqual(hiddenOf(mergedNavRow({ hidden: ['/capabilities', '/plugins'] })), ['/plugins']);
});

test('a row from before the foot of the menu keeps its shape', () => {
  const row = mergedNavRow({ order: ['/kanban', '/capabilities', '/'] });
  assert.deepEqual(navLayoutOf(row), { order: ['/kanban', '/plugins', '/'], footer: null });
});

test('hiding the merged entry afterwards is obeyed', () => {
  const written = setHidden(mergedNavRow({ order: ['/', '/plugins'] }), '/plugins', true);
  assert.deepEqual(hiddenOf(mergedNavRow(written)), ['/plugins']);
  assert.deepEqual(hiddenOf(mergedNavRow(setHidden(mergedNavRow(null), '/plugins', true))), ['/plugins']);
});
