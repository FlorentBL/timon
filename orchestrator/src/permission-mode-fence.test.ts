/**
 * A provider whose judge lives in its CLI's own sandbox declares the modes it
 * loses when Timon's fence turns that sandbox off
 * (`PermissionStrategy.unfencedOnlyModes`). Where the fence applies, the
 * catalogue leaves them out and names why, the resolution runs them as the
 * list says (`auto` → `acceptEdits`), and nothing changes where it does not.
 *
 * A real plugin context registers the provider; the fence's answer is a
 * stand-in (`setMissionFenceProbeForTest`): what a real fence does is
 * `resources-fence.test.ts`'s business.
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { Context } from '@deepseek-ai/cordis';
import type { NativeProviderDefinition } from './backends/engine/definition.js';
import type { NormalizedEvent } from './backends/types.js';
import type { HostFence } from './host/types.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const BIN = mkdtempSync(join(tmpdir(), 'timon-fenced-bin-'));
writeFileSync(join(BIN, 'acme-agent'), '', { mode: 0o755 });
process.env.PATH = `${BIN}${delimiter}${process.env.PATH ?? ''}`;
process.on('exit', () => rmSync(BIN, { recursive: true, force: true }));

const { readManifest } = await import('./plugins/manifest.js');
const { createPluginContext, daemonHost } = await import('./plugins/context.js');
const { config, setConfig } = await import('./config/load.js');
const { TimonConfigSchema } = await import('./config/schema.js');
const registry = await import('./backends/registry.js');
const { providerRuntime } = await import('./backends/provider-runtime.js');
const catalog = await import('./backends/catalog.js');
const { catalogBackend, defaultPermissionModeFor, resolvedPermissionModeFor, setMissionFenceProbeForTest, supportedPermissionModesOf } = catalog;
const { getAgent, spawnAgent, upsertAgent } = await import('./agent.js');
const { getHost } = await import('./host/index.js');
const { agentConfig } = await import('./paths.js');
const { dbApi } = await import('./db.js');
const { missionPermissionState } = await import('./mission-permission-mode.js');

const { mountOfficialProviders } = await import('../tests/helpers/official-providers.js');
await mountOfficialProviders();

const ALL = ['plan', 'default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions'] as const;

function definition(id: string, permission: Partial<NativeProviderDefinition['permission']>): NativeProviderDefinition {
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
    launch: async (spawn, profile) => ({ cmd: profile.cmd, args: ['--mode', String(spawn.cfg.permission_mode), '--sandbox', 'on'], cwd: spawn.cfg.cwd, initialStdin: null }),
    session: { store: 'per-mission', resumable: false },
    permission: { model: 'sandbox', nestedSandbox: { offArgs: ['--no-sandbox'] }, ...permission } as NativeProviderDefinition['permission'],
    limits: { reporting: 'textual' },
    mcp: { timon: true },
    declares: { binary: { names: ['acme-agent'] } },
  };
}

setConfig(TimonConfigSchema.parse({
  ...config(),
  pluginPolicy: { ...config().pluginPolicy, exec: { allow: ['acme-agent'] } },
  host: { ...config().host, isolation: { ...config().host.isolation, filesystem: 'auto' } },
}));
{
  const res = readManifest({ timon: {
    id: 'acme-plugin-fenced', apiVersion: 12, kind: 'provider', permissions: ['backends:register'],
    provider: { binaries: [{ name: 'acme-agent' }], credentialDirs: [] },
  } });
  if (!res.ok) throw new Error(res.message);
  const ctx = createPluginContext(new Context(), { manifest: res.manifest, version: '1.0.0' }, daemonHost());
  // Codex's shape: every mode, Auto's judge inside the CLI's sandbox.
  ctx.provider.registerProvider(definition('acme-fenced', { supportedModes: ALL, unfencedOnlyModes: ['auto'] }));
  // No list of its own: every mode, minus the one the fence takes.
  ctx.provider.registerProvider(definition('acme-fenced-open', { unfencedOnlyModes: ['auto'] }));
  // Declares nothing: the fence changes none of its modes.
  ctx.provider.registerProvider(definition('acme-plain', { supportedModes: ALL }));
  for (const id of ['acme-fenced', 'acme-fenced-open', 'acme-plain']) {
    registry.registerProfile('acme-plugin-fenced', { id, dialect: id, label: id, models: [], defaultModel: null });
  }
  // A profile that already narrowed `auto` away loses nothing more to the fence.
  registry.registerProfile('acme-plugin-fenced', {
    id: 'acme-fenced-narrow', dialect: 'acme-fenced', label: 'narrow', models: [], defaultModel: null,
    supportedPermissionModes: ['plan', 'default', 'acceptEdits', 'bypassPermissions'],
  });
}

const relaxed = { relaxed: true, ceiling: null } as const;
const cwd = mkdtempSync(join(tmpdir(), 'timon-fenced-project-'));
const WITHOUT_AUTO = ALL.filter((mode) => mode !== 'auto');

afterEach(() => setMissionFenceProbeForTest(null));

test('unfenced, every declared mode is offered and auto runs as auto', () => {
  setMissionFenceProbeForTest(() => false);
  assert.deepEqual(supportedPermissionModesOf('acme-fenced'), [...ALL]);
  assert.equal(supportedPermissionModesOf('acme-fenced-open'), undefined);
  assert.equal(resolvedPermissionModeFor('acme-fenced', 'auto'), 'auto');
  assert.equal(resolvedPermissionModeFor('acme-fenced', null), 'auto');
  const entry = catalogBackend('acme-fenced');
  assert.deepEqual(entry?.supportedPermissionModes, [...ALL]);
  assert.equal(entry?.modeUnavailable, undefined);
});

test('fenced, the catalogue leaves auto out, names why, and auto runs as acceptEdits', () => {
  setMissionFenceProbeForTest(() => true);
  assert.deepEqual(supportedPermissionModesOf('acme-fenced'), WITHOUT_AUTO);
  assert.deepEqual(supportedPermissionModesOf('acme-fenced-open'), WITHOUT_AUTO);
  assert.equal(resolvedPermissionModeFor('acme-fenced', 'auto'), 'acceptEdits');
  assert.equal(resolvedPermissionModeFor('acme-fenced', 'workspace-write'), 'acceptEdits');
  assert.equal(resolvedPermissionModeFor('acme-fenced', null), 'acceptEdits', 'an unset mode is the product default, auto');
  assert.equal(resolvedPermissionModeFor('acme-fenced', 'bypassPermissions'), 'bypassPermissions');
  const entry = catalogBackend('acme-fenced');
  assert.deepEqual(entry?.supportedPermissionModes, WITHOUT_AUTO);
  assert.deepEqual(entry?.modeUnavailable, { auto: 'fenced' });
  assert.deepEqual(catalogBackend('acme-fenced-open')?.modeUnavailable, { auto: 'fenced' });
  // A launch that already has its answer is not overruled by the machine's.
  assert.equal(resolvedPermissionModeFor('acme-fenced', 'auto', false), 'auto');
  setMissionFenceProbeForTest(() => false);
  assert.equal(resolvedPermissionModeFor('acme-fenced', 'auto', true), 'acceptEdits');
});

test('a provider that declares nothing, or a profile that already left auto out, shows no fence reason', () => {
  setMissionFenceProbeForTest(() => true);
  assert.deepEqual(supportedPermissionModesOf('acme-plain'), [...ALL]);
  assert.equal(catalogBackend('acme-plain')?.modeUnavailable, undefined);
  assert.equal(resolvedPermissionModeFor('acme-plain', 'auto'), 'auto');
  assert.deepEqual(supportedPermissionModesOf('acme-fenced-narrow'), ['plan', 'default', 'acceptEdits', 'bypassPermissions']);
  assert.equal(catalogBackend('acme-fenced-narrow')?.modeUnavailable, undefined);
  // claude declares no list: untouched.
  assert.equal(resolvedPermissionModeFor('claude', 'auto'), 'auto');
});

test('the fence is probed once for a burst of reads, and only for a provider that declares such modes', () => {
  let probes = 0;
  setMissionFenceProbeForTest(() => { probes += 1; return true; });
  supportedPermissionModesOf('acme-plain');
  resolvedPermissionModeFor('claude', 'auto');
  assert.equal(probes, 0);
  for (let i = 0; i < 5; i += 1) resolvedPermissionModeFor('acme-fenced', 'auto');
  catalogBackend('acme-fenced');
  assert.equal(probes, 1);
  // The answer a launch got replaces the kept one.
  catalog.noteMissionFenceAnswer(false);
  assert.equal(resolvedPermissionModeFor('acme-fenced', 'auto'), 'auto');
  assert.equal(probes, 1);
});

test('an agent stored in auto keeps it, reads acceptEdits while fenced, and an agent the daemon creates still starts in auto', () => {
  setMissionFenceProbeForTest(() => true);
  assert.equal(defaultPermissionModeFor('acme-fenced'), 'auto');
  upsertAgent({ name: 'fenced.auto', system_prompt: 'x', config: { cwd, backend: 'acme-fenced', permission_mode: 'auto' } });
  assert.equal(getAgent('fenced.auto')?.permission_mode, 'auto');
  assert.equal(getAgent('fenced.auto')?.effective_permission_mode, 'acceptEdits');
  assert.equal(JSON.parse(readFileSync(agentConfig('fenced.auto'), 'utf8')).permission_mode, 'auto');
  setMissionFenceProbeForTest(() => false);
  assert.equal(getAgent('fenced.auto')?.effective_permission_mode, 'auto');
});

test('the mission selector offers acceptEdits for the workspace rung while fenced, auto otherwise', () => {
  upsertAgent({ name: 'fenced.mission', system_prompt: 'x', config: { cwd, backend: 'acme-fenced', permission_mode: 'auto' } });
  dbApi.createMission('m-fenced', 'fenced.mission', 'code');
  setMissionFenceProbeForTest(() => true);
  const fenced = missionPermissionState('m-fenced', relaxed);
  assert.equal(fenced?.configured, 'auto');
  assert.equal(fenced?.mode, 'acceptEdits');
  assert.equal(fenced?.choices.includes('auto'), false);
  assert.ok(fenced?.choices.includes('acceptEdits'));
  setMissionFenceProbeForTest(() => false);
  const open = missionPermissionState('m-fenced', relaxed);
  assert.equal(open?.mode, 'auto');
  assert.ok(open?.choices.includes('auto'));
});

type FakeChild = EventEmitter & { stdin: PassThrough; stdout: PassThrough; stderr: PassThrough };

/** Launches `agent` with the host's fence replaced by one that is `ready` or not; the CLI is a stand-in process. */
async function launchWith(agent: string, ready: boolean): Promise<{ args: string[]; missionId: string }> {
  const host = getHost();
  const original = { spawn: host.spawn, fence: host.fence };
  const fence: HostFence = {
    mechanism: 'landlock',
    probe: () => (ready ? { available: true, abi: 6 } : { available: false, reason: 'kernel without Landlock', abi: 0 }),
    wrap: (_policy, cmd, args, policyFile) => ({ cmd: '/opt/timon/timon-fence', args: ['--policy', policyFile, '--', cmd, ...args] }),
    witness: async () => ({ ran: true, status: 0, stderr: '' }),
  };
  const child: FakeChild = Object.assign(new EventEmitter(), {
    pid: 4321, stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), killed: false,
    kill() { return true; },
  });
  let args: string[] = [];
  host.fence = fence;
  host.spawn = ((_cmd: string, spawned: string[]) => {
    args = spawned;
    return child as unknown as ChildProcessWithoutNullStreams;
  }) as typeof host.spawn;
  try {
    const missionId = await spawnAgent(agent, 'ping');
    return { args, missionId };
  } finally {
    host.spawn = original.spawn;
    host.fence = original.fence;
    child.emit('exit', 0, null);
    child.emit('close', 0, null);
  }
}

