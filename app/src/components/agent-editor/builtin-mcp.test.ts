/**
 * The built-in MCP servers the agent editor lists: the product's own always,
 * the code index only while its module runs, never on a guess.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Capabilities, ModuleState } from '@/lib/capabilities';
import { builtinMcpServers } from './builtin-mcp';

function caps(modules: Array<Pick<ModuleState, 'id' | 'active'>>): Capabilities {
  return {
    edition: 'free', profile: 'default', capabilities: [], kernel: true, developer: { unsignedPlugins: false },
    ui: { hidden: [], home: '/' },
    modules: modules.map((m) => ({ ...m, tier: 'dev' as const, reason: null, missing: [] })),
  };
}

const keys = (c: Capabilities | null) => builtinMcpServers(c).map((s) => s.key);
const PRODUCT = ['timon', 'timon_ask', 'timon-browser'];

test('the code index is listed only while its module runs', () => {
  assert.deepEqual(keys(caps([{ id: '@timon/grepai', active: true }])), [...PRODUCT, 'grepai']);
  assert.deepEqual(keys(caps([{ id: '@timon/grepai', active: false }])), PRODUCT);
  assert.deepEqual(keys(caps([])), PRODUCT);
});

test('capabilities not read yet: the product\'s servers show, the code index waits', () => {
  assert.deepEqual(keys(null), PRODUCT);
});

test('capabilities without modules (an older daemon): the code index is absent, nothing throws', () => {
  const older: Partial<Capabilities> = caps([]);
  delete older.modules;
  assert.deepEqual(keys(older as Capabilities), PRODUCT);
});
