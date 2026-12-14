/**
 * The session modes of an agent installed from the registry: the spec the service builds for it
 * (`registryAgentSpec`), opened through the real ACP runtime over in-memory pipes. Mistral Vibe
 * announces its approval policies as session modes; the agent's permission mode picks one of them.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { InstalledAgent } from './store.js';

const { registryAgentSpec, registrySupportedModes } = await import('./service.js');
const { defineProvider } = await import('../../backends/acp/provider.js');
const { createAcpReplayPeer } = await import('../../../../packages/provider-testing/src/acp-checks.js');
type Step = import('../../../../packages/provider-testing/src/acp-checks.js').AcpScriptStep;

const services = {
  mcp: async () => ({ servers: [] }),
  binary: { converse: async () => { throw new Error('no model probe in this test'); } },
} as unknown as Parameters<typeof defineProvider>[0];

function installed(id: string): InstalledAgent {
  return {
    id, name: id, version: '1.0.0', target: 'linux-x86_64', integrity: 'sha256',
    archiveSha256: 'a'.repeat(64), treeSha256: 'b'.repeat(64), cmd: 'bin/agent', args: [], installedAt: 0,
  };
}

const VIBE_MODE_IDS = ['ask', 'accept-edits', 'smart-approve', 'auto-approve'];
const available = VIBE_MODE_IDS.map((id) => ({ id, name: id }));
/** What Vibe's `session/new` announces: the same modes as `modes` and as a `mode` config option. */
const VIBE_SESSION = {
  sessionId: 's-1',
  modes: { currentModeId: 'accept-edits', availableModes: available },
  configOptions: [{
    id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'accept-edits',
    options: available.map(({ id, name }) => ({ value: id, name })),
  }],
};

/** Opens a session of the registry agent `agentId` whose `permission_mode` is `mode`; returns what the daemon sent to switch modes. */
async function open(agentId: string, mode: string, session: Record<string, unknown> = VIBE_SESSION): Promise<{ method: unknown; params: unknown }[]> {
  const steps: Step[] = [
    { on: 'initialize', reply: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } },
    { on: 'session/new', reply: session },
    { on: 'session/set_mode', reply: {} },
    { on: 'session/set_config_option', reply: { configOptions: [] } },
  ];
  const peer = createAcpReplayPeer(steps);
  const definition = defineProvider(services, registryAgentSpec(installed(agentId), '/opt/agent', null));
  assert.equal(definition.codec.kind, 'driver');
  if (definition.codec.kind !== 'driver') return [];
  const spawn = {
    agentName: 'a', systemPrompt: '', message: 'hi', resumeSession: null, missionId: `m-${Math.random()}`,
    cfg: { cwd: process.cwd(), permission_mode: mode },
  } as never;
  const driver = definition.codec.openSession({
    io: peer.io, spawn, host: { emit: () => undefined, requestPermission: async () => ({ allow: false }) }, profileId: `acp-${agentId}`,
  });
  try {
    await driver.start();
    return peer.received
      .filter((m) => m.method === 'session/set_mode' || m.method === 'session/set_config_option')
      .map((m) => ({ method: m.method, params: m.params }));
  } finally {
    driver.close();
    peer.close();
  }
}

test('Mistral Vibe: each permission mode selects the approval policy it maps to', async () => {
  const sent = async (mode: string) => (await open('mistral-vibe', mode)).map((m) => m.params);
  assert.deepEqual(await sent('bypassPermissions'), [{ sessionId: 's-1', modeId: 'auto-approve' }]);
  assert.deepEqual(await sent('auto'), [{ sessionId: 's-1', modeId: 'smart-approve' }]);
  assert.deepEqual(await sent('default'), [{ sessionId: 's-1', modeId: 'ask' }]);
  assert.deepEqual(await sent('plan'), [{ sessionId: 's-1', modeId: 'ask' }]);
  assert.deepEqual(await sent('acceptEdits'), [], 'Vibe already opens in accept-edits');
});

test('Mistral Vibe: the mode config option is used when the session announces no `modes`', async () => {
  const { modes: _modes, ...configOnly } = VIBE_SESSION;
  assert.deepEqual(await open('mistral-vibe', 'bypassPermissions', configOnly), [
    { method: 'session/set_config_option', params: { sessionId: 's-1', configId: 'mode', value: 'auto-approve' } },
  ]);
});

