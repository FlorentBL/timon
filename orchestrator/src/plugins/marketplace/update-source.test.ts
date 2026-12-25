/**
 * The gallery's "update available" badge (CDC F-UPD-1): `GET /api/plugins`
 * and `plugins_changed` carry it on the card of a plugin with an update, and
 * on no other; without the marketplace module, no card carries one.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { PLUGIN_API_VERSION, readManifest } = await import('../manifest.js');
const { publicPlugins } = await import('../runtime.js');
const { pluginUpdates, setPluginUpdateSource } = await import('./update-source.js');
type PluginLoader = import('../loader.js').PluginLoader;
type PluginStatus = import('../loader.js').PluginStatus;

function status(id: string): PluginStatus {
  const res = readManifest({ name: `@acme/${id}`, version: '1.0.0', timon: { id, apiVersion: PLUGIN_API_VERSION, kind: ['behavior'] } });
  assert.ok(res.ok);
  return {
    id, pkg: `@acme/${id}`, dir: '/nowhere', version: '1.0.0', state: 'active', reason: null, error: null,
    manifest: res.manifest, client: false, signed: true, signature: null,
  };
}

const loader = { list: () => [status('acme-notes'), status('acme-board')], bundles: { get: () => null } } as unknown as PluginLoader;

test('only the plugin with an update carries the badge, and only while a source is set', () => {
  assert.equal(publicPlugins(loader).some((plugin) => 'update' in plugin), false);
  setPluginUpdateSource(() => new Map([['acme-notes', { version: '1.1.0', channel: 'stable', consent: 'none' }]]));
  try {
    const cards = new Map(publicPlugins(loader).map((plugin) => [plugin.id, plugin]));
    assert.deepEqual(cards.get('acme-notes')?.update, { version: '1.1.0', channel: 'stable', consent: 'none' });
    assert.equal('update' in (cards.get('acme-board') ?? {}), false);
  } finally {
    setPluginUpdateSource(null);
  }
  assert.equal(pluginUpdates().size, 0);
});

test('a failing source leaves the gallery without badges, never without cards', () => {
  setPluginUpdateSource(() => { throw new Error('boom'); });
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    assert.equal(publicPlugins(loader).length, 2);
  } finally {
    console.warn = warn;
    setPluginUpdateSource(null);
  }
});
