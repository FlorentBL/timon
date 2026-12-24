/**
 * A server given to all of Timon (`scope: all`) reaches every agent at its next
 * launch, without a config being written, and never a launch that runs without
 * the agent's servers. Real `spawnAgent`, the official providers mounted the way
 * the loader mounts them, a recording host.
 */
import { createTestAccount } from '../tests/helpers/accounts.js';
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { Dialect, NormalizedEvent } from './backends/types.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
// The profile exists only when its CLI is found: a stand-in file, nothing here executes it.
const BIN = mkdtempSync(join(tmpdir(), 'timon-mcp-global-bin-'));
writeFileSync(join(BIN, process.platform === 'win32' ? 'claude.cmd' : 'claude'), '', { mode: 0o755 });
process.env.PATH = `${BIN}${delimiter}${process.env.PATH ?? ''}`;
const PROJECT = mkdtempSync(join(tmpdir(), 'timon-mcp-global-project-'));
process.on('exit', () => {
  for (const dir of [BIN, PROJECT]) rmSync(dir, { recursive: true, force: true });
});

const { witnessCli } = await import('../tests/helpers/witness-cli.js');
const WITNESS_CLI = witnessCli(tmpdir());
const { mountOfficialProviders } = await import('../tests/helpers/official-providers.js');
const { getHost } = await import('./host/index.js');
const { spawnAgent, upsertAgent, sendToAgent, killAgent, getAgent, listAgents, loadConfig } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { registerDialect, registerProfile } = await import('./backends/registry.js');
const { deleteMcp, getMcp, globalMcpServerIds, setMcpScope, upsertMcp } = await import('./mcp.js');
const { missionHasServer } = await import('./mcp-relay-server.js');
const { readOnlySourceMeta } = await import('./read-only-mission.js');

createTestAccount(dbApi, { email: 'mcp-global@example.test', name: 'Owner', passwordHash: 'unused' });
await mountOfficialProviders();

const http = (id: string) => ({ id, name: id, transport: { type: 'http' as const, url: `https://${id}.example.test/mcp` } });
upsertMcp({ ...http('own-server') });
upsertMcp({ ...http('listed-server') });
upsertMcp({ ...http('shared-server'), scope: 'all' });

function agent(name: string, config: Record<string, unknown> = {}): string {
  upsertAgent({
    name,
    system_prompt: 'witness — does nothing.',
    config: { backend: 'claude', cwd: PROJECT, skills: [], memory_scope: 'NONE', permission_mode: 'auto', ...config },
  });
  return name;
}

// Created after the server was given to everyone, and never told about it.
const LATER = agent('later.coder', { mcp_servers: ['own-server'] });
const REFUSING = agent('refusing.coder', { mcp_servers: ['own-server'], excluded_mcp_servers: ['shared-server'] });

type FakeChild = ChildProcessWithoutNullStreams & { killed: boolean };

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.pid = 4933;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.kill = ((signal?: NodeJS.Signals | number) => {
    child.killed = true;
    child.emit('exit', 0, signal ?? null);
    child.emit('close', 0, signal ?? null);
    return true;
  }) as ChildProcessWithoutNullStreams['kill'];
  return child;
}

/** The declared servers of this file a launch hands the CLI. */
async function launched(name: string, source?: { channel: string; meta?: unknown }, mcpServersOverride?: string[]): Promise<string[]> {
  const host = getHost();
  const original = host.spawn;
  const child = fakeChild();
  let args: string[] = [];
  let config = '';
  host.spawn = ((_cmd: string, spawned: string[]) => {
    args = spawned;
    const value = args[args.indexOf('--mcp-config') + 1] ?? '';
    // Read while the launch's file is still there.
    config = args.includes('--mcp-config') ? (existsSync(value) ? readFileSync(value, 'utf8') : value) : '{"mcpServers":{}}';
    return child;
  }) as typeof host.spawn;
  try {
    await spawnAgent(name, 'ping', source, { missionId: randomUUID(), mcpServersOverride });
    assert.notEqual(config, '', 'the CLI was launched');
    const servers = (JSON.parse(config) as { mcpServers?: Record<string, unknown> }).mcpServers ?? {};
    return Object.keys(servers).filter((id) => id.endsWith('-server')).sort();
  } finally {
    host.spawn = original;
    if (!child.killed) child.kill();
  }
}

test('an agent created afterwards gets the server at launch, its config untouched', async () => {
  assert.deepEqual(await launched(LATER), ['own-server', 'shared-server']);
  assert.deepEqual(loadConfig(LATER).mcp_servers, ['own-server']);
});

test('excluded_mcp_servers wins over the global scope', async () => {
  assert.deepEqual(await launched(REFUSING), ['own-server']);
});

test('a task list of the dispatcher replaces the agent\'s own servers, not what every agent gets', async () => {
  const dispatched = { channel: 'dispatcher', meta: { task_id: randomUUID() } };
  assert.deepEqual(await launched(LATER, dispatched, ['listed-server']), ['listed-server', 'shared-server']);
  assert.deepEqual(await launched(LATER, dispatched, []), ['shared-server']);
  assert.deepEqual(await launched(REFUSING, dispatched, ['listed-server']), ['listed-server']);
});

test('any other mcp_servers override stays a full replacement', async () => {
  assert.deepEqual(await launched(LATER, { channel: 'chat' }, ['listed-server']), ['listed-server']);
  assert.deepEqual(await launched(LATER, { channel: 'chat' }, []), []);
});

test('a read-only mission gets no server, given to everyone or not', async () => {
  assert.deepEqual(await launched(LATER, { channel: 'chat', meta: readOnlySourceMeta({}) }), []);
});

