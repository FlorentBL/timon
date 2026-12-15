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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

const { mountOfficialProviders } = await import('../tests/helpers/official-providers.js');
const { getHost } = await import('./host/index.js');
const { spawnAgent, upsertAgent } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { refreshToolsCacheFromInit } = await import('./mcp.js');
const {
  readOnlySource, readOnlySourceMeta, readOnlyBackendRefusal, READ_ONLY_META_KEY,
} = await import('./read-only-mission.js');
const { githubIssueTools } = await import('../bin/read-only-github-mcp.mjs');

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
const GITHUB_SCOPE = { githubIssues: {
  configDir: PROJECT, repository: 'acme/widgets', login: 'acme-triage',
  operations: ['list', 'view', 'create', 'comment'] as const,
} };
const SCOPED = { ...READ_ONLY, meta: readOnlySourceMeta({ job: 'j1' }, GITHUB_SCOPE) };
const IMAGE = { media_type: 'image/gif', data: 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' } as const;

async function launch(agent: string, source?: { channel: string; meta?: unknown }, opts: Parameters<typeof spawnAgent>[3] = {}): Promise<{ spawned: boolean; args: string[]; missionId: string; stdin: string; error?: Error }> {
  const host = getHost();
  const original = host.spawn;
  const originalBin = host.bin;
  const child = fakeChild();
  const seen = { spawned: false, args: [] as string[], missionId: randomUUID(), stdin: '' };
  child.stdin.on('data', (chunk: Buffer) => { seen.stdin += chunk.toString('utf8'); });
  host.spawn = ((_cmd: string, args: string[]) => {
    seen.spawned = true; seen.args = args;
    return child;
  }) as typeof host.spawn;
  host.bin = (name) => name === 'gh' ? join(BIN, process.platform === 'win32' ? 'gh.exe' : 'gh') : originalBin(name);
  try {
    await spawnAgent(agent, 'ping', source, { missionId: seen.missionId, ...opts });
    return seen;
  } catch (error) {
    return { ...seen, error: error as Error };
  } finally {
    host.spawn = original;
    host.bin = originalBin;
    if (!child.killed) child.kill();
  }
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
  assert.equal(readOnlySource(JSON.stringify(readOnlySourceMeta(null))), true);
  assert.equal(readOnlySource(JSON.stringify({ [READ_ONLY_META_KEY]: 'yes' })), false);
  assert.deepEqual(readOnlySource(JSON.stringify(SCOPED.meta)), GITHUB_SCOPE);
  assert.equal(readOnlySource(JSON.stringify({ [READ_ONLY_META_KEY]: { allow: ['Bash'] } })), true);
  assert.equal(readOnlySource('{not json'), false);
  assert.equal(readOnlySource(null), false);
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

test('scoped read-only launch sends inline images while opening only native readers and the requested GitHub issue tools', async () => {
  const run = await launch('claude.reader', SCOPED, { permissionModeOverride: 'bypassPermissions', images: [IMAGE] });
  assert.equal(run.error, undefined);
  assert.ok(run.spawned);
  assert.equal(valueOf(run.args, '--permission-mode'), 'plan');
  assert.ok(run.args.includes('--strict-mcp-config'));
  assert.deepEqual(run.args.filter((arg) => arg.startsWith('--tools')), ['--tools=Read,Glob,Grep']);
  assert.ok(run.args.includes('--restricted'));
  const config = JSON.parse(readFileSync(valueOf(run.args, '--mcp-config')!, 'utf8'));
  assert.deepEqual(Object.keys(config.mcpServers), ['read_only_github']);
  assert.deepEqual(listArg(run.args, '--allowedTools'), GITHUB_SCOPE.githubIssues.operations.map((op) => `mcp__read_only_github__issue_${op}`));
  assert.ok(listArg(run.args, '--disallowedTools').includes('ExitPlanMode'));
  assert.ok(!run.args.includes('--permission-prompt-tool'));
  const turn = JSON.parse(run.stdin);
  const image = turn.message.content.find((block: { type: string }) => block.type === 'image');
  assert.deepEqual(image?.source, { type: 'base64', ...IMAGE });
});

test('a backend without the scoped command lane refuses even a read-only fallback', async () => {
  const run = await launch('claude.reader', SCOPED, { backendOverride: 'codex' });
  assert.equal(run.spawned, false);
  assert.match(run.error?.message ?? '', /cannot restrict read-only missions to the requested commands/);
});

test('GitHub tools fix the repository, verify the account and pass text as literal arguments', async () => {
  const binary = join(BIN, 'gh');
  const token = 'ghp_fake_only_00000000000000000000';
  const calls: string[][] = [];
  const server = githubIssueTools({ ...GITHUB_SCOPE.githubIssues, gh: binary }, async (program: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) => {
    assert.equal(program, binary);
    assert.equal(cwd, PROJECT);
    assert.equal(env.GH_CONFIG_DIR, PROJECT);
    assert.equal(env.GH_HOST, 'github.com');
    assert.equal(env.GITHUB_TOKEN, undefined);
    if (args[0] === 'auth') {
      assert.equal(env.GH_TOKEN, undefined);
      assert.deepEqual(args, ['auth', 'token', '--hostname=github.com', '--user=acme-triage', '--no-refresh']);
      return token;
    }
    assert.equal(env.GH_TOKEN, token);
    if (args[0] === 'api') return 'acme-triage';
    calls.push(args);
    return 'https://github.com/acme/widgets/issues/42\n';
  }, { GH_TOKEN: 'wrong-token', GITHUB_TOKEN: 'another-wrong-token' });
  assert.deepEqual(server.list().map((tool: { name: string }) => tool.name), ['issue_list', 'issue_view', 'issue_create', 'issue_comment']);
  const body = 'Markdown with $() and --body-file=private.txt';
  const operations = [
    ['issue_list', { search: 'canvas freeze' }],
    ['issue_view', { number: 42 }],
    ['issue_create', { title: 'Canvas freeze', body }],
    ['issue_comment', { number: 42, body }],
  ] as const;
  for (const [name, input] of operations) {
    const result = await server.call(name, input);
    assert.equal(result.isError, undefined);
    assert.doesNotMatch(JSON.stringify(result), /ghp_fake/);
  }
  assert.deepEqual(calls, [
    ['issue', 'list', '--repo=github.com/acme/widgets', '--state=all', '--search=canvas freeze'],
    ['issue', 'view', '--repo=github.com/acme/widgets', '42'],
    ['issue', 'create', '--repo=github.com/acme/widgets', '--title=Canvas freeze', `--body=${body}`],
    ['issue', 'comment', '--repo=github.com/acme/widgets', '42', `--body=${body}`],
  ]);
});

test('other commands and extra issue flags are refused before launching any process', async () => {
  for (const [name, input] of [
    ['gh pr create', {}], ['issue_close', { number: 42 }], ['rm', {}], ['Edit', {}],
    ['issue_comment', { number: 42, body: 'A report', editLast: true }],
    ['issue_create', { title: 'Bug', body: 'A report', repo: 'other/repository' }],
    ['issue_list', { search: 'repo:other/repository' }],
    ['issue_view', { number: 'https://github.com/other/repository/issues/1' }],
  ] as const) {
    const server = githubIssueTools({ ...GITHUB_SCOPE.githubIssues, gh: process.execPath },
      async () => assert.fail('refused input must not run a process'));
    assert.equal((await server.call(name, input)).isError, true);
  }
});

test('a token belonging to another GitHub account never reaches an issue command', async () => {
  const calls: string[] = [];
  const server = githubIssueTools({ ...GITHUB_SCOPE.githubIssues, gh: process.execPath }, async (_program: string, args: string[]) => {
    calls.push(args[0]!);
    return args[0] === 'auth' ? 'wrong-account-placeholder' : 'other-maintainer';
  });
  assert.equal((await server.call('issue_create', { title: 'Bug', body: 'A report' })).isError, true);
  assert.deepEqual(calls, ['auth', 'api']);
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
    assert.equal(await codeOf(() => plugin.missions.spawn({ agent: 'codex.reader', mission: 'read', readOnly: GITHUB_SCOPE })), 'override_denied');
    assert.equal(await codeOf(() => plugin.missions.spawn({ agent: 'claude.reader', mission: 'read', readOnly: { allow: ['Bash'] } as never })), 'invalid');
    const request = { agent: 'claude.reader', mission: 'read', readOnly: GITHUB_SCOPE };
    assert.equal(await plugin.missions.spawn({ ...request, images: [IMAGE] }), 'm-ro');
    assert.deepEqual(seen[1]?.readOnly, GITHUB_SCOPE);
    assert.deepEqual(seen[1]?.images, [IMAGE]);
    const oversized = Buffer.concat([Buffer.from(IMAGE.data, 'base64'), Buffer.alloc(8 * 1024 * 1024)]).toString('base64');
    for (const images of [
      null, [null], Array(7).fill(IMAGE), [{ ...IMAGE, media_type: 'image/svg+xml' }],
      [{ ...IMAGE, media_type: 'image/png' }], [{ ...IMAGE, data: '????' }], [{ ...IMAGE, data: oversized }],
    ]) {
      assert.equal(await codeOf(() => plugin.missions.spawn({ ...request, images: images as never })), 'invalid');
    }
    assert.equal(seen.length, 2, 'a refused read-only spawn never reaches the host');
  } finally {
    await root.fiber.dispose();
    resetConfig();
    resetPluginPolicyState();
  }
});
