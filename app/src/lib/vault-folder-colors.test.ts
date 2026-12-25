import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  UNLINKED_GROUP,
  VAULT_SLOT_HEX,
  assignFolderSlots,
  colorVaultNotes,
  folderColorOf,
} from './vault-folder-colors';

test('the palette is the one of the Brain disc stylesheet', () => {
  const css = readFileSync(join(import.meta.dirname, '../vendor/vault-graph/page.css'), 'utf8');
  for (let slot = 1; slot <= 12; slot++) {
    const values = [...css.matchAll(new RegExp(`--g${slot}:\\s*(#[0-9a-f]{6})`, 'g'))].map((m) => m[1]);
    // Light block, system-dark block, chosen-dark block.
    assert.deepEqual(values, [
      VAULT_SLOT_HEX.light[slot - 1],
      VAULT_SLOT_HEX.dark[slot - 1],
      VAULT_SLOT_HEX.dark[slot - 1],
    ], `--g${slot}`);
  }
});

test('folders take the slots in order: archives, pseudo folders, then numbered names', () => {
  const slots = assignFolderSlots(['10 - Ten', '2 - Two', 'alpha', '(vault root)', '_old', UNLINKED_GROUP]);
  assert.deepEqual([...slots], [
    ['_old', 10],
    [UNLINKED_GROUP, 0],
    ['(vault root)', 1],
    ['2 - Two', 2],
    ['10 - Ten', 3],
    ['alpha', 4],
  ]);
});

test('a pick changes its folder and no other one', () => {
  const names = ['a', 'b', 'c', '_z'];
  const automatic = assignFolderSlots(names);
  const picked = assignFolderSlots(names, { b: 'g9', _z: 'g1', c: 'g13', missing: 'g2' });
  assert.equal(picked.get('b'), 8);
  assert.equal(picked.get('_z'), 0);
  assert.equal(picked.get('a'), automatic.get('a'));
  assert.equal(picked.get('c'), automatic.get('c'), 'an unknown slot is ignored');
});

test('the thirteenth folder starts the palette over', () => {
  const names = Array.from({ length: 14 }, (_, i) => `f${i + 1}`);
  const slots = assignFolderSlots(names);
  assert.equal(slots.get('f12'), 11);
  assert.equal(slots.get('f13'), 0);
  assert.equal(slots.get('f14'), 1);
});

test('graph notes take the group the disc gives them', () => {
  const graph = [
    { id: 'wiki\\projects\\timon\\plan', folder: 'wiki', degree: 1 },
    { id: 'Journal/day', folder: 'Journal', degree: 1 },
    { id: 'Journal/alone', folder: 'Journal', degree: 0 },
    { id: 'Journal/README', folder: 'Journal', degree: 1 },
    { id: 'templates/daily', folder: 'templates', degree: 0 },
  ];
  const disc = [
    { id: 'wiki/projects/timon/plan.md', folder: 'timon', deg: 1 },
    { id: 'Journal/day.md', folder: 'Journal', deg: 1 },
    { id: 'Journal/alone.md', folder: 'Journal', deg: 0 },
  ];
  const coloring = colorVaultNotes(graph, disc, { timon: 'g8' });
  assert.equal(coloring.groupOfNote.get('wiki\\projects\\timon\\plan'), 'timon');
  assert.equal(coloring.groupOfNote.get('Journal/day'), 'Journal');
  assert.equal(coloring.groupOfNote.get('Journal/alone'), UNLINKED_GROUP);
  assert.equal(coloring.groupOfNote.get('Journal/README'), 'Journal');
  assert.equal(coloring.groupOfNote.has('templates/daily'), false);
  assert.deepEqual([...coloring.slots.keys()], [UNLINKED_GROUP, 'Journal', 'timon']);
  assert.equal(folderColorOf(coloring, 'wiki\\projects\\timon\\plan', 'dark'), VAULT_SLOT_HEX.dark[7]);
  assert.equal(folderColorOf(coloring, 'templates/daily', 'light'), VAULT_SLOT_HEX.light[10]);
});

test('without the disc, the graph folders are grouped by the same rule', () => {
  const coloring = colorVaultNotes([
    { id: 'root', folder: '', degree: 2 },
    { id: 'A/one', folder: 'A', degree: 1 },
  ], null);
  assert.deepEqual([...coloring.slots.keys()], ['(vault root)', 'A']);
  assert.equal(coloring.groupOfNote.get('root'), '(vault root)');
});