test('the conversion mission of a browser recording gets no server either', async () => {
  const meta = { browser_recording_id: 'br-00000000-0000-4000-8000-000000000950' };
  assert.deepEqual(await launched(LATER, { channel: 'chat', meta }), []);
});

test('the relay serves a global server to the missions that launch with it, only', () => {
  const mission = (name: string, sourceMeta?: unknown): string => {
    const id = randomUUID();
    dbApi.createMission(id, name, 'work', sourceMeta ? { channel: 'chat', meta: sourceMeta } : undefined);
    return id;
  };
  assert.equal(missionHasServer(mission(LATER), LATER, 'shared-server'), true);
  assert.equal(missionHasServer(mission(REFUSING), REFUSING, 'shared-server'), false);
  assert.equal(missionHasServer(mission(LATER, readOnlySourceMeta({})), LATER, 'shared-server'), false);
  assert.equal(missionHasServer(mission(LATER, readOnlySourceMeta({})), LATER, 'own-server'), false);
});

test('the agent views say which servers come from all of Timon', () => {
  assert.deepEqual(getAgent(LATER)?.mcp_servers_global, ['shared-server']);
  assert.equal(getAgent(REFUSING)?.mcp_servers_global, undefined);
  assert.deepEqual(listAgents().find((a) => a.name === LATER)?.mcp_servers_global, ['shared-server']);
  assert.deepEqual(getAgent(LATER)?.mcp_servers, ['own-server']);
});

test('a write keeps the scope, and only a person\'s kind of server can have it', () => {
  upsertMcp(http('shared-server'));
  assert.equal(getMcp('shared-server')?.scope, 'all');
  assert.throws(() => upsertMcp({ ...http('timon'), scope: 'all' }), /cannot be given to every agent/);
  assert.equal(setMcpScope('shared-server', 'agents')?.scope, undefined);
  assert.deepEqual(globalMcpServerIds(), []);
  setMcpScope('shared-server', 'all');
  assert.equal(setMcpScope('no-such-server', 'all'), null);
});

// ── A process already running ──────────────────────────────────────────────

const launches: Array<string[]> = [];
const SCRIPT = `
const out = (e) => console.log(JSON.stringify(e));
const turn = () => out({ type: 'result', payload: { subtype: 'success', is_error: false, result: 'ok' } });
out({ type: 'system', payload: { subtype: 'init', session_id: 'global-session' } });
turn();
let buf = '';
process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { buf = buf.slice(i + 1); turn(); } });
`;
const dialect: Dialect = {
  defaultCmd: WITNESS_CLI, persistentProcess: true, finishMissionOnExit: false,
  sessionResumable: true, sessionStore: 'global', permissionModel: 'mcp-bridge', rateLimitReporting: 'none', hostedConnectors: false,
  async buildSpawn(opts) {
    launches.push([...(opts.cfg.mcp_servers ?? [])].sort());
    return { cmd: WITNESS_CLI, args: ['-e', SCRIPT], cwd: opts.cfg.cwd, initialStdin: null };
  },
  writeUserInput(proc, text) { proc.stdin.write(`${text.replace(/\n/g, ' ')}\n`); },
  parseLine(line) { return [JSON.parse(line) as NormalizedEvent]; },
  extractSessionId(event) { const payload = event.payload as { session_id?: string }; return payload.session_id ?? null; },
};
const removeDialect = registerDialect('mcp-global-test', 'mcp-global', dialect);
const removeProfile = registerProfile('mcp-global-test', {
  id: 'mcp-global', dialect: 'mcp-global', label: 'Global', vendor: 'Test', custom: true,
  defaultModel: 'witness', models: [{ slug: 'witness', label: 'Witness' }],
});
const missions: string[] = [];
after(() => {
  for (const id of missions) killAgent(id, { source: 'test' });
  removeProfile();
  removeDialect();
});

const resultCount = (missionId: string) => dbApi.listEvents(missionId).filter((e) => e.type === 'result').length;
async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('a running process takes a global change before its next message, resume included', async () => {
  agent('running.coder', { backend: 'mcp-global', mcp_servers: ['own-server'] });
  const missionId = await spawnAgent('running.coder', 'hello');
  missions.push(missionId);
  await until(() => resultCount(missionId) === 1, 'the first result');
  await until(() => dbApi.getMission(missionId)?.session_id === 'global-session', 'the session id');
  assert.deepEqual(launches.at(-1), ['own-server', 'shared-server']);

  setMcpScope('shared-server', 'agents');
  assert.equal(await sendToAgent(missionId, 'taken back'), 'delivered');
  await until(() => resultCount(missionId) === 2, 'the relaunched turn');
  assert.equal(launches.length, 2);
  assert.deepEqual(launches.at(-1), ['own-server']);

  // Nothing changed for everyone: the live process takes the message.
  upsertMcp(http('listed-server'));
  assert.equal(await sendToAgent(missionId, 'same set'), 'delivered');
  await until(() => resultCount(missionId) === 3, 'the third result');
  assert.equal(launches.length, 2);

  upsertMcp({ ...http('listed-server'), scope: 'all' });
  assert.equal(await sendToAgent(missionId, 'one more'), 'delivered');
  await until(() => resultCount(missionId) === 4, 'the fourth result');
  assert.deepEqual(launches.at(-1), ['listed-server', 'own-server']);

  // Deleting a server every agent has reaches the open processes too.
  deleteMcp('listed-server');
  assert.equal(await sendToAgent(missionId, 'gone'), 'delivered');
  await until(() => resultCount(missionId) === 5, 'the fifth result');
  assert.deepEqual(launches.at(-1), ['own-server']);
});