/** The mode the provider's `launch` was handed, as the stand-in writes it in the arguments. */
function launchedMode(args: readonly string[]): string | undefined {
  return args[args.indexOf('--mode') + 1];
}

test('a launch resolves the mode on its own fence answer, and the mission shows the mode the CLI runs', async () => {
  upsertAgent({ name: 'fenced.launch', system_prompt: 'x', config: { cwd, backend: 'acme-fenced', permission_mode: 'auto', skills: [], memory_scope: 'NONE' } });
  // The screens' kept answer says "no fence": the launch asks the host itself, and wins.
  setMissionFenceProbeForTest(() => false);
  const fenced = await launchWith('fenced.launch', true);
  assert.equal(launchedMode(fenced.args), 'acceptEdits', 'fenced: auto runs in acceptEdits');
  assert.ok(fenced.args.includes('--no-sandbox'), 'and the fence turned the CLI\'s own sandbox off');
  const shown = missionPermissionState(fenced.missionId, relaxed);
  assert.equal(shown?.configured, 'auto');
  assert.equal(shown?.mode, launchedMode(fenced.args), 'the mode shown is the mode launched');
  assert.equal(getAgent('fenced.launch')?.effective_permission_mode, 'acceptEdits');

  setMissionFenceProbeForTest(() => true);
  const open = await launchWith('fenced.launch', false);
  assert.equal(launchedMode(open.args), 'auto', 'unfenced: the CLI\'s own judge runs');
  assert.equal(open.args.includes('--no-sandbox'), false);
  assert.equal(missionPermissionState(open.missionId, relaxed)?.mode, 'auto');
  assert.equal(getAgent('fenced.launch')?.effective_permission_mode, 'auto');
});
