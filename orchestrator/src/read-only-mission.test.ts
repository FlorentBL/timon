/**
 * A read-only mission (`ctx.missions.spawn({ readOnly: true })`, plugin API 31) is LAUNCHED in the
 * mode that writes nothing, whatever its agent, its mission row or a later relaunch say: real
 * registry, the official providers mounted the way the loader mounts them, a real `spawnAgent`
 * with a recording host. No MCP server, no connector, no pre-allowed tool reach it, and a backend
 * that cannot guarantee it never starts a process.
 */
import { createTestAccount } from '../tests/helpers/accounts.js';
import './test-home.js';
import '../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const AUTH = mkdtempSync(join(tmpdir(), 'timon-read-only-auth-'));
writeFileSync(join(AUTH, 'auth.json'), JSON.stringify({ tokens: { access_token: 'test-only' } }));
process.env.CODEX_AUTH_DIR = AUTH;
// The profiles exist only when their CLI is found: stand-in files, nothing here executes them.
const BIN = mkdtempSync(join(tmpdir(), 'timon-read-only-bin-'));
for (const name of ['claude', 'codex']) writeFileSync(join(BIN, process.platform === 'win32' ? `${name}.cmd` : name), '', { mode: 0o755 });
process.env.PATH = `${BIN}${delimiter}${process.env.PATH ?? ''}`;
const PROJECT = mkdtempSync(join(tmpdir(), 'timon-read-only-project-'));
process.on('exit', () => {
  for (const dir of [BIN, AUTH, PROJECT]) rmSync(dir, { recursive: true, force: true });
});

const EXTRA = mkdtempSync(join(tmpdir(), 'timon-read-only-extra-'));
process.on('exit', () => rmSync(EXTRA, { recursive: true, force: true }));

const { mountOfficialProviders } = await import('../tests/helpers/official-providers.js');
const { getHost } = await import('./host/index.js');
const { spawnAgent, upsertAgent, respawnWithResume } = await import('./agent.js');
const { setAgentExtraDirs } = await import('./agent-extra-dirs.js');
const { agentDir, agentMemoryDir } = await import('./paths.js');
const { missionWorthCapturing } = await import('./memory-capture.js');
const { dbApi } = await import('./db.js');
const { refreshToolsCacheFromInit } = await import('./mcp.js');
const {
  isReadOnlySource, readOnlySourceMeta, readOnlyBackendRefusal, READ_ONLY_META_KEY,
} = await import('./read-only-mission.js');

refreshToolsCacheFromInit({ tools: [], mcp_servers: [{ name: 'claude.ai Notes', status: 'connected' }] });
createTestAccount(dbApi, { email: 'read-only@example.test', name: 'Owner', passwordHash: 'unused' });
await mountOfficialProviders();

// The settings a read-only mission must override: a mode that asks nothing, grants that write.
for (const backend of ['claude', 'codex']) {
  upsertAgent({
    name: `${backend}.reader`,
    system_prompt: 'reader — does nothing.',
    config: { backend, cwd: PROJECT, skills: [], memory_scope: 'NONE', permission_mode: 'bypassPermissions', allowed_tools: ['Bash', 'Write', 'Edit'] },
  });
}

type FakeChild = ChildProcessWithoutNullStreams & { killed: boolean };

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.pid = 4931;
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

const READ_ONLY = { channel: 'plugin:acme-support', meta: readOnlySourceMeta({ job: 'j1' }) };

type Launched = { spawned: boolean; args: string[]; env: NodeJS.ProcessEnv; prompt: string; missionId: string; error?: Error };

/** Runs `start` with a recording host: the launch's arguments, environment and system prompt file. */
async function recording(missionId: string, start: () => Promise<unknown>): Promise<Launched> {
  const host = getHost();
  const original = host.spawn;
  const child = fakeChild();
  const seen: Launched = { spawned: false, args: [], env: {}, prompt: '', missionId };
  host.spawn = ((_cmd: string, args: string[], options?: { env?: NodeJS.ProcessEnv }) => {
    seen.spawned = true; seen.args = args; seen.env = options?.env ?? {};
    // Read now: the provider's scratch folder may go with the process.
    const file = valueOf(args, '--append-system-prompt-file');
    if (file && existsSync(file)) seen.prompt = readFileSync(file, 'utf8');
    return child;
  }) as typeof host.spawn;
  try {
    await start();
    return seen;
  } catch (error) {
    return { ...seen, error: error as Error };
  } finally {
    host.spawn = original;
    if (!child.killed) child.kill();
  }
}

