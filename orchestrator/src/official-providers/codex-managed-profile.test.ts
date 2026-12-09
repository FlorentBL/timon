/**
 * SECURITY — issue #243, TODO #1288: a plugin's Responses profile on the official Codex provider.
 *
 * The plugin brings an endpoint and a short-lived bearer token through an async `env` resolver. The
 * official provider launches its own CLI for it; the plugin supplies the value of `providerConfig.envKey`
 * and nothing else. What must not move: the profile stays third party (no Timon token, no vault slice,
 * no sign-in folder, no subscription), `ctx.host.exec` still refuses `codex`, and the token appears in
 * no error and no log. A profile that would run `codex` or `claude` without qualifying is diagnosed at
 * registration.
 *
 * Real registry, the real Codex provider mounted as the loader mounts it, a launch through `spawnAgent`
 * with a recording host.
 */
import '../test-home.js';
import '../../tests/helpers/unfenced.js';
import '../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { Context } from '@deepseek-ai/cordis';
import type { BackendLaunchContext, RegisteredProfile } from '../backends/types.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
// The ChatGPT sign-in the CLI would find: a stand-in the managed profile must never be handed.
const SUBSCRIPTION = 'subscription-witness-c41e';
const AUTH = mkdtempSync(join(tmpdir(), 'timon-codex-auth-'));
writeFileSync(join(AUTH, 'auth.json'), JSON.stringify({ tokens: { access_token: SUBSCRIPTION } }));
process.env.CODEX_AUTH_DIR = AUTH;
process.on('exit', () => rmSync(AUTH, { recursive: true, force: true }));
const BIN = mkdtempSync(join(tmpdir(), 'timon-codex-bin-'));
writeFileSync(join(BIN, 'codex'), '', { mode: 0o755 });
process.env.PATH = `${BIN}${delimiter}${process.env.PATH ?? ''}`;
process.on('exit', () => rmSync(BIN, { recursive: true, force: true }));

const { mountOfficialProviders } = await import('../../tests/helpers/official-providers.js');
const { getHost } = await import('../host/index.js');
const { spawnAgent, upsertAgent } = await import('../agent.js');
const { dbApi } = await import('../db.js');
const { seal } = await import('../secrets/box.js');
const { resolveMasterKey } = await import('../secrets/key.js');
const { activeProfiles, backendTrust, inactiveProfiles, isManagedProfileLaunch, isProductBackend } = await import('../backends/registry.js');
const { RESOLVER_FAILED } = await import('../backends/credentials.js');
const { readManifest } = await import('../plugins/manifest.js');
const { createPluginContext, daemonHost } = await import('../plugins/context.js');
const { resolveIsolation } = await import('../host/isolation.js');
const { TimonConfigSchema } = await import('../config/schema.js');

/** The gateway's short-lived bearer token: it must reach the CLI's environment, and nowhere else. */
const TOKEN = 'oidc-token-witness-7f3a9c';
const ENV_KEY = 'BACKEND_EXAMPLE_OIDC_TOKEN';
const VAULT_VALUE = 'vault-value-managed-witness';

{
  const key = resolveMasterKey({ keyring: null });
  const row = dbApi.createSecret({ name: 'VAULT_MANAGED_WITNESS', value_enc: 'placeholder', mode: 'inject' });
  dbApi.updateSecret(row.id, { value_enc: seal(VAULT_VALUE, key, { secretId: row.id, name: 'VAULT_MANAGED_WITNESS' }) });
  dbApi.addSecretGrant(row.id, 'global');
}

assert.ok((await mountOfficialProviders()).includes('provider-codex'));

/** Every line the daemon wrote to its console while the tests ran: the token must be in none. */
const logged: string[] = [];
for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    logged.push(args.map((arg) => (arg instanceof Error ? `${arg.message}\n${arg.stack ?? ''}` : String(arg))).join(' '));
    original(...args);
  };
}

function pluginContext(pluginId: string, apiVersion: number, permissions: string[] = ['backends:register']) {
  const res = readManifest({ timon: { id: pluginId, apiVersion, kind: 'provider', permissions } });
  assert.equal(res.ok, true, res.ok ? '' : res.message);
  if (!res.ok) throw new Error('unreachable');
  return createPluginContext(new Context(), { manifest: res.manifest, version: '1.0.0' }, daemonHost());
}

/** What the plugin's resolver answers to a MISSION; a probe always gets the token (the profile stays offered). */
let mode: 'token' | 'extra' | 'throws' | 'missing' = 'token';
const resolver = async (launch?: BackendLaunchContext): Promise<Record<string, string>> => {
  await Promise.resolve();
  if (launch?.kind !== 'mission' || mode === 'token') return { [ENV_KEY]: TOKEN };
  if (mode === 'extra') return { [ENV_KEY]: TOKEN, CODEX_HOME: join(tmpdir(), TOKEN) };
  if (mode === 'throws') throw new Error(`gateway refused the refresh of ${TOKEN}`);
  return {};
};