/** An agent nobody wrote a table for, announcing modes the way Devin does, opened in a mode that approves edits. */
const PERMISSIVE_SESSION = {
  sessionId: 's-1',
  modes: { currentModeId: 'accept-edits', availableModes: ['accept-edits', 'smart', 'ask', 'yolo'].map((id) => ({ id, name: id })) },
};

test('a registry agent with no table is held in its asking mode, whatever the permission mode', async () => {
  // Left in `accept-edits`, its edits would never reach the gate: `plan` would be a lie.
  for (const mode of ['plan', 'default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions']) {
    assert.deepEqual((await open('some-agent', mode, PERMISSIVE_SESSION)).map((m) => m.params), [{ sessionId: 's-1', modeId: 'ask' }], mode);
  }
});

test('a registry agent with no table falls back on `default`, and tries its own `plan` first', async () => {
  const session = {
    sessionId: 's-1',
    modes: { currentModeId: 'auto-edit', availableModes: ['auto-edit', 'default', 'plan', 'yolo'].map((id) => ({ id, name: id })) },
  };
  const sent = async (mode: string) => (await open('some-agent', mode, session)).map((m) => m.params);
  assert.deepEqual(await sent('bypassPermissions'), [{ sessionId: 's-1', modeId: 'default' }]);
  assert.deepEqual(await sent('plan'), [{ sessionId: 's-1', modeId: 'plan' }]);
});

test('a registry agent that announces no asking mode keeps its own', async () => {
  const session = { sessionId: 's-1', modes: { currentModeId: 'build', availableModes: [{ id: 'build', name: 'build' }] } };
  assert.deepEqual(await open('some-agent', 'plan', session), []);
});

test('only an agent with no table has its permissions marked unverified, and Auto is offered only where a table maps it', () => {
  const unverified = (id: string) => registryAgentSpec(installed(id), '/opt/agent', null).declares?.unverified;
  assert.deepEqual(unverified('some-agent')?.map((u) => u.subject), ['permissions']);
  assert.ok((unverified('some-agent')?.[0]?.note.length ?? 0) <= 200, 'a note is one sentence of 200 characters at most');
  assert.equal(unverified('devin'), undefined);
  assert.equal(unverified('mistral-vibe'), undefined);
  assert.deepEqual(registrySupportedModes('some-agent'), ['plan', 'default', 'acceptEdits', 'dontAsk', 'bypassPermissions']);
  assert.deepEqual(registrySupportedModes('devin'), ['plan', 'default', 'acceptEdits', 'dontAsk', 'bypassPermissions']);
  assert.ok(registrySupportedModes('mistral-vibe').includes('auto'));
});

test('Devin: each permission mode selects the ACP mode it maps to, and bypass only for bypassPermissions', async () => {
  const devin = {
    sessionId: 's-1',
    modes: { currentModeId: 'accept-edits', availableModes: ['accept-edits', 'smart', 'ask', 'plan', 'bypass'].map((id) => ({ id, name: id })) },
  };
  const sent = async (mode: string) => (await open('devin', mode, devin)).map((m) => m.params);
  assert.deepEqual(await sent('bypassPermissions'), [{ sessionId: 's-1', modeId: 'bypass' }]);
  assert.deepEqual(await sent('default'), [{ sessionId: 's-1', modeId: 'ask' }]);
  assert.deepEqual(await sent('plan'), [{ sessionId: 's-1', modeId: 'plan' }]);
  assert.deepEqual(await sent('acceptEdits'), [], 'Devin already opens in accept-edits');
  assert.deepEqual(await sent('dontAsk'), [{ sessionId: 's-1', modeId: 'ask' }], 'dontAsk never selects bypass');
  assert.deepEqual(await sent('auto'), [{ sessionId: 's-1', modeId: 'ask' }], 'smart is never selected: Auto is not offered');
});

test('a table entry whose id the agent no longer announces falls back on the asking mode', async () => {
  const renamed = {
    sessionId: 's-1',
    modes: { currentModeId: 'accept-edits', availableModes: ['accept-edits', 'ask', 'full-access'].map((id) => ({ id, name: id })) },
  };
  assert.deepEqual((await open('devin', 'bypassPermissions', renamed)).map((m) => m.params), [{ sessionId: 's-1', modeId: 'ask' }]);
});
