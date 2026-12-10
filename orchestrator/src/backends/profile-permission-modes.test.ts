/**
 * A profile can declare the only permission modes it honours
 * (`BackendProfile.supportedPermissionModes`), for a model that cannot run every
 * mode its dialect offers: Kimi and Z.ai ride on the claude CLI, whose `auto`
 * needs a Claude model. The catalogue reads the profile's list before the
 * dialect's and never lets it widen the dialect's; a profile without one is
 * unchanged. Contract validated on 05/12/2026.
 */
import '../test-home.js';
import '../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import type { NativeProviderDefinition } from './engine/definition.js';
import type { NormalizedEvent } from './types.js';

const { readManifest } = await import('../plugins/manifest.js');
const { createPluginContext, daemonHost } = await import('../plugins/context.js');
const { config, setConfig } = await import('../config/load.js');
const { TimonConfigSchema } = await import('../config/schema.js');
const registry = await import('./registry.js');
const { providerRuntime } = await import('./provider-runtime.js');
const { catalogBackend, defaultPermissionModeFor, resolvedPermissionModeFor, supportedPermissionModesOf } = await import('./catalog.js');

const { mountOfficialProviders } = await import('../../tests/helpers/official-providers.js');
await mountOfficialProviders();

const NO_AUTO = ['plan', 'default', 'acceptEdits', 'dontAsk', 'bypassPermissions'] as const;

function definition(id: string, supportedModes?: readonly string[]): NativeProviderDefinition {
  return {
    id,
    transport: { kind: 'process-per-turn' },
    codec: {
      kind: 'lines',
      parseLine: (line: string): NormalizedEvent[] => {
        const row = providerRuntime.jsonLines.parseJsonObjectLine(line);
        return row?.type === 'init' ? [providerRuntime.events.systemInitEvent({ sessionId: String(row.session) })] : [];
      },
      extractSessionId: providerRuntime.events.extractInitSessionId,
      writeUserInput: () => { /* a new launch carries the next turn */ },
    },
    launch: async (spawn, profile) => ({ cmd: profile.cmd, args: [spawn.message], cwd: spawn.cfg.cwd, initialStdin: null }),
    session: { store: 'per-mission', resumable: false },
    permission: { model: 'sandbox', ...(supportedModes ? { supportedModes } : {}) } as NativeProviderDefinition['permission'],
    limits: { reporting: 'textual' },
    mcp: { timon: true },
    declares: { binary: { names: ['acme-modes'] } },
  };
}

setConfig(TimonConfigSchema.parse({ ...config(), pluginPolicy: { ...config().pluginPolicy, exec: { allow: ['acme-modes'] } } }));
const OWNER = 'acme-plugin-modes';
{
  const res = readManifest({ timon: {
    id: OWNER, apiVersion: 12, kind: 'provider', permissions: ['backends:register'],
    provider: { binaries: [{ name: 'acme-modes' }], credentialDirs: [] },
  } });
  if (!res.ok) throw new Error(res.message);
  const ctx = createPluginContext(new Context(), { manifest: res.manifest, version: '1.0.0' }, daemonHost());
  // A dialect that honours every mode, as claude does, and one with a list of its own.
  ctx.provider.registerProvider(definition('acme-every'));
  ctx.provider.registerProvider(definition('acme-listed', ['plan', 'default', 'auto', 'bypassPermissions']));
}
const base = (id: string, dialect: string) => ({ id, dialect, label: id, models: [], defaultModel: null });
registry.registerProfile(OWNER, base('acme-every', 'acme-every'));
registry.registerProfile(OWNER, { ...base('acme-every-noauto', 'acme-every'), supportedPermissionModes: NO_AUTO });
registry.registerProfile(OWNER, base('acme-listed', 'acme-listed'));
registry.registerProfile(OWNER, { ...base('acme-listed-narrow', 'acme-listed'), supportedPermissionModes: ['plan', 'default', 'acceptEdits', 'dontAsk'] });
registry.registerProfile(OWNER, { ...base('acme-off', 'acme-every'), disabled: true, supportedPermissionModes: NO_AUTO });