async function launch(agent: string, source?: { channel: string; meta?: unknown }, opts: Parameters<typeof spawnAgent>[3] = {}): Promise<Launched> {
  const missionId = randomUUID();
  return recording(missionId, () => spawnAgent(agent, 'ping', source, { missionId, ...opts }));
}

/** The value of an option (`--permission-mode plan`). */
const valueOf = (args: string[], flag: string): string | undefined => {
  const at = args.indexOf(flag);
  return at < 0 ? undefined : args[at + 1];
};
const listArg = (args: string[], flag: string): string[] => (valueOf(args, flag) ?? '').split(',').filter(Boolean);

test('the mark rides in the source meta, the caller\'s fields kept', () => {
  assert.deepEqual(readOnlySourceMeta({ job: 'j1' }), { job: 'j1', [READ_ONLY_META_KEY]: true });
  assert.deepEqual(readOnlySourceMeta(undefined), { [READ_ONLY_META_KEY]: true });
  assert.deepEqual(readOnlySourceMeta('x'), { value: 'x', [READ_ONLY_META_KEY]: true });
  assert.equal(isReadOnlySource(JSON.stringify(readOnlySourceMeta(null))), true);
  assert.equal(isReadOnlySource(JSON.stringify({ [READ_ONLY_META_KEY]: 'yes' })), false, 'only `true` marks it');
  assert.equal(isReadOnlySource('{not json'), false);
  assert.equal(isReadOnlySource(null), false);
});

test('only the product\'s backends that freeze a read-only mode at launch can run it', () => {
  assert.equal(readOnlyBackendRefusal('claude'), null);
  assert.equal(readOnlyBackendRefusal('codex'), null);
  assert.match(readOnlyBackendRefusal('llmtr') ?? '', /llmtr/, 'a CLI that runs every tool unguarded is refused');
  assert.match(readOnlyBackendRefusal('no-such-backend') ?? '', /not available/);
});

test('a claude read-only mission runs in plan mode with no tool pre-allowed and no MCP server, its agent\'s bypass notwithstanding', async () => {
  const run = await launch('claude.reader', READ_ONLY);
  assert.equal(run.error, undefined);
  assert.ok(run.spawned);
  assert.equal(valueOf(run.args, '--permission-mode'), 'plan');
  const servers = Object.keys((JSON.parse(valueOf(run.args, '--mcp-config') ?? '{"mcpServers":{}}') as { mcpServers: object }).mcpServers);
  assert.equal(servers.includes('timon'), false, servers.join(','));
  assert.equal(servers.includes('timon_ask'), false);
  // No grant of the agent survives; what the dialect still names belongs to servers it was not handed.
  for (const tool of listArg(run.args, '--allowedTools')) {
    const server = /^mcp__([^_]+(?:_[^_]+)*?)__/.exec(tool)?.[1];
    assert.ok(server !== undefined && !servers.includes(server), `pre-allowed: ${tool}`);
  }
  assert.equal(run.args.includes('--permission-prompt-tool'), false, 'nobody to approve a way out of plan mode');
  const disallowed = listArg(run.args, '--disallowedTools');
  assert.ok(disallowed.includes('ExitPlanMode'), disallowed.join(','));
  assert.ok(disallowed.includes('mcp__claude_ai_Notes__*'), 'no account connector');
});

test('a mode set on the mission row does not lift it', async () => {
  const run = await launch('claude.reader', READ_ONLY, { permissionModeOverride: 'bypassPermissions' });
  assert.equal(run.error, undefined);
  assert.equal(valueOf(run.args, '--permission-mode'), 'plan');
});

