/**
 * Every module of the daemon's catalog has its place on the modules screen,
 * and says why it does not run in the reader's words. The catalog and the
 * registry are read as text: the two packages stay independent at run time.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { installedPlugin } from '@/components/marketplace/marketplace-fixture';
import { setLocale } from './i18n';
import { GROUPED_MODULES, moduleGroupOf, moduleNote } from './module-groups';
import type { PluginPublic } from './plugin-gallery';

const source = (file: string): string => readFileSync(new URL(`../../../orchestrator/src/kernel/${file}`, import.meta.url), 'utf8');

const module_ = (name: string, patch: Partial<PluginPublic> = {}): PluginPublic => ({
  ...installedPlugin(`@timon/${name}`, '1.0.0'), source: 'bundled', tier: 'std', wanted: true, signed: null, label: null, ...patch,
});

test('every module of the catalog is filed in a group, and every filed one exists', () => {
  const ids = [...source('catalog.ts').matchAll(/\{ id: '([^']+)'/g)].map((match) => match[1]!);
  assert.ok(ids.length > 20, 'unreadable catalog: the shape of its entries changed');
  assert.deepEqual(ids.filter((id) => !GROUPED_MODULES.has(id)), [], 'modules filed nowhere: add them to lib/module-groups.ts');
  assert.deepEqual([...GROUPED_MODULES.keys()].filter((id) => !ids.includes(id)), [], 'filed modules the catalog no longer has');
});

test('a module the app does not know falls in the foundation', () => {
  assert.equal(moduleGroupOf('@timon/from-a-newer-daemon'), 'foundation');
  assert.equal(moduleGroupOf('@timon/kanban'), 'work');
});

test('why a module does not run, in words', () => {
  setLocale('en');
  const registry = source('registry.ts');
  assert.ok(registry.includes('`host capability unavailable: ${missing.join('), 'planEntries rewords a missing capability');
  assert.ok(registry.includes('`depends on ${off}, which is disabled`'), 'the cascade rewords a dependency');
  assert.ok(source('degradation.ts').includes('not found on this host: '), 'degradation rewords its warning');

  const note = (patch: Partial<PluginPublic>) => moduleNote(module_('git', patch), [module_('secrets-vault')]);
  const off = (reason: string) => note({ state: 'skipped', reason });
  assert.equal(off('host capability unavailable: git, containers'), 'Needs Git, a container engine on this machine.');
  assert.equal(off('depends on @timon/secrets-vault, which is disabled'), 'Turn on Secrets first.');
  assert.equal(off('disabled in timon.config.json'), null, 'the switch says it');
  assert.equal(off('off by default'), null);
  assert.equal(off('something new'), 'something new');
  assert.equal(note({ state: 'active', warning: 'git not found on this host: code tasks are refused' }), 'Part of it is off: Git is missing on this machine.');
  assert.equal(note({ state: 'active' }), null);
});
