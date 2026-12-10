/**
 * `AcpAgentSpec.mcpCatalog` (agy's tool budget): a provider whose agent declares only a byte budget of MCP tool
 * schemas asks for Timon's compact catalogue, which reaches `services.mcp` as `compactCatalog` when the session
 * opens. Any other provider asks for nothing, and an unknown value is refused when the provider is defined.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TMP_HOME = mkdtempSync(join(tmpdir(), 'timon-acp-mcp-catalog-'));
process.env.TIMON_HOME = TMP_HOME;
process.on('exit', () => rmSync(TMP_HOME, { recursive: true, force: true }));

const { defineProvider } = await import('./provider.js');
const { createAcpReplayPeer } = await import('../../../../packages/provider-testing/src/acp-checks.js');
type Services = Parameters<typeof defineProvider>[0];
type Spec = Parameters<typeof defineProvider>[1];

const ROW = { id: 'acme', args: ['acp'], binary: { names: ['acme-agent'] } } as const;

/** Opens a session of a provider defined from `extra`; returns the options its `services.mcp` was called with. */
async function mcpOptions(extra: Partial<Spec>): Promise<unknown[]> {
  const asked: unknown[] = [];
  const services = { mcp: async (_spawn: unknown, options?: unknown) => { asked.push(options); return { servers: [] }; } } as unknown as Services;
  const peer = createAcpReplayPeer([
    { on: 'initialize', reply: { protocolVersion: 1, agentCapabilities: {}, authMethods: [] } },
    { on: 'session/new', reply: { sessionId: 's-1' } },
  ]);
  const definition = defineProvider(services, { ...ROW, ...extra });
  if (definition.codec.kind !== 'driver') return assert.fail('an ACP provider is a driver');
  const spawn = { agentName: 'acme', systemPrompt: '', message: 'hi', resumeSession: null, missionId: `m-${Math.random()}`, cfg: { cwd: TMP_HOME } } as never;
  const driver = definition.codec.openSession({
    io: peer.io, spawn, host: { emit: () => undefined, requestPermission: async () => ({ allow: false }) }, profileId: 'acme',
  });
  try {
    await driver.start();
    return asked;
  } finally {
    driver.close();
    peer.close();
  }
}

test('mcpCatalog: compact asks services.mcp for the compact catalogue', async () => {
  assert.deepEqual(await mcpOptions({ mcpCatalog: 'compact' }), [{ compactCatalog: true }]);
});

test('mcpCatalog: the full catalogue by default, and when written out', async () => {
  assert.deepEqual(await mcpOptions({}), [undefined]);
  assert.deepEqual(await mcpOptions({ mcpCatalog: 'full' }), [undefined]);
});

test('mcpCatalog: any other value is refused when the provider is defined', () => {
  const services = { mcp: async () => ({ servers: [] }) } as unknown as Services;
  const row = { ...ROW, mcpCatalog: 'short' } as unknown as Spec;
  assert.throws(() => defineProvider(services, row), /`mcpCatalog` must be 'full' or 'compact'/);
});