test('a codex read-only mission runs in a read-only sandbox', async () => {
  const run = await launch('codex.reader', READ_ONLY);
  assert.equal(run.error, undefined);
  assert.ok(run.spawned);
  const level = valueOf(run.args, '--sandbox');
  // Under a fence (Landlock, Seatbelt) codex's own sandbox is switched off and the fence keeps the
  // working tree read-only instead; without one, the CLI's sandbox is read-only.
  if (run.args[0] !== '--policy' && run.args[0] !== '-f') assert.equal(level, 'read-only');
});

test('a backend that cannot keep it read-only never starts a process, a fallback included', async () => {
  const run = await launch('claude.reader', READ_ONLY, { backendOverride: 'llmtr' });
  assert.equal(run.spawned, false);
  assert.ok(run.error);
  assert.equal(dbApi.getMission(run.missionId)?.status ?? 'failed', 'failed');
});

test('an ordinary mission of the same agent keeps its mode, its grants and Timon\'s tools', async () => {
  const run = await launch('claude.reader');
  assert.equal(run.error, undefined);
  assert.equal(valueOf(run.args, '--permission-mode'), 'bypassPermissions');
  assert.ok(listArg(run.args, '--allowedTools').includes('Write'));
  const servers = Object.keys((JSON.parse(valueOf(run.args, '--mcp-config') ?? '{"mcpServers":{}}') as { mcpServers: object }).mcpServers);
  assert.ok(servers.includes('timon'));
});

test('the plugin facade checks `readOnly` before the spawn and hands it to the host', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { readManifest, PLUGIN_API_VERSION } = await import('./plugins/manifest.js');
  const { createPluginContext, daemonHost } = await import('./plugins/context.js');
  const { PluginMissionError } = await import('./plugins/missions-facade.js');
  const { TimonConfigSchema } = await import('./config/schema.js');
  const { setConfig, resetConfig } = await import('./config/load.js');
  const { resetPluginPolicyState } = await import('./plugins/policy.js');
  setConfig(TimonConfigSchema.parse({ pluginPolicy: { spawn: { approved: ['ro-plugin'], max: 50 } } }));
  resetPluginPolicyState();
  upsertAgent({ name: 'llmtr.reader', system_prompt: 'reader.', config: { backend: 'llmtr', cwd: PROJECT, skills: [], memory_scope: 'NONE' } });
  const root = new Context();
  let inner!: InstanceType<typeof Context>;
  await root.plugin({ name: 'plugin-holder', apply(ctx: InstanceType<typeof Context>) { inner = ctx; } });
  const res = readManifest({ timon: { id: 'ro-plugin', apiVersion: PLUGIN_API_VERSION, permissions: ['missions:spawn'] } });
  if (!res.ok) throw new Error('manifest refused');
  const seen: Array<Record<string, unknown>> = [];
  const base = daemonHost(root);
  const plugin = createPluginContext(inner, { manifest: res.manifest, version: '1.0.0' }, {
    ...base, missions: { ...base.missions, spawn: async (input) => { seen.push(input as unknown as Record<string, unknown>); return 'm-ro'; } },
  });
  const codeOf = async (fn: () => Promise<unknown>) => {
    try { await fn(); } catch (err) { return err instanceof PluginMissionError ? err.code : String(err); }
    return undefined;
  };
  try {
    assert.equal(await plugin.missions.spawn({ agent: 'claude.reader', mission: 'read', readOnly: true }), 'm-ro');
    assert.equal(seen[0]?.readOnly, true);
    assert.equal(await codeOf(() => plugin.missions.spawn({ agent: 'claude.reader', mission: 'read', readOnly: 'yes' as never })), 'invalid');
    assert.equal(await codeOf(() => plugin.missions.spawn({ agent: 'claude.reader', mission: 'read', readOnly: true, allow: ['Read'] })), 'invalid');
    assert.equal(await codeOf(() => plugin.missions.spawn({ agent: 'claude.reader', mission: 'read', readOnly: true, extraMcp: ['x'] })), 'invalid');
    assert.equal(await codeOf(() => plugin.missions.spawn({ agent: 'llmtr.reader', mission: 'read', readOnly: true })), 'override_denied');
    assert.equal(seen.length, 1, 'a refused read-only spawn never reaches the host');
  } finally {
    await root.fiber.dispose();
    resetConfig();
    resetPluginPolicyState();
  }
});