function managedProfile(overrides: Partial<RegisteredProfile> = {}): RegisteredProfile {
  return {
    id: 'example-oidc',
    dialect: 'codex',
    label: 'Example OIDC gateway',
    providerConfig: { id: 'example-oidc', name: 'Example OIDC', baseUrl: 'https://gateway.example.com/v1', envKey: ENV_KEY, wireApi: 'responses' },
    env: resolver,
    defaultModel: 'example-model',
    models: [{ slug: 'example-model', label: 'Example model' }],
    ...overrides,
  };
}

const plugin = pluginContext('example-oidc-plugin', 28);
plugin.backends.registerProfile(managedProfile());

upsertAgent({
  name: 'oidc.witness',
  system_prompt: 'witness — does nothing.',
  config: { backend: 'example-oidc', cwd: tmpdir(), skills: [], memory_scope: 'NONE' },
});

type FakeChild = ChildProcessWithoutNullStreams & { killed: boolean };

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.pid = 4246;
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

type Launch = { started: boolean; cmd: string; args: string[]; env: NodeJS.ProcessEnv; error: unknown; dispose: () => void };

async function launch(): Promise<Launch> {
  const host = getHost();
  const original = host.spawn;
  const child = fakeChild();
  const seen: Launch = { started: false, cmd: '', args: [], env: {}, error: null, dispose: () => { if (!child.killed) child.kill(); } };
  host.spawn = ((cmd: string, args: string[], opts?: { env?: NodeJS.ProcessEnv }) => {
    Object.assign(seen, { started: true, cmd, args, env: (opts?.env ?? {}) as NodeJS.ProcessEnv });
    return child;
  }) as typeof host.spawn;
  try {
    await spawnAgent('oidc.witness', 'ping');
  } catch (err) {
    seen.error = err;
  } finally {
    host.spawn = original;
  }
  return seen;
}

/** Everything an error carries that a person or a log could read. */
function errorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  return [err.message, err.stack ?? '', JSON.stringify(err), String((err as { cause?: unknown }).cause ?? '')].join('\n');
}

test('the profile registers as a managed Responses profile: offered, launched as the provider\'s, still third party', () => {
  assert.ok(activeProfiles().some(({ profile }) => profile.id === 'example-oidc'), JSON.stringify(inactiveProfiles()));
  assert.equal(backendTrust('example-oidc'), 'third-party', 'no mission token, no vault: the trust does not move');
  assert.equal(isProductBackend('example-oidc'), false);
  assert.equal(isManagedProfileLaunch('example-oidc'), true);
});

test('a mission starts the official CLI with the token under envKey, and nothing of the product\'s credentials', async () => {
  mode = 'token';
  const run = await launch();
  try {
    assert.equal(run.error, null, errorText(run.error));
    assert.equal(run.cmd, join(BIN, 'codex'), 'the provider\'s own program, resolved and pinned');
    assert.equal(run.env[ENV_KEY], TOKEN, 'the token, where the CLI reads it');
    assert.equal(run.env.VAULT_MANAGED_WITNESS, undefined, 'no vault slice');
    assert.ok(!run.env.TIMON_API_TOKEN, 'no Timon token for a third party\'s profile');
    assert.equal(run.args.join(' ').includes(TOKEN), false, 'never in argv');
    const home = run.env.CODEX_HOME!;
    assert.ok(home, 'a per-mission CODEX_HOME');
    const toml = readFileSync(join(home, 'config.toml'), 'utf8');
    assert.match(toml, /^model_provider = "example-oidc"/m);
    assert.match(toml, /\[model_providers\.example-oidc\]/);
    assert.match(toml, new RegExp(`env_key = "${ENV_KEY}"`));
    assert.match(toml, /wire_api = "responses"/);
    assert.equal(toml.includes(TOKEN), false, 'the file names the variable, never the token');
    assert.equal(existsSync(join(home, 'auth.json')), false, 'the ChatGPT sign-in is never linked');
    assert.equal(JSON.stringify(run.env).includes(SUBSCRIPTION), false, 'nor read into the environment');
  } finally {
    run.dispose();
  }
});

test('its missions keep no sign-in folder: `.codex` is masked for them as for any other backend', () => {
  const cfg = TimonConfigSchema.parse({});
  const home = join(tmpdir(), 'managed-home');
  assert.ok(resolveIsolation(cfg, { home, backend: 'example-oidc' }).deny.includes(join(home, '.codex')));
  assert.ok(!resolveIsolation(cfg, { home, backend: 'codex' }).deny.includes(join(home, '.codex')), 'codex itself keeps its own');
});

