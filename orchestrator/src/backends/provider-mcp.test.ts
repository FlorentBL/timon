/**
 * TODO #486 — Timon's own MCP servers (`timon`, `timon_ask`) run on the Node the
 * daemon hands them: Electron's binary as Node in the package, where the machine may
 * have no `node` at all (claude installed by its native installer), `node` from sources.
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BuildSpawnOpts } from './types.js';

const { TIMON_HOME } = await import('../paths.js');
const { providerMcpPlan } = await import('./provider-mcp.js');
const { serializeCodexMcpToml, serializeMcpJson } = await import('./mcp-serialize.js');
const { nodeRuntime } = await import('../host/node-runtime.js');
const { config } = await import('../config/load.js');

const spawn: BuildSpawnOpts = {
  agentName: 'witness', missionId: 'mission-486', systemPrompt: '', message: '', resumeSession: null,
  cfg: { cwd: TIMON_HOME, browser_profile_id: null }, readOnlyTools: true,
};
const packaged = nodeRuntime(config(), { execPath: '/Applications/Timon.app/Contents/MacOS/Timon', electron: '33.4.11' }); // portability: simulated path

function own(servers: Awaited<ReturnType<typeof providerMcpPlan>>['servers']) {
  return servers.filter((s) => s.role === 'timon' || s.role === 'forms').map((s) => {
    assert.equal(s.type, 'stdio');
    return s.type === 'stdio' ? s : assert.fail('unreachable');
  });
}

test('packaged: timon and timon_ask run on the daemon binary, as Node, never on a `node` the machine may lack', async () => {
  const plan = await providerMcpPlan({ spawn, seal: undefined, node: packaged });
  const servers = own(plan.servers);
  assert.deepEqual(servers.map((s) => s.name), ['timon', 'timon_ask']);
  for (const s of servers) {
    assert.equal(s.command, '/Applications/Timon.app/Contents/MacOS/Timon', s.name); // portability: simulated path
    assert.equal(s.env.ELECTRON_RUN_AS_NODE, '1', `${s.name}: the flag is explicit, never inherited`);
    assert.equal(s.env.TIMON_MISSION_ID, 'mission-486', `${s.name}: the identity stays`);
  }
  assert.equal(servers[1]!.env.TIMON_ASK_FORMS_ONLY, '1', 'the forms-only flag survives the runtime env');
});

test('the timon server is told the daemon\'s home: the path of an idea\'s file is built from it', async () => {
  const plan = await providerMcpPlan({ spawn, seal: undefined, node: packaged });
  const [timon, ask] = own(plan.servers);
  assert.equal(timon!.env.TIMON_HOME, process.env.TIMON_HOME);
  assert.equal(ask!.env.TIMON_HOME, undefined, 'only the server that reads it');
});

test('packaged: the runtime reaches what claude and codex are handed', async () => {
  const plan = await providerMcpPlan({ spawn, seal: undefined, node: packaged, options: { permissionPrompt: true } });
  const servers = own(plan.servers);
  const json = JSON.parse(serializeMcpJson(servers) ?? '{}') as { mcpServers: Record<string, { command: string; env: Record<string, string> }> };
  assert.equal(json.mcpServers.timon_ask?.command, '/Applications/Timon.app/Contents/MacOS/Timon'); // portability: simulated path
  assert.equal(json.mcpServers.timon_ask?.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(json.mcpServers.timon_ask?.env.TIMON_ASK_FORMS_ONLY, undefined, 'claude routes its permission prompts to `request`');
  const toml = serializeCodexMcpToml(servers) ?? '';
  assert.match(toml, /\[mcp_servers\.timon\]\ncommand = "\/Applications\/Timon\.app\/Contents\/MacOS\/Timon"/);
  assert.match(toml, /\[mcp_servers\.timon\.env\][^[]*ELECTRON_RUN_AS_NODE = "1"/);
});

test('from sources: the servers keep running on `node`, with no Electron flag', async () => {
  const plan = await providerMcpPlan({ spawn, seal: undefined });
  for (const s of own(plan.servers)) {
    assert.equal(s.command, 'node', s.name);
    assert.equal('ELECTRON_RUN_AS_NODE' in s.env, false, s.name);
  }
});

test('a backend that declares no Timon MCP gets none, runtime or not', async () => {
  const plan = await providerMcpPlan({ spawn: { ...spawn, timonMcp: false }, seal: undefined, node: packaged });
  assert.deepEqual(own(plan.servers), []);
});

test('the agent\'s own Chrome window is injected into every mission once a profile is paired, and not before', async () => {
  const { db } = await import('../db.js');
  const { ensureExtensionSchema } = await import('../chrome-extension/store.js');
  ensureExtensionSchema();
  const open = { ...spawn, readOnlyTools: false };
  const names = async (s: BuildSpawnOpts) => (await providerMcpPlan({ spawn: s, seal: undefined, node: packaged })).servers.map((x) => x.name);
  assert.ok(!(await names(open)).includes('chrome'), 'no profile paired: no extra tools in the context of every mission');
  const user = db.prepare(`SELECT id FROM users LIMIT 1`).get() as { id: string } | undefined;
  if (!user) {
    await import('../../tests/helpers/paid-license.js');
    const { createTestAccount } = await import('../../tests/helpers/accounts.js');
    const { dbApi } = await import('../db.js');
    createTestAccount(dbApi, { email: 'p@example.com', name: 'P', passwordHash: 'x', status: 'active' });
  }
  const owner = (db.prepare(`SELECT id FROM users LIMIT 1`).get() as { id: string }).id;
  db.prepare(`INSERT INTO chrome_extension_tokens (id, token_hash, user_id, extension_id, name, created_at, last_seen_at) VALUES ('tok-1', 'h', ?, ?, 'Chrome', 1, 1)`).run(owner, 'a'.repeat(32));
  const { announceConnection } = await import('../chrome-extension/autonomous.js');
  announceConnection('tok-1', owner, { label: 'Work', account: null, enabled: false, paused: false, javascript: false, agents: [] });
  const plan = await providerMcpPlan({ spawn: open, seal: undefined, node: packaged });
  const chrome = plan.servers.find((x) => x.name === 'chrome');
  assert.equal(chrome?.role, 'chrome');
  assert.equal(chrome?.type === 'stdio' && chrome.args[0]?.endsWith('chrome-mcp.mjs'), true);
  assert.equal(chrome?.type === 'stdio' && chrome.env.TIMON_MISSION_ID, 'mission-486', 'the mission\'s own identity, so the daemon knows the agent');
  assert.ok(!(await names({ ...open, timonMcp: false })).includes('chrome'), 'a backend without Timon\'s servers gets none');
  assert.ok(!(await names(spawn)).includes('chrome'), 'a mission that must read no file gets no browser');
});

test('computer use: the server is injected only for an agent that turned it on, never in a read-only mission', async () => {
  const on: BuildSpawnOpts = { ...spawn, cfg: { ...spawn.cfg, computer_use: true } as BuildSpawnOpts['cfg'], readOnlyTools: false };
  const names = async (opts: BuildSpawnOpts) => (await providerMcpPlan({ spawn: opts, seal: undefined, node: packaged })).servers.filter((s) => s.role === 'computer');
  assert.equal((await names({ ...spawn })).length, 0, 'absent = off');
  assert.equal((await names({ ...on, cfg: { ...on.cfg, computer_use: false } as BuildSpawnOpts['cfg'] })).length, 0);
  assert.equal((await names({ ...on, readOnlyTools: true })).length, 0, 'read-only mission');
  const [server] = await names(on);
  assert.equal(server?.name, 'timon-computer');
  assert.equal(server?.type === 'stdio' && server.args[0]?.endsWith('computer-mcp.mjs'), true);
  assert.equal(server?.type === 'stdio' && server.env.TIMON_MISSION_ID, 'mission-486');
  assert.equal(server?.type === 'stdio' && server.env.ELECTRON_RUN_AS_NODE, '1');
});

test('computer use: claude and codex are both handed the server', async () => {
  const on: BuildSpawnOpts = { ...spawn, cfg: { ...spawn.cfg, computer_use: true } as BuildSpawnOpts['cfg'], readOnlyTools: false };
  const plan = await providerMcpPlan({ spawn: on, seal: undefined, node: packaged });
  const servers = plan.servers.filter((s) => s.role === 'computer');
  const json = JSON.parse(serializeMcpJson(servers) ?? '{}') as { mcpServers: Record<string, unknown> };
  assert.ok(json.mcpServers['timon-computer']);
  assert.match(serializeCodexMcpToml(servers) ?? '', /\[mcp_servers\.timon-computer\]/);
});

test('compactCatalog: Timon\'s own servers are told to list the compact catalogue, and only when asked', async () => {
  const on: BuildSpawnOpts = { ...spawn, cfg: { ...spawn.cfg, computer_use: true } as BuildSpawnOpts['cfg'], readOnlyTools: false };
  const flags = async (compactCatalog?: boolean) => {
    const plan = await providerMcpPlan({ spawn: on, seal: undefined, node: packaged, ...(compactCatalog === undefined ? {} : { options: { compactCatalog } }) });
    return Object.fromEntries(plan.servers.map((s) => [s.name, s.type === 'stdio' ? s.env.TIMON_MCP_COMPACT : undefined]));
  };
  const compact = await flags(true);
  for (const name of ['timon', 'timon_ask', 'timon-browser']) assert.equal(compact[name], '1', name);
  assert.equal(compact['timon-computer'], undefined, 'computer use keeps its own catalogue');
  for (const [name, flag] of Object.entries(await flags())) assert.equal(flag, undefined, `${name}: the full catalogue by default`);
  for (const [name, flag] of Object.entries(await flags(false))) assert.equal(flag, undefined, name);
});

test('toolset core: the `timon` server is told the profile of the mission, task or chat, and only when asked', async () => {
  const { dbApi } = await import('../db.js');
  const taskId = 'task-toolset';
  dbApi.createTask(taskId, 'toolset witness', 'witness', { type: 'code' });
  // At launch the task is named by the mission's source only; the task row names its mission later.
  dbApi.createMission('mission-toolset-task', 'witness', 'brief', { channel: 'dispatcher', meta: { task_id: taskId } });
  dbApi.createMission('mission-toolset-chat', 'witness', 'hello', { channel: 'web' });
  const on: BuildSpawnOpts = { ...spawn, cfg: { ...spawn.cfg, computer_use: true } as BuildSpawnOpts['cfg'], readOnlyTools: false };
  const flags = async (missionId: string, toolset?: 'full' | 'core') => {
    const options = toolset === undefined ? {} : { options: { toolset } };
    const plan = await providerMcpPlan({ spawn: { ...on, missionId }, seal: undefined, node: packaged, ...options });
    return Object.fromEntries(plan.servers.map((s) => [s.name, s.type === 'stdio' ? s.env.TIMON_MCP_TOOLSET : undefined]));
  };

  const task = await flags('mission-toolset-task', 'core');
  assert.equal(task.timon, 'task');
  for (const name of ['timon_ask', 'timon-browser', 'timon-computer']) assert.equal(task[name], undefined, `${name} keeps every tool`);
  assert.equal((await flags('mission-toolset-chat', 'core')).timon, 'chat');
  assert.equal((await flags('mission-unknown', 'core')).timon, 'chat', 'a mission with no row is a conversation');

  dbApi.assignTaskMission(taskId, 'mission-toolset-chat');
  assert.equal((await flags('mission-toolset-chat', 'core')).timon, 'task', 'the task row names its mission once dispatched');

  for (const toolset of [undefined, 'full'] as const) {
    for (const [name, flag] of Object.entries(await flags('mission-toolset-task', toolset))) assert.equal(flag, undefined, `${name}: every tool by default`);
  }
});

test('toolset core: a bare agent is served the local profile, whatever the kind of mission', async () => {
  const bare: BuildSpawnOpts = { ...spawn, cfg: { ...spawn.cfg, prompt_mode: 'bare' } as BuildSpawnOpts['cfg'], readOnlyTools: false };
  const plan = await providerMcpPlan({ spawn: { ...bare, missionId: 'mission-bare-local' }, seal: undefined, node: packaged, options: { toolset: 'core' } });
  const timon = plan.servers.find((server) => server.name === 'timon');
  assert.equal(timon?.type === 'stdio' ? timon.env.TIMON_MCP_TOOLSET : undefined, 'local');
  const full = await providerMcpPlan({ spawn: { ...bare, cfg: { ...bare.cfg, prompt_mode: 'full' }, missionId: 'mission-bare-local' }, seal: undefined, node: packaged, options: { toolset: 'core' } });
  const other = full.servers.find((server) => server.name === 'timon');
  assert.equal(other?.type === 'stdio' ? other.env.TIMON_MCP_TOOLSET : undefined, 'chat');
});

test('a bare agent is handed no browser server; a full one with a resolved profile is', async () => {
  const withProfile = { ...spawn.cfg, browser_profile_id: null } as BuildSpawnOpts['cfg'];
  const names = async (mode: 'bare' | 'full') => (await providerMcpPlan({
    spawn: { ...spawn, cfg: { ...withProfile, prompt_mode: mode } as BuildSpawnOpts['cfg'], readOnlyTools: false }, seal: undefined, node: packaged,
  })).servers.map((server) => server.name);
  assert.ok((await names('full')).includes('timon-browser'));
  const bare = await names('bare');
  assert.ok(!bare.includes('timon-browser'));
  assert.ok(bare.includes('timon'), 'Timon\'s own server stays');
});

test('a bare agent has no forms server, unless the CLI routes its permission prompts there', async () => {
  const bare = { ...spawn, cfg: { ...spawn.cfg, prompt_mode: 'bare' } as BuildSpawnOpts['cfg'], readOnlyTools: false };
  const without = await providerMcpPlan({ spawn: bare, seal: undefined, node: packaged });
  assert.ok(!without.servers.some((server) => server.role === 'forms'));
  const routed = await providerMcpPlan({ spawn: bare, seal: undefined, node: packaged, options: { permissionPrompt: true } });
  assert.ok(routed.servers.some((server) => server.role === 'forms'));
  const full = await providerMcpPlan({ spawn: { ...bare, cfg: { ...bare.cfg, prompt_mode: 'full' } }, seal: undefined, node: packaged });
  assert.ok(full.servers.some((server) => server.role === 'forms'), 'a full agent keeps them');
});

test('the local-LLM profile reaches the plan: families, browser and forms follow the levers', async () => {
  const { invalidateSettingsCache } = await import('../settings.js');
  const bare = { ...spawn, cfg: { ...spawn.cfg, prompt_mode: 'bare', browser_profile_id: null } as BuildSpawnOpts['cfg'], readOnlyTools: false };
  const plan = async () => providerMcpPlan({ spawn: { ...bare, missionId: 'mission-lever' }, seal: undefined, node: packaged, options: { toolset: 'core' } });
  try {
    process.env.TIMON_LOCAL_LLM_PRESET = 'wide';
    invalidateSettingsCache();
    const wide = await plan();
    const timon = wide.servers.find((server) => server.name === 'timon');
    assert.equal(timon?.type === 'stdio' ? timon.env.TIMON_MCP_TOOLSET : undefined, 'local');
    assert.match(timon?.type === 'stdio' ? timon.env.TIMON_MCP_LOCAL_FAMILIES ?? '' : '', /kanban/);
    assert.ok(wide.servers.some((server) => server.name === 'timon-browser'), 'wide gives the browser back');
    assert.ok(wide.servers.some((server) => server.role === 'forms'));
    process.env.TIMON_LOCAL_LLM_PRESET = 'compact';
    invalidateSettingsCache();
    const compact = await plan();
    const small = compact.servers.find((server) => server.name === 'timon');
    assert.equal(small?.type === 'stdio' ? small.env.TIMON_MCP_LOCAL_FAMILIES : 'x', undefined, 'no family on compact');
    assert.ok(!compact.servers.some((server) => server.name === 'timon-browser'));
  } finally {
    delete process.env.TIMON_LOCAL_LLM_PRESET;
    invalidateSettingsCache();
  }
});