// ── What a read-only mission must not carry in: sessions, memory, folders, the web, the API token.

const KEEPER = 'claude.keeper';
const PERSON = createTestAccount(dbApi, { email: 'someone-else@example.test', name: 'Someone', passwordHash: 'unused' }).id;
upsertAgent({
  name: KEEPER,
  system_prompt: 'keeper — answers questions.',
  config: {
    backend: 'claude', cwd: PROJECT, skills: [], memory_scope: 'AGENT', permission_mode: 'auto', global_context: true,
  },
});
setAgentExtraDirs(KEEPER, [{ path: EXTRA, mode: 'read' }]);
mkdirSync(agentDir(KEEPER), { recursive: true });
writeFileSync(join(agentDir(KEEPER), 'SOUL.md'), 'SOUL-OF-THE-KEEPER');
dbApi.insertRule({ scope: 'agent', agent: KEEPER, kind: 'pitfall', text: 'RULE-THE-KEEPER-LEARNED', tier: 'core' });
dbApi.insertRule({ scope: 'global', kind: 'preference', text: 'RULE-FOR-EVERY-AGENT', tier: 'core' });

/** A finished mission of the keeper that left a session behind, for `owner`. */
function pastSession(owner: string, session: string): void {
  const id = randomUUID();
  dbApi.createMission(id, KEEPER, 'an earlier conversation', owner.startsWith('plugin:') ? { channel: owner } : undefined, owner);
  dbApi.setMissionSession(id, session);
}
pastSession('plugin:acme-support', 'session-of-peer-a');
pastSession(PERSON, 'session-of-someone-else');

/** Every `--add-dir` of a launch. */
const addedDirs = (args: string[]): string[] => args.flatMap((arg, i) => (arg === '--add-dir' ? [args[i + 1] ?? ''] : []));

test('an ordinary mission of the same plugin resumes the agent\'s latest session: the leak the read-only mission must not have', async () => {
  const run = await launch(KEEPER, { channel: 'plugin:acme-support' });
  assert.equal(run.error, undefined);
  assert.equal(valueOf(run.args, '--resume'), 'session-of-peer-a');
});

test('a read-only mission never resumes a session of the agent, the same plugin owner\'s or another person\'s', async () => {
  for (const explicitResume of [undefined, 'session-of-peer-a', 'session-of-someone-else']) {
    const run = await launch(KEEPER, READ_ONLY, explicitResume === undefined ? {} : { explicitResume });
    assert.equal(run.error, undefined, String(explicitResume));
    assert.equal(run.args.includes('--resume'), false, `resumed ${valueOf(run.args, '--resume')} (asked: ${explicitResume})`);
  }
});

test('the plugin host starts a read-only mission on a fresh conversation', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { daemonHost } = await import('./plugins/context.js');
  const root = new Context();
  let missionId = '';
  try {
    const run = await recording('', async () => {
      missionId = await daemonHost(root).missions.spawn({ agent: KEEPER, mission: 'read', channel: 'plugin:acme-support', readOnly: true });
    });
    assert.equal(run.error, undefined);
    assert.ok(run.spawned);
    assert.equal(run.args.includes('--resume'), false);
    assert.equal(isReadOnlySource(dbApi.getMission(missionId)?.source_meta), true);
  } finally {
    await root.fiber.dispose();
  }
});