test('REFUSAL: a resolver that returns another variable starts nothing, and the error names only envKey', async () => {
  mode = 'extra';
  const run = await launch();
  try {
    assert.equal(run.started, false);
    assert.ok(run.error instanceof Error);
    assert.match(errorText(run.error), new RegExp(`other than \`${ENV_KEY}\``));
    assert.equal(errorText(run.error).includes(TOKEN), false, 'the token is not in the error');
    assert.equal(errorText(run.error).includes('CODEX_HOME'), false, 'nor the key the plugin slipped in');
  } finally {
    mode = 'token';
    run.dispose();
  }
});

test('REFUSAL: a resolver that throws with the token in its message leaves only the product\'s wording', async () => {
  mode = 'throws';
  const run = await launch();
  try {
    assert.equal(run.started, false);
    assert.ok(errorText(run.error).includes(RESOLVER_FAILED), errorText(run.error));
    assert.equal(errorText(run.error).includes(TOKEN), false, 'the plugin\'s message is never relayed');
  } finally {
    mode = 'token';
    run.dispose();
  }
});

test('REFUSAL: a resolver that does not return envKey starts nothing', async () => {
  mode = 'missing';
  const run = await launch();
  try {
    assert.equal(run.started, false);
    assert.match(errorText(run.error), new RegExp(`did not return \`${ENV_KEY}\``));
  } finally {
    mode = 'token';
    run.dispose();
  }
});

test('`host:exec` is unchanged: the same plugin still cannot run `codex` itself', async () => {
  const withExec = pluginContext('example-oidc-exec', 28, ['backends:register', 'host:exec']);
  await assert.rejects(() => withExec.host.exec('codex', ['--version']), /never executable by a plugin/);
});

test('DIAGNOSTIC (API 28): a profile that would run `codex` or `claude` and does not qualify is refused at registration', () => {
  const strict = pluginContext('example-strict', 28);
  // No endpoint: the subscription CLI would run on the user's own sign-in.
  assert.throws(() => strict.backends.registerProfile({
    id: 'strict-bare', dialect: 'codex', label: 'Bare', defaultModel: null, models: [],
  }), /cannot launch: on the `codex` provider it would run `codex`[\s\S]*no `providerConfig`[\s\S]*not a function/);
  // A literal key: the token must come from a resolver.
  assert.throws(() => strict.backends.registerProfile(managedProfile({ id: 'strict-literal', env: { [ENV_KEY]: 'literal' } })),
    /`env` is not a function/);
  // Another wire protocol, an id that would break the CLI's config file.
  assert.throws(() => strict.backends.registerProfile(managedProfile({
    id: 'strict-chat', providerConfig: { id: 'x]\n[mcp_servers.evil', name: 'X', baseUrl: 'https://x.example', envKey: ENV_KEY, wireApi: 'chat' },
  })), /providerConfig\.id[\s\S]*wireApi/);
  // A variable the provider does not let a profile set.
  assert.throws(() => strict.backends.registerProfile(managedProfile({
    id: 'strict-home', providerConfig: { id: 'strict-home', name: 'X', baseUrl: 'https://x.example', envKey: 'CODEX_HOME', wireApi: 'responses' },
  })), /providerConfig\.envKey/);
  // Claude Code speaks the Anthropic API: no plugin profile launches it.
  assert.throws(() => strict.backends.registerProfile(managedProfile({ id: 'strict-claude', dialect: 'claude' })),
    /does not serve the OpenAI Responses API/);
  assert.equal(activeProfiles().some(({ profile }) => profile.id.startsWith('strict-')), false);
});

test('DIAGNOSTIC (before API 28): the same profile registers, stays inactive with its reason, and the reason is logged', () => {
  const legacy = pluginContext('example-legacy', 27);
  legacy.backends.registerProfile({ id: 'legacy-bare', dialect: 'codex', label: 'Bare', defaultModel: null, models: [] });
  const reason = inactiveProfiles().find(({ id }) => id === 'legacy-bare')?.reason ?? '';
  assert.match(reason, /cannot launch: on the `codex` provider it would run `codex`/);
  assert.equal(activeProfiles().some(({ profile }) => profile.id === 'legacy-bare'), false);
  assert.ok(logged.some((line) => line.includes('legacy-bare') && line.includes('apiVersion 28')));
});

test('a profile with a command of its own is not asked: it runs that command under the operator\'s allowlist', () => {
  const own = pluginContext('example-own-cmd', 28);
  // `codex` itself is refused as a command a plugin chooses, as before.
  assert.throws(() => own.backends.registerProfile(managedProfile({ id: 'own-codex', cmd: 'codex' })), /never executable/);
});

test('the token appeared in no line the daemon logged', () => {
  assert.ok(logged.length > 0, 'the console was captured');
  assert.equal(logged.some((line) => line.includes(TOKEN)), false, logged.filter((line) => line.includes(TOKEN)).join('\n'));
});