test('the profile\'s list comes before the dialect\'s', () => {
  assert.deepEqual(supportedPermissionModesOf('acme-every-noauto'), [...NO_AUTO]);
  assert.deepEqual(catalogBackend('acme-every-noauto')?.supportedPermissionModes, [...NO_AUTO], 'the screens read the same list');
  assert.equal(resolvedPermissionModeFor('acme-every-noauto', 'auto'), 'acceptEdits');
  assert.equal(resolvedPermissionModeFor('acme-every-noauto', null), 'acceptEdits', 'an unset mode runs as auto would');
  assert.equal(resolvedPermissionModeFor('acme-every-noauto', 'dontAsk'), 'dontAsk');
  assert.equal(defaultPermissionModeFor('acme-every-noauto'), 'acceptEdits');
});

test('a profile without a list keeps its dialect\'s, or every mode', () => {
  assert.equal(supportedPermissionModesOf('acme-every'), undefined);
  assert.equal(catalogBackend('acme-every')?.supportedPermissionModes, undefined);
  assert.equal(resolvedPermissionModeFor('acme-every', 'auto'), 'auto');
  assert.equal(defaultPermissionModeFor('acme-every'), 'auto');
  assert.deepEqual(supportedPermissionModesOf('acme-listed'), ['plan', 'default', 'auto', 'bypassPermissions']);
});

test('a profile narrows its dialect\'s list, never widens it', () => {
  // acceptEdits and dontAsk are not the dialect's to run: they stay out.
  assert.deepEqual(supportedPermissionModesOf('acme-listed-narrow'), ['plan', 'default']);
  assert.equal(resolvedPermissionModeFor('acme-listed-narrow', 'auto'), 'plan');
  assert.equal(resolvedPermissionModeFor('acme-listed-narrow', 'bypassPermissions'), 'plan');
});

test('an inactive profile is judged by its own list too', () => {
  assert.equal(catalogBackend('acme-off'), undefined);
  assert.deepEqual(supportedPermissionModesOf('acme-off'), [...NO_AUTO]);
  assert.equal(resolvedPermissionModeFor('acme-off', 'auto'), 'acceptEdits');
});

test('Kimi and Z.ai, on the claude CLI, offer no Auto; claude itself keeps every mode', () => {
  for (const id of ['kimi', 'zai']) {
    const modes = supportedPermissionModesOf(id);
    assert.ok(modes, `${id} declares its modes`);
    assert.ok(!modes.includes('auto'), `${id} offers auto`);
    assert.equal(resolvedPermissionModeFor(id, 'auto'), 'acceptEdits');
    assert.equal(resolvedPermissionModeFor(id, undefined), 'acceptEdits');
    assert.equal(resolvedPermissionModeFor(id, 'bypassPermissions'), 'bypassPermissions');
    assert.equal(defaultPermissionModeFor(id), 'acceptEdits');
  }
  assert.equal(supportedPermissionModesOf('claude'), undefined);
  assert.equal(resolvedPermissionModeFor('claude', 'auto'), 'auto');
});

test('a list a typo got into is refused at registration, named', () => {
  const bad = (modes: unknown) => () => registry.registerProfile(OWNER, { ...base('acme-bad', 'acme-every'), supportedPermissionModes: modes as never });
  assert.throws(bad([]), /`supportedPermissionModes` must be a non-empty list/);
  assert.throws(bad('plan'), /must be a non-empty list/);
  assert.throws(bad(['plan', 'acceptEdit']), /names unknown modes "acceptEdit"/);
  assert.throws(bad(['plan', 'plan']), /lists a mode twice/);
  assert.throws(bad(['default', 'acceptEdits']), /must include 'plan'/);
  assert.equal(registry.installedProfiles().some((p) => p.id === 'acme-bad'), false);
});