test('a read-only mission is told nothing the agent learned or the user wrote about it, and handed no memory or extra folder', async () => {
  const ordinary = await launch(KEEPER, { channel: 'plugin:acme-support' }, { explicitResume: null });
  assert.equal(ordinary.error, undefined);
  // The control: the same agent outside read-only gets all of it.
  assert.match(ordinary.prompt, /SOUL-OF-THE-KEEPER/);
  assert.match(ordinary.prompt, /RULE-THE-KEEPER-LEARNED/);
  assert.ok(addedDirs(ordinary.args).includes(agentMemoryDir(KEEPER)), addedDirs(ordinary.args).join(','));
  assert.ok(addedDirs(ordinary.args).includes(EXTRA), addedDirs(ordinary.args).join(','));

  const run = await launch(KEEPER, READ_ONLY);
  assert.equal(run.error, undefined);
  assert.ok(run.prompt.length > 0, 'the prompt file was read');
  assert.match(run.prompt, /keeper — answers questions\./, 'its own system prompt stays: it is its trade');
  for (const text of ['SOUL-OF-THE-KEEPER', 'RULE-THE-KEEPER-LEARNED', 'RULE-FOR-EVERY-AGENT', 'Memory (learned from past missions)']) {
    assert.equal(run.prompt.includes(text), false, text);
  }
  const dirs = addedDirs(run.args);
  assert.equal(dirs.includes(agentMemoryDir(KEEPER)), false, dirs.join(','));
  assert.equal(dirs.includes(EXTRA), false, dirs.join(','));
});

test('a read-only mission is refused the web, on claude and on codex', async () => {
  const claude = await launch(KEEPER, READ_ONLY);
  const disallowed = listArg(claude.args, '--disallowedTools');
  assert.ok(disallowed.includes('WebFetch') && disallowed.includes('WebSearch'), disallowed.join(','));
  const codex = await launch('codex.reader', READ_ONLY);
  assert.equal(codex.error, undefined);
  assert.ok(codex.args.includes('web_search=disabled'), codex.args.join(' '));
  // The control: an ordinary codex mission keeps its web tool.
  const ordinary = await launch('codex.reader');
  assert.equal(ordinary.args.includes('web_search=disabled'), false);
});

test('a read-only mission gets no API token in its environment', async () => {
  const ordinary = await launch(KEEPER, undefined, { explicitResume: null });
  assert.ok(ordinary.env.TIMON_API_TOKEN, 'the control: an ordinary mission has its token');
  const run = await launch(KEEPER, READ_ONLY);
  assert.equal(run.error, undefined);
  assert.equal(Object.keys(run.env).some((key) => key.toUpperCase() === 'TIMON_API_TOKEN'), false);
  assert.ok(run.env.TIMON_MISSION_ID, 'the rest of its identity stays');
});

test('a read-only mission is never captured into memory', async () => {
  const say = (id: string, text: string) => dbApi.insertEvent(id, 'user', { type: 'user', message: { role: 'user', content: text } });
  const ordinary = await launch(KEEPER, undefined, { explicitResume: null });
  const run = await launch(KEEPER, READ_ONLY);
  for (const id of [ordinary.missionId, run.missionId]) for (const text of ['one', 'two', 'three']) say(id, text);
  assert.equal(missionWorthCapturing(ordinary.missionId), true, 'the control');
  assert.equal(missionWorthCapturing(run.missionId), false);
});

test('the next turn of a read-only mission resumes its own session only, still confined', async () => {
  const first = await launch(KEEPER, READ_ONLY);
  assert.equal(first.error, undefined);
  dbApi.setMissionSession(first.missionId, 'its-own-session');
  const next = await recording(first.missionId, () => respawnWithResume(first.missionId, 'and then?'));
  assert.equal(next.error, undefined);
  assert.ok(next.spawned, 'the turn was relaunched');
  assert.equal(valueOf(next.args, '--resume'), 'its-own-session');
  assert.equal(valueOf(next.args, '--permission-mode'), 'plan');
  assert.ok(listArg(next.args, '--disallowedTools').includes('WebFetch'));
  assert.equal(addedDirs(next.args).includes(agentMemoryDir(KEEPER)), false);
  assert.equal(addedDirs(next.args).includes(EXTRA), false);
  assert.equal(next.prompt.includes('RULE-THE-KEEPER-LEARNED'), false);
  assert.equal(Object.keys(next.env).some((key) => key.toUpperCase() === 'TIMON_API_TOKEN'), false);
});
