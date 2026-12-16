/**
 * A provider whose CLI has no judge of its own leaves `auto` out of
 * `PermissionStrategy.supportedModes` (decision of 05/12/2026). Its agents must
 * not fall to read-only for it: a seeded agent gets `acceptEdits`, an existing
 * one stored in `auto` runs and reads `acceptEdits`, and the mission selector
 * offers the rungs the provider really has.
 *
 * A real plugin context registers the provider; the catalogue, the seed, the
 * agent listing and the mission state are asked what they answer for it.
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import type { NativeProviderDefinition } from './backends/engine/definition.js';
import type { NormalizedEvent } from './backends/types.js';

const { readManifest } = await import('./plugins/manifest.js');
const { createPluginContext, daemonHost } = await import('./plugins/context.js');
const { config, setConfig } = await import('./config/load.js');
const { TimonConfigSchema } = await import('./config/schema.js');
const registry = await import('./backends/registry.js');
const { providerRuntime } = await import('./backends/provider-runtime.js');
const { defaultPermissionModeFor, resolvedPermissionModeFor, supportedPermissionModesOf } = await import('./backends/catalog.js');
const { ensureProjectAgent } = await import('./agent-seed.js');
const { getAgent, listAgents, upsertAgent } = await import('./agent.js');
const { agentConfig } = await import('./paths.js');
const { dbApi } = await import('./db.js');
const { missionPermissionState } = await import('./mission-permission-mode.js');

const { mountOfficialProviders } = await import('../tests/helpers/official-providers.js');
await mountOfficialProviders();

const NO_JUDGE = ['plan', 'default', 'acceptEdits', 'bypassPermissions'] as const;

function definition(id: string, model: 'sandbox' | 'mcp-bridge', supportedModes: readonly string[]): NativeProviderDefinition {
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
    permission: { model, supportedModes } as NativeProviderDefinition['permission'],
    limits: { reporting: 'textual' },
    mcp: { timon: true },
    declares: { binary: { names: ['acme-agent'] } },
  };
}

// The policy an operator who authorized the stand-in binary would have.
setConfig(TimonConfigSchema.parse({ ...config(), pluginPolicy: { ...config().pluginPolicy, exec: { allow: ['acme-agent'] } } }));
{
  const res = readManifest({ timon: {
    id: 'acme-plugin-nojudge', apiVersion: 12, kind: 'provider', permissions: ['backends:register'],
    provider: { binaries: [{ name: 'acme-agent' }], credentialDirs: [] },
  } });
  if (!res.ok) throw new Error(res.message);
  const ctx = createPluginContext(new Context(), { manifest: res.manifest, version: '1.0.0' }, daemonHost());
  ctx.provider.registerProvider(definition('acme-nojudge', 'sandbox', NO_JUDGE));
  ctx.provider.registerProvider(definition('acme-judge', 'sandbox', ['plan', 'auto', 'bypassPermissions']));
  ctx.provider.registerProvider(definition('acme-readonly', 'sandbox', ['plan', 'bypassPermissions']));
  for (const id of ['acme-nojudge', 'acme-judge', 'acme-readonly']) {
    registry.registerProfile('acme-plugin-nojudge', { id, dialect: id, label: id, models: [], defaultModel: null });
  }
}

const relaxed = { relaxed: true, ceiling: null } as const;
const cwd = mkdtempSync(join(tmpdir(), 'timon-nojudge-project-'));

test('the catalogue: auto left out runs in acceptEdits, never in plan', () => {
  assert.deepEqual(supportedPermissionModesOf('acme-nojudge'), [...NO_JUDGE]);
  assert.equal(resolvedPermissionModeFor('acme-nojudge', 'auto'), 'acceptEdits');
  assert.equal(resolvedPermissionModeFor('acme-nojudge', 'workspace-write'), 'acceptEdits');
  assert.equal(resolvedPermissionModeFor('acme-nojudge', 'dontAsk'), 'plan');
  assert.equal(resolvedPermissionModeFor('acme-judge', 'auto'), 'auto');
  // Without acceptEdits either, the fail-closed fallback stands.
  assert.equal(resolvedPermissionModeFor('acme-readonly', 'auto'), 'plan');
});

test('the default an agent created by the daemon gets: auto behind a judge, acceptEdits without one', () => {
  assert.equal(defaultPermissionModeFor('acme-nojudge'), 'acceptEdits');
  assert.equal(defaultPermissionModeFor('acme-judge'), 'auto');
  // claude lists nothing: it honours every mode, its own auto among them.
  assert.equal(defaultPermissionModeFor('claude'), 'auto');
  assert.equal(defaultPermissionModeFor(null), 'auto');
});

test('seed: a project agent seeded on a provider without a judge works in acceptEdits', () => {
  assert.equal(ensureProjectAgent('nojudge.coder', { slug: 'nojudge', role: 'coder', cwd, backend: 'acme-nojudge' }), true);
  assert.equal(getAgent('nojudge.coder')?.permission_mode, 'acceptEdits');
  assert.equal(ensureProjectAgent('judge.coder', { slug: 'judge', role: 'coder', cwd, backend: 'acme-judge' }), true);
  assert.equal(getAgent('judge.coder')?.permission_mode, 'auto');
  assert.equal(ensureProjectAgent('claude.reviewer', { slug: 'claudep', role: 'reviewer', cwd, backend: 'claude' }), true);
  assert.equal(getAgent('claude.reviewer')?.permission_mode, 'auto');
  // The project role's own mode still wins over the default.
  assert.equal(ensureProjectAgent('nojudge.reviewer', { slug: 'nojudge', role: 'reviewer', cwd, backend: 'acme-nojudge', permissionMode: 'plan' }), true);
  assert.equal(getAgent('nojudge.reviewer')?.permission_mode, 'plan');
});

test('an existing agent in auto on a provider without a judge reads and runs acceptEdits, its choice kept as written', () => {
  upsertAgent({ name: 'legacy.auto', system_prompt: 'x', config: { cwd, backend: 'acme-nojudge', permission_mode: 'auto' } });
  const one = getAgent('legacy.auto');
  assert.equal(one?.permission_mode, 'auto');
  assert.equal(one?.effective_permission_mode, 'acceptEdits');
  const listed = listAgents().find((a) => a.name === 'legacy.auto');
  assert.equal(listed?.effective_permission_mode, 'acceptEdits');
  // Nothing rewrote the config: back on a backend with a judge, auto is whole again.
  assert.equal(JSON.parse(readFileSync(agentConfig('legacy.auto'), 'utf8')).permission_mode, 'auto');
  upsertAgent({ name: 'legacy.auto', system_prompt: 'x', config: { cwd, backend: 'acme-judge', permission_mode: 'auto' } });
  assert.equal(getAgent('legacy.auto')?.effective_permission_mode, 'auto');
  // A backend that honours every mode reports the mode as stored.
  upsertAgent({ name: 'legacy.claude', system_prompt: 'x', config: { cwd, backend: 'claude', permission_mode: 'auto' } });
  assert.equal(getAgent('legacy.claude')?.effective_permission_mode, 'auto');
  assert.equal(listAgents().find((a) => a.name === 'legacy.claude')?.effective_permission_mode, 'auto');
});

test('mission: an auto from the agent or from a task override reads acceptEdits, and the selector offers acceptEdits for the workspace rung', () => {
  upsertAgent({ name: 'mission.nojudge', system_prompt: 'x', config: { cwd, backend: 'acme-nojudge', permission_mode: 'auto' } });
  dbApi.createMission('m-nojudge-agent', 'mission.nojudge', 'code');
  const fromAgent = missionPermissionState('m-nojudge-agent', relaxed);
  assert.equal(fromAgent?.configured, 'auto');
  assert.equal(fromAgent?.mode, 'acceptEdits');
  assert.deepEqual(fromAgent?.choices, ['plan', 'acceptEdits', 'bypassPermissions']);
  // The dispatcher writes a task's `permission_mode_override` on its mission.
  upsertAgent({ name: 'mission.plain', system_prompt: 'x', config: { cwd, backend: 'acme-nojudge', permission_mode: 'default' } });
  dbApi.createMission('m-nojudge-task', 'mission.plain', 'code');
  dbApi.setMissionPermissionModeOverride('m-nojudge-task', 'auto');
  const fromTask = missionPermissionState('m-nojudge-task', relaxed);
  assert.equal(fromTask?.source, 'mission');
  assert.equal(fromTask?.mode, 'acceptEdits');
  // A sandbox's plain `default` runs its workspace level, named as the provider names it.
  dbApi.setMissionPermissionModeOverride('m-nojudge-task', 'default');
  assert.equal(missionPermissionState('m-nojudge-task', relaxed)?.mode, 'acceptEdits');
  // With a judge, the rung is still auto.
  upsertAgent({ name: 'mission.judge', system_prompt: 'x', config: { cwd, backend: 'acme-judge', permission_mode: 'auto' } });
  dbApi.createMission('m-judge', 'mission.judge', 'code');
  const judged = missionPermissionState('m-judge', relaxed);
  assert.equal(judged?.mode, 'auto');
  assert.deepEqual(judged?.choices, ['plan', 'auto', 'bypassPermissions']);
  // Neither auto nor acceptEdits: the rung collapses into plan, listed once.
  upsertAgent({ name: 'mission.readonly', system_prompt: 'x', config: { cwd, backend: 'acme-readonly', permission_mode: 'auto' } });
  dbApi.createMission('m-readonly', 'mission.readonly', 'code');
  assert.deepEqual(missionPermissionState('m-readonly', relaxed)?.choices, ['plan', 'bypassPermissions']);
});
