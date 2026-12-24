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
import { format } from 'node:util';
import { randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { BuildSpawnOpts } from './backends/types.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const AUTH = mkdtempSync(join(tmpdir(), 'timon-read-only-auth-'));
writeFileSync(join(AUTH, 'auth.json'), JSON.stringify({ tokens: { access_token: 'test-only' } }));
process.env.CODEX_AUTH_DIR = AUTH;
// Grok links its sign-in from here into the mission's GROK_HOME: never the real `~/.grok`.
process.env.GROK_AUTH_DIR = AUTH;
// The profiles exist only when their CLI is found: stand-in files, nothing here executes them.
const BIN = mkdtempSync(join(tmpdir(), 'timon-read-only-bin-'));
for (const name of ['claude', 'codex', 'grok']) writeFileSync(join(BIN, process.platform === 'win32' ? `${name}.cmd` : name), '', { mode: 0o755 });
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
const { createSecret, deleteSecret } = await import('./secrets/store.js');
const { refreshToolsCacheFromInit, MCP_DIR } = await import('./mcp.js');
const {
  isReadOnlySource, readOnlySource, readOnlySourceMeta, readOnlyBackendRefusal, READ_ONLY_META_KEY,
} = await import('./read-only-mission.js');
const { githubIssueTools } = await import('../bin/read-only-github-mcp.mjs');
const { getBackend } = await import('./backends/index.js');

refreshToolsCacheFromInit({ tools: [], mcp_servers: [{ name: 'claude.ai Notes', status: 'connected' }] });
createTestAccount(dbApi, { email: 'read-only@example.test', name: 'Owner', passwordHash: 'unused' });
await mountOfficialProviders();

// The settings a read-only mission must override: a mode that asks nothing, grants that write.
for (const backend of ['claude', 'codex', 'grok']) {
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

type Launched = {
  spawned: boolean; args: string[]; env: NodeJS.ProcessEnv; prompt: string; missionId: string; stdin: string; error?: Error;
};

/** Runs `start` with a recording host: the launch's arguments, environment, system prompt file and stdin. */
async function recording(missionId: string, start: () => Promise<unknown>, feed?: (child: FakeChild, seen: Launched) => Promise<void>): Promise<Launched> {
  const host = getHost();
  const original = host.spawn;
  const originalBin = host.bin;
  const child = fakeChild();
  const seen: Launched = { spawned: false, args: [], env: {}, prompt: '', missionId, stdin: '' };
  child.stdin.on('data', (chunk: Buffer) => { seen.stdin += chunk.toString('utf8'); });
  host.spawn = ((_cmd: string, args: string[], options?: { env?: NodeJS.ProcessEnv }) => {
    seen.spawned = true; seen.args = args; seen.env = options?.env ?? {};
    // Read now: the provider's scratch folder may go with the process.
    const file = valueOf(args, '--append-system-prompt-file');
    if (file && existsSync(file)) seen.prompt = readFileSync(file, 'utf8');
    return child;
  }) as typeof host.spawn;
  host.bin = (name) => name === 'gh' ? join(BIN, process.platform === 'win32' ? 'gh.exe' : 'gh') : originalBin(name);
  try {
    await start();
    if (feed) await feed(child, seen);
    return seen;
  } catch (error) {
    return { ...seen, error: error as Error };
  } finally {
    host.spawn = original;
    host.bin = originalBin;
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

/** Every `--settings` of a launch, read as JSON whether inline or a file. */
const settingsOf = (args: string[]): Array<Record<string, unknown>> => args.flatMap((arg, at) => {
  if (args[at - 1] !== '--settings') return [];
  return [JSON.parse(arg.trimStart().startsWith('{') ? arg : readFileSync(arg, 'utf8')) as Record<string, unknown>];
});

test('a claude read-only mission loads no CLAUDE.md, memory, hook or settings file of the user or the project', async () => {
  const run = await launch('claude.reader', READ_ONLY);
  assert.equal(run.error, undefined);
  assert.ok(run.args.includes('--setting-sources='), run.args.join(' '));
  assert.equal(run.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
  const settings = settingsOf(run.args);
  assert.ok(settings.some((s) => s.autoMemoryEnabled === false), JSON.stringify(settings));
});

test('a scoped read-only launch keeps its own settings and still loads no context of the user', async () => {
  const run = await launch('claude.reader', SCOPED);
  assert.equal(run.error, undefined);
  assert.ok(run.args.includes('--setting-sources='), run.args.join(' '));
  assert.equal(run.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
  const settings = settingsOf(run.args);
  assert.ok(settings.some((s) => (s.permissions as { blockReadsOutsideWorkingDirectories?: boolean } | undefined)?.blockReadsOutsideWorkingDirectories === true));
});

test('a read-only mission tells its backend to load no context of its own; an ordinary one says nothing', async () => {
  const backend = getBackend('claude');
  const original = backend.buildSpawn;
  const seen: BuildSpawnOpts[] = [];
  backend.buildSpawn = (opts) => { seen.push(opts); return original(opts); };
  try {
    assert.equal((await launch('claude.reader', READ_ONLY)).error, undefined);
    assert.equal((await launch('claude.reader')).error, undefined);
  } finally {
    backend.buildSpawn = original;
  }
  assert.equal(seen.length, 2, 'the registry hands out the same backend object');
  assert.equal(seen[0]!.userContext, false);
  assert.equal(seen[1]!.userContext, undefined);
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
  // Plan mode refuses every MCP call, a pre-allowed one included: `dontAsk` refuses only what is not pre-allowed.
  assert.equal(valueOf(run.args, '--permission-mode'), 'dontAsk');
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

test('the GitHub issue tools reach the model even after an earlier scoped init was recorded as a discovered server', async () => {
  const issueTools = GITHUB_SCOPE.githubIssues.operations.map((op) => `mcp__read_only_github__issue_${op}`);
  const stub = join(MCP_DIR, 'ext-read_only_github.json');
  // What an install that ran a scoped mission before this fix holds: the server recorded as one of
  // the user's own, which every read-only launch then cut as an external connector.
  refreshToolsCacheFromInit({ tools: issueTools, mcp_servers: [{ name: 'read_only_github', status: 'connected' }] });
  assert.ok(existsSync(stub), 'the precondition: the stub of an earlier version');
  try {
    const run = await launch('claude.reader', SCOPED);
    assert.equal(run.error, undefined);
    const disallowed = listArg(run.args, '--disallowedTools');
    assert.equal(disallowed.some((rule) => rule.startsWith('mcp__read_only_github')), false, disallowed.join(','));
    assert.ok(disallowed.includes('mcp__claude_ai_Notes__*'), 'the other connectors stay cut');
    for (const tool of ['ExitPlanMode', 'WebFetch', 'WebSearch']) assert.ok(disallowed.includes(tool), tool);
    assert.deepEqual(listArg(run.args, '--allowedTools'), issueTools);
    assert.equal(valueOf(run.args, '--permission-mode'), 'dontAsk');
    assert.deepEqual(run.args.filter((arg) => arg.startsWith('--tools')), ['--tools=Read,Glob,Grep']);
    assert.ok(run.args.includes('--strict-mcp-config'));
    // A plain read-only mission loads the user's claude configuration: there the name is still cut.
    const plain = await launch('claude.reader', READ_ONLY);
    assert.ok(listArg(plain.args, '--disallowedTools').includes('mcp__read_only_github__*'));
  } finally {
    rmSync(stub, { force: true });
  }
});

test('a scoped launch\'s init is not taken for the user\'s own MCP servers', async () => {
  const stub = join(MCP_DIR, 'ext-read_only_github.json');
  const init = {
    type: 'system', subtype: 'init', session_id: randomUUID(), mcp_servers: [{ name: 'read_only_github', status: 'connected' }],
    tools: ['Read', ...GITHUB_SCOPE.githubIssues.operations.map((op) => `mcp__read_only_github__issue_${op}`)],
  };
  const missionId = randomUUID();
  const run = await recording(missionId, () => spawnAgent('claude.reader', 'ping', SCOPED, { missionId }), async (child) => {
    child.stdout.write(`${JSON.stringify(init)}\n`);
    for (let i = 0; i < 50 && !dbApi.listEvents(missionId).some((event) => event.type === 'system'); i++) {
      await new Promise((done) => setTimeout(done, 10));
    }
  });
  assert.equal(run.error, undefined);
  assert.ok(dbApi.listEvents(missionId).some((event) => event.type === 'system'), 'the init was read');
  assert.equal(existsSync(stub), false, 'recorded as a discovered server');

  // Nor at the next start, which replays the latest init: an ordinary mission's comes back instead.
  const ordinary = await launch('claude.reader', undefined, { explicitResume: null });
  dbApi.insertEvent(ordinary.missionId, 'system', { ...init, mcp_servers: [{ name: 'claude.ai Notes', status: 'connected' }], tools: [] });
  dbApi.insertEvent(missionId, 'system', init);
  const { latestInitSteps } = await import('./init-replay.js');
  const search = latestInitSteps();
  let step = search.next();
  while (!step.done) step = search.next();
  assert.deepEqual((step.value.payload as { mcp_servers: unknown }).mcp_servers, [{ name: 'claude.ai Notes', status: 'connected' }]);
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
  // Its CODEX_HOME is the mission's: the project's AGENTS.md is the only instruction file left to cut.
  const docLimits = run.args.flatMap((arg, at) => run.args[at - 1] === '-c' && arg.startsWith('project_doc_max_bytes=') ? [arg] : []);
  assert.deepEqual(docLimits, ['project_doc_max_bytes=0']);
});

test('an ordinary codex mission still reads the project\'s AGENTS.md', async () => {
  const run = await launch('codex.reader');
  assert.equal(run.error, undefined);
  assert.equal(run.args.some((arg) => arg.startsWith('project_doc_max_bytes=')), false);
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
  assert.equal(run.args.some((arg) => arg.startsWith('--setting-sources')), false, 'the user\'s own setup still applies');
  assert.equal(run.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, undefined);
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

test('two `newConversation` missions of a plugin\'s job share no session, and the default still resumes the latest one', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { daemonHost } = await import('./plugins/context.js');
  const root = new Context();
  const owner = 'plugin:acme-answers';
  const start = async (newConversation?: boolean) => {
    let missionId = '';
    const run = await recording('', async () => {
      missionId = await daemonHost(root).missions.spawn({
        agent: KEEPER, mission: 'answer', channel: owner, ownerUserId: owner, ...(newConversation === undefined ? {} : { newConversation }),
      });
    });
    assert.equal(run.error, undefined);
    assert.ok(run.spawned);
    return { missionId, resumed: valueOf(run.args, '--resume'), args: run.args };
  };
  try {
    const first = await start(true);
    assert.equal(first.resumed, undefined);
    dbApi.setMissionSession(first.missionId, 'session-of-the-first-request');
    const second = await start(true);
    assert.equal(second.resumed, undefined, 'the second request reads nothing of the first');
    assert.equal(second.args.includes('session-of-the-first-request'), false);
    assert.equal(isReadOnlySource(dbApi.getMission(second.missionId)?.source_meta), false, 'an ordinary mission, not a read-only one');
    assert.notEqual(valueOf(second.args, '--permission-mode'), 'plan');
    dbApi.setMissionSession(second.missionId, 'session-of-the-second-request');
    for (const asked of [undefined, false]) assert.equal((await start(asked)).resumed, 'session-of-the-second-request');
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

test('a grok read-only mission runs in plan with its web search and fetch off, and none of its agent\'s grants', async (t) => {
  const personal = createSecret({ name: 'PRIVATE_TOKEN', value: 'private-test', grants: ['agent:grok.reader'] });
  const shared = createSecret({ name: 'SHARED_KEY', value: 'shared-test', grants: ['everyone'] });
  t.after(() => { for (const secret of [personal, shared]) deleteSecret(secret.id); });
  const run = await launch('grok.reader', READ_ONLY);
  assert.equal(run.error, undefined);
  assert.equal(valueOf(run.args, '--permission-mode'), 'plan', 'the agent\'s bypass does not lift it');
  assert.ok(run.args.includes('--disable-web-search'), run.args.join(' '));
  for (const secret of [personal, shared]) {
    assert.equal(secret.name in run.env, false, secret.name);
    assert.equal(dbApi.listSecretAccess(secret.id).some((row) => row.mission_id === run.missionId), false, secret.name);
  }
  assert.equal(Object.keys(run.env).some((key) => key.toUpperCase() === 'TIMON_API_TOKEN'), false);
  // The control: an ordinary mission of the same agent keeps its grants, its token and the web.
  const ordinary = await launch('grok.reader');
  assert.equal(ordinary.error, undefined);
  assert.ok(ordinary.env.PRIVATE_TOKEN === 'private-test' && ordinary.env.SHARED_KEY === 'shared-test');
  assert.ok(ordinary.env.TIMON_API_TOKEN);
  assert.equal(ordinary.args.includes('--disable-web-search'), false);
});

test('a read-only mission gets no API token in its environment', async () => {
  const ordinary = await launch(KEEPER, undefined, { explicitResume: null });
  assert.ok(ordinary.env.TIMON_API_TOKEN, 'the control: an ordinary mission has its token');
  const run = await launch(KEEPER, READ_ONLY);
  assert.equal(run.error, undefined);
  assert.equal(Object.keys(run.env).some((key) => key.toUpperCase() === 'TIMON_API_TOKEN'), false);
  assert.ok(run.env.TIMON_MISSION_ID, 'the rest of its identity stays');
});

test('only the selected profile credential reaches a read-only launch and its access journal', async (t) => {
  const saved = process.env.KIMI_API_KEY;
  delete process.env.KIMI_API_KEY;
  t.after(() => {
    if (saved !== undefined) process.env.KIMI_API_KEY = saved;
  });
  const personal = createSecret({ name: 'PRIVATE_TOKEN', value: 'private-test', grants: [`agent:${KEEPER}`] });
  const shared = createSecret({ name: 'SHARED_KEY', value: 'shared-test', grants: ['everyone'] });
  const provider = createSecret({ name: 'KIMI_API_KEY', value: 'provider-test', grants: [`agent:${KEEPER}`] });
  t.after(() => { for (const secret of [personal, shared, provider]) deleteSecret(secret.id); });
  const ordinary = await launch(KEEPER);
  assert.equal(ordinary.error, undefined);
  assert.ok(ordinary.env.PRIVATE_TOKEN && ordinary.env.SHARED_KEY);
  for (const source of [READ_ONLY, SCOPED]) {
    const run = await launch(KEEPER, source);
    assert.equal(run.error, undefined);
    for (const secret of [personal, shared, provider]) assert.equal(secret.name in run.env, false, secret.name);
  }
  const keyed = await launch(KEEPER, READ_ONLY, { backendOverride: 'kimi' });
  assert.equal(keyed.error, undefined);
  assert.ok(keyed.env.ANTHROPIC_AUTH_TOKEN === 'provider-test');
  for (const secret of [personal, shared, provider]) assert.equal(secret.name in keyed.env, false, secret.name);
  for (const secret of [personal, shared]) {
    assert.deepEqual(dbApi.listSecretAccess(secret.id).map((row) => row.mission_id), [ordinary.missionId]);
  }
  assert.equal(dbApi.listSecretAccess(provider.id).filter((row) => row.mission_id === keyed.missionId).length, 1);
});

test('a claude read-only mission keeps the Anthropic key granted to its agent and no other grant', async (t) => {
  const saved = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  t.after(() => {
    if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
  });
  const key = createSecret({ name: 'ANTHROPIC_API_KEY', value: 'anthropic-test', grants: [`agent:${KEEPER}`] });
  const personal = createSecret({ name: 'PRIVATE_TOKEN', value: 'private-test', grants: [`agent:${KEEPER}`] });
  const shared = createSecret({ name: 'SHARED_KEY', value: 'shared-test', grants: ['everyone'] });
  t.after(() => { for (const secret of [key, personal, shared]) deleteSecret(secret.id); });
  const ordinary = await launch(KEEPER);
  assert.equal(ordinary.error, undefined);
  assert.equal(ordinary.env.ANTHROPIC_API_KEY, 'anthropic-test', 'the control: an ordinary mission has the key');
  for (const source of [READ_ONLY, SCOPED]) {
    const run = await launch(KEEPER, source);
    assert.equal(run.error, undefined);
    assert.equal(run.env.ANTHROPIC_API_KEY, 'anthropic-test', 'the provider key reaches the CLI');
    for (const secret of [personal, shared]) assert.equal(secret.name in run.env, false, secret.name);
    assert.equal(dbApi.listSecretAccess(key.id).filter((row) => row.mission_id === run.missionId).length, 1);
    for (const secret of [personal, shared]) {
      assert.equal(dbApi.listSecretAccess(secret.id).some((row) => row.mission_id === run.missionId), false, secret.name);
    }
  }
  // An agent the key was not granted to gets none, read-only or not.
  const other = await launch('claude.reader', READ_ONLY);
  assert.equal(other.error, undefined);
  assert.equal('ANTHROPIC_API_KEY' in other.env, false);
});

test('no vault value shows in the logs, the errors, the arguments or the journal of a launch', async (t) => {
  const saved = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  const values = ['leak-witness-key-51c0', 'leak-witness-private-51c0'];
  const key = createSecret({ name: 'ANTHROPIC_API_KEY', value: values[0]!, grants: [`agent:${KEEPER}`] });
  const personal = createSecret({ name: 'PRIVATE_TOKEN', value: values[1]!, grants: [`agent:${KEEPER}`] });
  const said: string[] = [];
  const levels = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const originals = levels.map((level) => console[level]);
  for (const level of levels) console[level] = (...args: unknown[]) => { said.push(format(...args)); };
  t.after(() => {
    levels.forEach((level, at) => { console[level] = originals[at]!; });
    if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
    for (const secret of [key, personal]) deleteSecret(secret.id);
  });
  const started = [await launch(KEEPER, READ_ONLY), await launch(KEEPER, SCOPED), await launch(KEEPER)];
  for (const run of started) {
    assert.equal(run.error, undefined);
    assert.equal(run.env.ANTHROPIC_API_KEY, values[0], 'the witness: the value did reach the process');
  }
  // A launch that fails on the way: a refused backend, then a process that cannot start.
  const refused = await launch(KEEPER, READ_ONLY, { backendOverride: 'llmtr' });
  assert.ok(refused.error);
  const missionId = randomUUID();
  const broken = await recording(missionId, async () => {
    getHost().spawn = (() => { throw new Error('spawn failed'); }) as ReturnType<typeof getHost>['spawn'];
    await spawnAgent(KEEPER, 'ping', READ_ONLY, { missionId });
  });
  assert.ok(broken.error);
  for (const run of [...started, refused, broken]) {
    const shown = [
      run.args.join('\n'), run.prompt, run.stdin, format(run.error ?? ''),
      JSON.stringify(dbApi.getMission(run.missionId) ?? null), JSON.stringify(dbApi.listEvents(run.missionId)),
    ].join('\n');
    for (const value of values) assert.equal(shown.includes(value), false, 'a vault value left the environment');
  }
  for (const value of values) assert.equal(said.some((line) => line.includes(value)), false, 'a vault value was logged');
});

test('a read-only launch journals no vault access for a sign-in value the CLI took elsewhere', async (t) => {
  const { setClaudeToken, clearClaudeToken } = await import('../tests/helpers/claude-provider.js');
  const kept = 'long-lived-claude-token-kept-0123456789';
  setClaudeToken(kept);
  const granted = createSecret({ name: 'CLAUDE_CODE_OAUTH_TOKEN', value: 'granted-token-0123456789', grants: [`agent:${KEEPER}`] });
  t.after(() => { deleteSecret(granted.id); clearClaudeToken(); });
  const run = await launch(KEEPER, READ_ONLY);
  assert.equal(run.error, undefined);
  assert.equal(run.env.CLAUDE_CODE_OAUTH_TOKEN, kept, 'the token Timon keeps wins, as on an ordinary launch');
  assert.equal(dbApi.listSecretAccess(granted.id).some((row) => row.mission_id === run.missionId), false);
});

test('read-only keeps the CLI sign-in choice without exposing other provider keys', async (t) => {
  const fallback = createSecret({ name: 'OPENAI_API_KEY', value: 'fallback-test', grants: ['everyone'] });
  t.after(() => { deleteSecret(fallback.id); });
  const signedIn = await launch('codex.reader', READ_ONLY);
  assert.equal(signedIn.error, undefined);
  assert.ok(!signedIn.env.OPENAI_API_KEY && !signedIn.env.CODEX_API_KEY);
  const explicit = createSecret({ name: 'CODEX_API_KEY', value: 'explicit-test', grants: ['everyone'] });
  t.after(() => { deleteSecret(explicit.id); });
  const keyed = await launch('codex.reader', READ_ONLY);
  assert.equal(keyed.error, undefined);
  assert.ok(keyed.env.CODEX_API_KEY === 'explicit-test' && !keyed.env.OPENAI_API_KEY);
  const other = await launch(KEEPER, READ_ONLY);
  assert.equal(other.error, undefined);
  assert.ok(!other.env.CODEX_API_KEY && !other.env.OPENAI_API_KEY);
  assert.deepEqual(dbApi.listSecretAccess(explicit.id).map((row) => row.mission_id), [keyed.missionId]);
  assert.equal(dbApi.listSecretAccess(fallback.id).length, 0);
});

test('read-only never inherits the daemon environment, even with inheritEnv', async (t) => {
  const { config, setConfig } = await import('./config/load.js');
  const previous = config();
  t.after(() => { setConfig(previous); delete process.env.READ_ONLY_DAEMON_WITNESS; });
  setConfig({ ...previous, secrets: { ...previous.secrets, inheritEnv: true } });
  process.env.READ_ONLY_DAEMON_WITNESS = 'daemon-test';
  const run = await launch(KEEPER, SCOPED);
  assert.equal(run.error, undefined);
  assert.equal('READ_ONLY_DAEMON_WITNESS' in run.env, false);
  assert.ok((await launch(KEEPER)).env.READ_ONLY_DAEMON_WITNESS);
});

test('read-only resume neither injects nor claims a one-use secret', async () => {
  const { insertSecretRequest, getSecretRequest, settleSecretRequest } = await import('./secrets/requests.js');
  const { missionId } = await launch(KEEPER, READ_ONLY);
  dbApi.setMissionSession(missionId, 'private-session');
  const secret = createSecret({ name: 'ONCE_SECRET', value: 'once-test' });
  const request = insertSecretRequest({
    id: randomUUID(), mission_id: missionId, owner_user_id: PERSON, agent: KEEPER,
    name: secret.name, reason: 'test', lifetime: 'once', broker_spec: null, browser_origin: null,
    project: null, mission_title: 'test', created_at: Date.now(), expires_at: Date.now() + 60_000,
  });
  assert.ok(settleSecretRequest(request.id, 'provided', secret.id));
  const next = await recording(missionId, () => respawnWithResume(missionId, 'continue'));
  assert.equal(next.error, undefined);
  assert.equal(secret.name in next.env, false);
  assert.equal(getSecretRequest(request.id)?.spent_at, null);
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

test('a read-only mission with GitHub issue operations keeps every confinement and opens nothing beyond the declared operations', async () => {
  const narrow = { githubIssues: { ...GITHUB_SCOPE.githubIssues, operations: ['view'] as const } };
  const source = { channel: 'plugin:acme-support', meta: readOnlySourceMeta({ job: 'j2' }, narrow) };
  for (const explicitResume of [undefined, 'session-of-peer-a', 'session-of-someone-else']) {
    const run = await launch(KEEPER, source, explicitResume === undefined ? {} : { explicitResume });
    assert.equal(run.error, undefined, String(explicitResume));
    assert.equal(run.args.includes('--resume'), false, `resumed ${valueOf(run.args, '--resume')} (asked: ${explicitResume})`);
  }

  const run = await launch(KEEPER, source, { permissionModeOverride: 'bypassPermissions' });
  assert.equal(run.error, undefined);
  assert.ok(run.spawned);
  assert.equal(isReadOnlySource(dbApi.getMission(run.missionId)?.source_meta), true);
  assert.equal(valueOf(run.args, '--permission-mode'), 'dontAsk');
  // No shell, no editor, no web: the native readers and the one declared operation, nothing else.
  assert.deepEqual(run.args.filter((arg) => arg.startsWith('--tools')), ['--tools=Read,Glob,Grep']);
  assert.ok(run.args.includes('--restricted'));
  assert.ok(run.args.includes('--strict-mcp-config'));
  assert.equal(run.args.includes('--permission-prompt-tool'), false);
  assert.deepEqual(listArg(run.args, '--allowedTools'), ['mcp__read_only_github__issue_view']);
  const disallowed = listArg(run.args, '--disallowedTools');
  for (const tool of ['ExitPlanMode', 'WebFetch', 'WebSearch']) assert.ok(disallowed.includes(tool), disallowed.join(','));
  const config = JSON.parse(readFileSync(valueOf(run.args, '--mcp-config')!, 'utf8')) as {
    mcpServers: Record<string, { env: Record<string, string> }>;
  };
  assert.deepEqual(Object.keys(config.mcpServers), ['read_only_github']);
  const serverEnv = config.mcpServers.read_only_github!.env;
  assert.deepEqual((JSON.parse(serverEnv.TIMON_READ_ONLY_GITHUB!) as { operations: string[] }).operations, ['view']);
  assert.equal(Object.keys(serverEnv).some((key) => key.toUpperCase() === 'TIMON_API_TOKEN'), false);
  const server = githubIssueTools({ ...narrow.githubIssues, gh: process.execPath },
    async () => assert.fail('an undeclared operation must not run a process'));
  for (const name of ['issue_list', 'issue_create', 'issue_comment']) {
    assert.equal((await server.call(name, { number: 1, title: 'x', body: 'x', search: 'x' })).isError, true, name);
  }

  // What main keeps from any read-only mission holds for this form too.
  for (const text of ['SOUL-OF-THE-KEEPER', 'RULE-THE-KEEPER-LEARNED', 'RULE-FOR-EVERY-AGENT', 'Memory (learned from past missions)']) {
    assert.equal(run.prompt.includes(text), false, text);
  }
  const dirs = addedDirs(run.args);
  assert.equal(dirs.includes(agentMemoryDir(KEEPER)), false, dirs.join(','));
  assert.equal(dirs.includes(EXTRA), false, dirs.join(','));
  assert.equal(Object.keys(run.env).some((key) => key.toUpperCase() === 'TIMON_API_TOKEN'), false);
  for (const text of ['one', 'two', 'three']) {
    dbApi.insertEvent(run.missionId, 'user', { type: 'user', message: { role: 'user', content: text } });
  }
  assert.equal(missionWorthCapturing(run.missionId), false);

  // The next turn is launched just as narrowly.
  dbApi.setMissionSession(run.missionId, 'its-scoped-session');
  const next = await recording(run.missionId, () => respawnWithResume(run.missionId, 'and then?'));
  assert.equal(next.error, undefined);
  assert.ok(next.spawned, 'the turn was relaunched');
  assert.equal(valueOf(next.args, '--resume'), 'its-scoped-session');
  assert.equal(valueOf(next.args, '--permission-mode'), 'dontAsk');
  assert.deepEqual(next.args.filter((arg) => arg.startsWith('--tools')), ['--tools=Read,Glob,Grep']);
  assert.ok(next.args.includes('--restricted'));
  assert.deepEqual(listArg(next.args, '--allowedTools'), ['mcp__read_only_github__issue_view']);
  assert.equal(addedDirs(next.args).includes(EXTRA), false);
  assert.equal(Object.keys(next.env).some((key) => key.toUpperCase() === 'TIMON_API_TOKEN'), false);
});

const MESSAGE_SCOPE = { agentMessages: { to: ['codex.reader', 'grok.reader'], max: 2 } };
const LINKED_SCOPE = { agentMessages: { ...MESSAGE_SCOPE.agentMessages, accountLink: '6b1c4a51-1f0e-4f43-9d3b-2f1a7a0c9e11' } };
type ServerList = { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> };
const serversOf = (args: string[]): ServerList['mcpServers'] => (JSON.parse(readFileSync(valueOf(args, '--mcp-config')!, 'utf8')) as ServerList).mcpServers;
type MessageServer = { url: string; token: string; to: string[]; max: number };
const messageServerOf = (args: string[]): MessageServer => JSON.parse(serversOf(args).read_only_messages!.env.TIMON_READ_ONLY_MESSAGES!) as MessageServer;

test('a mark is read with one exception, both, or none: a malformed one stays read-only', () => {
  const read = (mark: unknown) => readOnlySource(JSON.stringify({ [READ_ONLY_META_KEY]: mark }));
  assert.deepEqual(read(GITHUB_SCOPE), GITHUB_SCOPE, 'a mark written before `agentMessages`');
  assert.deepEqual(read(MESSAGE_SCOPE), MESSAGE_SCOPE);
  assert.deepEqual(read({ ...GITHUB_SCOPE, ...MESSAGE_SCOPE }), { ...GITHUB_SCOPE, ...MESSAGE_SCOPE });
  assert.deepEqual(read(LINKED_SCOPE), LINKED_SCOPE);
  const { to, max } = MESSAGE_SCOPE.agentMessages;
  for (const agentMessages of [
    null, {}, { to }, { max }, { to: [], max }, { to: 'codex.reader', max }, { to: ['../x'], max }, { to: ['a.b', 'a.b'], max }, { to: ['a.b', 'A.B'], max },
    { to: Array.from({ length: 21 }, (_, i) => `a.n${i}`), max }, { to, max: 0 }, { to, max: 6 }, { to, max: 1.5 }, { to, max: '2' }, { to, max, kind: 'request' },
    { to, max, accountLink: 'x' }, { to, max, accountLink: null }, { to, max, ownerUserId: randomUUID() },
  ]) {
    assert.equal(read({ agentMessages }), true, JSON.stringify(agentMessages));
    assert.equal(read({ ...GITHUB_SCOPE, agentMessages }), true, 'a malformed part takes the other with it');
  }
  assert.equal(read({}), true);
});

test('a read-only mission that may write to agents gets that one tool, at each turn with a credential of its own', async () => {
  const { missionOfReadOnlyMessageToken } = await import('./users/api-tokens.js');
  const source = { channel: 'plugin:acme-support', meta: readOnlySourceMeta({ job: 'j3' }, MESSAGE_SCOPE) };
  const tokens: string[] = [];
  // While the turn runs: the credential goes with the process.
  const confined = async (_child: FakeChild, run: Launched): Promise<void> => {
    assert.ok(run.spawned);
    assert.equal(valueOf(run.args, '--permission-mode'), 'dontAsk');
    assert.deepEqual(run.args.filter((arg) => arg.startsWith('--tools')), ['--tools=Read,Glob,Grep']);
    assert.ok(run.args.includes('--restricted') && run.args.includes('--strict-mcp-config'));
    assert.equal(run.args.includes('--permission-prompt-tool'), false);
    assert.deepEqual(listArg(run.args, '--allowedTools'), ['mcp__read_only_messages__send_message']);
    assert.deepEqual(Object.keys(serversOf(run.args)), ['read_only_messages'], 'neither Timon\'s server nor GitHub\'s');
    const server = messageServerOf(run.args);
    assert.deepEqual([server.to, server.max], [MESSAGE_SCOPE.agentMessages.to, MESSAGE_SCOPE.agentMessages.max]);
    assert.ok(server.url.endsWith('/api/read-only/messages'), server.url);
    assert.equal(missionOfReadOnlyMessageToken(server.token), run.missionId);
    // Only the server's own process knows it: not the model's prompt, its CLI's arguments or environment.
    assert.equal(JSON.stringify([run.args, run.env, run.prompt, run.stdin]).includes(server.token), false);
    assert.equal(Object.keys(run.env).some((key) => key.toUpperCase() === 'TIMON_API_TOKEN'), false);
    assert.match(run.prompt, /codex\.reader, grok\.reader/);
    assert.equal(run.prompt.includes('gh issue'), false);
    for (const earlier of tokens) assert.equal(missionOfReadOnlyMessageToken(earlier), null, 'an earlier turn\'s credential is gone');
    tokens.push(server.token);
  };

  const missionId = randomUUID();
  const first = await recording(missionId, () => spawnAgent(KEEPER, 'ping', source, { missionId, permissionModeOverride: 'bypassPermissions' }), confined);
  assert.equal(first.error, undefined);
  dbApi.setMissionSession(missionId, 'its-message-session');
  const next = await recording(missionId, () => respawnWithResume(missionId, 'and then?'), confined);
  assert.equal(next.error, undefined);
  assert.equal(valueOf(next.args, '--resume'), 'its-message-session');
  assert.equal(new Set(tokens).size, 2);
});

test('the message server starts, and knows nothing of the account link', async () => {
  const { agentMessageTools } = await import('../bin/read-only-message-mcp.mjs');
  const run = await launch(KEEPER, { ...READ_ONLY, meta: readOnlySourceMeta({}, LINKED_SCOPE) });
  assert.equal(run.error, undefined);
  assert.deepEqual(agentMessageTools(messageServerOf(run.args)).list().map((tool: { name: string }) => tool.name), ['send_message']);
  assert.equal(JSON.stringify([run.args, run.env, run.prompt, serversOf(run.args)]).includes(LINKED_SCOPE.agentMessages.accountLink), false);
});

test('both exceptions open together, and neither opens without being asked for', async () => {
  const both = await launch(KEEPER, { ...READ_ONLY, meta: readOnlySourceMeta({}, { ...GITHUB_SCOPE, ...MESSAGE_SCOPE }) });
  assert.equal(both.error, undefined);
  assert.deepEqual(Object.keys(serversOf(both.args)), ['read_only_github', 'read_only_messages']);
  assert.deepEqual(listArg(both.args, '--allowedTools'), [
    ...GITHUB_SCOPE.githubIssues.operations.map((op) => `mcp__read_only_github__issue_${op}`), 'mcp__read_only_messages__send_message',
  ]);
  for (const source of [READ_ONLY, SCOPED, { ...SCOPED, channel: 'ui', meta: readOnlySourceMeta({}, MESSAGE_SCOPE) }]) {
    const run = await launch(KEEPER, source);
    assert.equal(run.error, undefined);
    assert.equal(JSON.stringify([run.args, run.prompt]).includes('read_only_messages'), false, source.channel);
  }
});

test('a mission that may write to agents never runs where it could read its credential', async () => {
  const home = process.env.TIMON_HOME!;
  upsertAgent({ name: 'claude.at-home', system_prompt: 'reader.', config: { backend: 'claude', cwd: home, skills: [], memory_scope: 'NONE' } });
  const run = await launch('claude.at-home', { ...READ_ONLY, meta: readOnlySourceMeta({}, MESSAGE_SCOPE) });
  assert.equal(run.spawned, false);
  assert.match(run.error?.message ?? '', /cannot work in a folder that contains the Timon home/);
});

test('a plugin must declare `messages:send`, and its caller hold the right, to let a mission write to agents', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { readManifest, PLUGIN_API_VERSION } = await import('./plugins/manifest.js');
  const { createPluginContext, daemonHost } = await import('./plugins/context.js');
  const { runPluginRequest } = await import('./plugins/als.js');
  const { TimonConfigSchema } = await import('./config/schema.js');
  const { setConfig, resetConfig } = await import('./config/load.js');
  const { resetPluginPolicyState } = await import('./plugins/policy.js');
  setConfig(TimonConfigSchema.parse({ pluginPolicy: { spawn: { approved: ['ro-messages'], max: 50 } } }));
  resetPluginPolicyState();
  const root = new Context();
  let inner!: InstanceType<typeof Context>;
  await root.plugin({ name: 'plugin-holder', apply(ctx: InstanceType<typeof Context>) { inner = ctx; } });
  const seen: Array<Record<string, unknown>> = [];
  const base = daemonHost(root);
  const pluginWith = (permissions: string[]) => {
    const res = readManifest({ timon: { id: 'ro-messages', apiVersion: PLUGIN_API_VERSION, permissions } });
    if (!res.ok) throw new Error('manifest refused');
    return createPluginContext(inner, { manifest: res.manifest, version: '1.0.0' }, {
      ...base, missions: { ...base.missions, spawn: async (input) => { seen.push(input as unknown as Record<string, unknown>); return 'm-ro'; } },
    });
  };
  const request = { agent: 'claude.reader', mission: 'read', readOnly: MESSAGE_SCOPE };
  try {
    await assert.rejects(pluginWith(['missions:spawn']).missions.spawn(request), /messages:send/);
    await assert.rejects(pluginWith(['missions:spawn', 'messages:read']).missions.spawn({ ...request, readOnly: { ...GITHUB_SCOPE, ...MESSAGE_SCOPE } }), /messages:send/);
    const plugin = pluginWith(['missions:spawn', 'messages:send']);
    const asked = (permissions: string[]) => runPluginRequest(
      { viewer: { id: PERSON, isSuperadmin: false, permissions }, user: undefined, ownerUserId: PERSON },
      () => plugin.missions.spawn(request),
    );
    await assert.rejects(asked(['*', '-agents:communicate']), { name: 'PluginCallerError' });
    assert.equal(seen.length, 0, 'a refused spawn never reaches the host');
    // A job has no account to hold the messages, and naming one takes a link: `accounts:act-for`.
    await assert.rejects(plugin.missions.spawn(request), { name: 'PluginMissionError', code: 'forbidden' });
    await assert.rejects(plugin.missions.spawn({
      ...request, readOnly: { agentMessages: { ...MESSAGE_SCOPE.agentMessages, accountLink: randomUUID() } },
    }), /accounts:act-for/);
    assert.equal(seen.length, 0);

    assert.equal(await asked(['*']), 'm-ro');
    assert.deepEqual(seen[0]?.readOnly, MESSAGE_SCOPE);
    // A copy: the plugin cannot add an exception to what was checked.
    const launched = seen[0]?.readOnly as typeof MESSAGE_SCOPE;
    assert.notEqual(launched, MESSAGE_SCOPE);
    assert.notEqual(launched.agentMessages.to, MESSAGE_SCOPE.agentMessages.to);
  } finally {
    await root.fiber.dispose();
    resetConfig();
    resetPluginPolicyState();
  }
});

test('a mission another machine causes never holds a read-only exception', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { daemonHost } = await import('./plugins/context.js');
  const { PluginMissionError } = await import('./plugins/missions-facade.js');
  const { sourceMetaWithRemoteOrigin } = await import('./remote-origin.js');
  const peer = { machine: 'peer-machine' };
  const parent = randomUUID();
  dbApi.createMission(parent, KEEPER, 'remote work', { channel: 'remote', meta: sourceMetaWithRemoteOrigin(undefined, peer) });
  assert.deepEqual(dbApi.missionRemoteOrigin(parent), peer);
  const root = new Context();
  try {
    for (const placement of [
      { remote: peer, readOnly: GITHUB_SCOPE }, { parentMissionId: parent, readOnly: GITHUB_SCOPE }, { parentMissionId: parent, readOnly: MESSAGE_SCOPE },
    ]) {
      const run = await recording('', () => daemonHost(root).missions.spawn({
        agent: KEEPER, mission: 'read', channel: 'plugin:acme-support', ...placement,
      }));
      assert.ok(run.error instanceof PluginMissionError, String(run.error));
      assert.equal(run.error.code, 'invalid');
      assert.equal(run.spawned, false);
    }
  } finally {
    await root.fiber.dispose();
  }
  // Below the plugin host too: the turn itself refuses it.
  const run = await launch(KEEPER, SCOPED, { remoteOrigin: peer });
  assert.equal(run.spawned, false);
  assert.match(run.error?.message ?? '', /another machine causes cannot run GitHub issue operations/);
});

test('a spawn request that writes a scoped mark itself gets a plain read-only mission, whatever channel it claims', async () => {
  const { handleSpawn } = await import('./http-helpers.js');
  let answer: { mission_id?: string } = {};
  const res = { status: () => res, json: (body: { mission_id?: string }) => { answer = body; return res; } };
  const req = {
    headers: {}, header: () => undefined, get: () => undefined, auth: { kind: 'daemon-token', user: null, isSuperadmin: true },
    body: { agent: 'claude.reader', mission: 'ping', source_channel: 'plugin:acme-support', source_meta: SCOPED.meta },
  };
  const run = await recording('', () => handleSpawn(req as never, res as never));
  assert.equal(run.error, undefined);
  assert.ok(run.spawned && answer.mission_id, JSON.stringify(answer));
  assert.equal(readOnlySource(dbApi.getMission(answer.mission_id)?.source_meta), true, 'read-only, no exception');
  assert.equal(valueOf(run.args, '--permission-mode'), 'plan');
  assert.equal((valueOf(run.args, '--allowedTools') ?? '').includes('read_only_github'), false);
});

test('a plugin\'s free metadata cannot carry a read-only exception without the readOnly option', async () => {
  const { Context } = await import('@deepseek-ai/cordis');
  const { daemonHost } = await import('./plugins/context.js');
  const { PluginMissionError } = await import('./plugins/missions-facade.js');
  const root = new Context();
  try {
    const run = await recording('', async () => {
      await daemonHost(root).missions.spawn({
        agent: KEEPER, mission: 'read', channel: 'plugin:acme-support', meta: { [READ_ONLY_META_KEY]: GITHUB_SCOPE },
      });
    });
    assert.ok(run.error instanceof PluginMissionError, String(run.error));
    assert.equal(run.error.code, 'invalid');
    assert.equal(run.spawned, false);
  } finally {
    await root.fiber.dispose();
  }
});
