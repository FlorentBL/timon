/**
 * SECURITY — a signed declarative provider pack on the official Codex provider (the Responses path of
 * `codex-managed-profile.test.ts`, for an entry that has no code).
 *
 * A pack entry brings an endpoint (`providerConfig`) and names one secret setting of its own as the
 * variable `providerConfig.envKey`. The official provider launches its own CLI for it. What must not move:
 * the profile stays third party (no Timon token, no vault slice, no sign-in folder, no subscription), the
 * pack's resolver hands over that one variable and nothing else, `ctx.host.exec` still refuses `codex`,
 * and the token appears in no error and no log. An entry that would run `claude` or `codex` and does not
 * qualify is held inactive with its reason, instead of being offered and dying at every mission.
 *
 * Real registry, the real Codex provider mounted as the loader mounts it, the pack mounted by
 * `mountProviderPack`, a launch through `spawnAgent` with a recording host.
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

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
// The ChatGPT sign-in the CLI would find: a stand-in the managed profile must never be handed.
const SUBSCRIPTION = 'subscription-witness-d52f';
const AUTH = mkdtempSync(join(tmpdir(), 'timon-codex-pack-auth-'));
writeFileSync(join(AUTH, 'auth.json'), JSON.stringify({ tokens: { access_token: SUBSCRIPTION } }));
process.env.CODEX_AUTH_DIR = AUTH;
process.on('exit', () => rmSync(AUTH, { recursive: true, force: true }));
const BIN = mkdtempSync(join(tmpdir(), 'timon-codex-pack-bin-'));
writeFileSync(join(BIN, 'codex'), '', { mode: 0o755 });
process.env.PATH = `${BIN}${delimiter}${process.env.PATH ?? ''}`;
process.on('exit', () => rmSync(BIN, { recursive: true, force: true }));

const { mountOfficialProviders } = await import('../../tests/helpers/official-providers.js');
const { getHost } = await import('../host/index.js');
const { spawnAgent, upsertAgent } = await import('../agent.js');
const { dbApi } = await import('../db.js');
const { seal } = await import('../secrets/box.js');
const { resolveMasterKey } = await import('../secrets/key.js');
const { activeProfiles, backendTrust, getDialect, inactiveProfiles, isManagedProfileLaunch, isProductBackend, registerDialect } = await import('../backends/registry.js');
const { readManifest } = await import('../plugins/manifest.js');
const { createPluginContext, daemonHost } = await import('../plugins/context.js');
const { mountProviderPack } = await import('../plugins/provider-pack.js');

/** The gateway's key: it must reach the CLI's environment, and nowhere else. */
const TOKEN = 'pack-key-witness-5b1e84';
const ENV_KEY = 'BACKEND_PACK_API_KEY';
const VAULT_VALUE = 'vault-value-pack-witness';

{
  const key = resolveMasterKey({ keyring: null });
  const row = dbApi.createSecret({ name: 'VAULT_PACK_WITNESS', value_enc: 'placeholder', mode: 'inject' });
  dbApi.updateSecret(row.id, { value_enc: seal(VAULT_VALUE, key, { secretId: row.id, name: 'VAULT_PACK_WITNESS' }) });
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

const kv = daemonHost(new Context()).kv;

function responsesEntry(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id, dialect: 'codex', label: 'Pack gateway',
    env: { [ENV_KEY]: { setting: 'apiKey' } },
    providerConfig: { id, name: 'Pack gateway', baseUrl: 'https://gateway.example.com/v1', envKey: ENV_KEY, wireApi: 'responses' },
    defaultModel: 'pack-model', models: [{ slug: 'pack-model', label: 'Pack model' }],
    ...extra,
  };
}

let packs = 0;
/** Mounts a pack with `entries` and the secret setting `apiKey` filled in; returns what the loader would report. */
function mountPack(entries: Record<string, unknown>[], filled = true) {
  const id = `pack-managed-${(packs += 1)}`;
  const res = readManifest({
    timon: {
      id, apiVersion: 2, permissions: ['backends:register'],
      settings: [{ key: 'apiKey', type: 'secret', label: 'API key' }],
      backends: entries,
    },
  });
  assert.equal(res.ok, true, res.ok ? '' : res.message);
  if (!res.ok) throw new Error('unreachable');
  if (filled) dbApi.pluginKvSet(id, '@settings/apiKey', JSON.stringify(TOKEN));
  return { id, ...mountProviderPack(res.manifest, kv) };
}

const reasonOf = (id: string): string => inactiveProfiles().find((row) => row.id === id)?.reason ?? '';
const isActive = (id: string): boolean => activeProfiles().some(({ profile }) => profile.id === id);

const main = mountPack([responsesEntry('pack-gateway')]);
assert.deepEqual(main.profiles, [{ index: 0, id: 'pack-gateway', issue: null }]);

upsertAgent({
  name: 'pack.witness',
  system_prompt: 'witness — does nothing.',
  config: { backend: 'pack-gateway', cwd: tmpdir(), skills: [], memory_scope: 'NONE' },
});

type FakeChild = ChildProcessWithoutNullStreams & { killed: boolean };

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.pid = 4247;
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

async function launch(agent: string): Promise<Launch> {
  const host = getHost();
  const original = host.spawn;
  const child = fakeChild();
  const seen: Launch = { started: false, cmd: '', args: [], env: {}, error: null, dispose: () => { if (!child.killed) child.kill(); } };
  host.spawn = ((cmd: string, args: string[], opts?: { env?: NodeJS.ProcessEnv }) => {
    Object.assign(seen, { started: true, cmd, args, env: (opts?.env ?? {}) as NodeJS.ProcessEnv });
    return child;
  }) as typeof host.spawn;
  try {
    await spawnAgent(agent, 'ping');
  } catch (err) {
    seen.error = err;
  } finally {
    host.spawn = original;
  }
  return seen;
}

function errorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  return [err.message, err.stack ?? '', JSON.stringify(err), String((err as { cause?: unknown }).cause ?? '')].join('\n');
}

test('a pack\'s Responses profile on Codex is offered, launched as the provider\'s, still third party', () => {
  assert.ok(isActive('pack-gateway'), JSON.stringify(inactiveProfiles()));
  assert.equal(backendTrust('pack-gateway'), 'third-party', 'no mission token, no vault: the trust does not move');
  assert.equal(isProductBackend('pack-gateway'), false);
  assert.equal(isManagedProfileLaunch('pack-gateway'), true);
});

test('a mission starts the official CLI with the key under envKey, and nothing of the product\'s credentials', async () => {
  const run = await launch('pack.witness');
  try {
    assert.equal(run.error, null, errorText(run.error));
    assert.equal(run.cmd, join(BIN, 'codex'), 'the provider\'s own program, resolved and pinned');
    assert.equal(run.env[ENV_KEY], TOKEN, 'the key, where the CLI reads it');
    assert.equal(run.env.VAULT_PACK_WITNESS, undefined, 'no vault slice');
    assert.ok(!run.env.TIMON_API_TOKEN, 'no Timon token for a third party\'s profile');
    assert.equal(run.args.join(' ').includes(TOKEN), false, 'never in argv');
    const home = run.env.CODEX_HOME!;
    assert.ok(home, 'a per-mission CODEX_HOME');
    const toml = readFileSync(join(home, 'config.toml'), 'utf8');
    assert.match(toml, /^model_provider = "pack-gateway"/m);
    assert.match(toml, new RegExp(`env_key = "${ENV_KEY}"`));
    assert.match(toml, /wire_api = "responses"/);
    assert.equal(toml.includes(TOKEN), false, 'the file names the variable, never the key');
    assert.equal(existsSync(join(home, 'auth.json')), false, 'the ChatGPT sign-in is never linked');
    assert.equal(JSON.stringify(run.env).includes(SUBSCRIPTION), false, 'nor read into the environment');
  } finally {
    run.dispose();
  }
});

test('an empty secret setting keeps the profile out, with the pack\'s own wording', () => {
  const pack = mountPack([responsesEntry('pack-unfilled')], false);
  try {
    assert.equal(isActive('pack-unfilled'), false);
    assert.match(reasonOf('pack-unfilled'), /apiKey is empty/);
  } finally {
    pack.dispose();
  }
});

test('an entry that does not qualify is inactive with a reason naming the fields, never a value', () => {
  const cases: Array<{ id: string; entry: Record<string, unknown>; reason: RegExp }> = [
    // A literal beside the key: the pack could hand the CLI a second variable.
    { id: 'pack-literal', entry: responsesEntry('pack-literal', { env: { [ENV_KEY]: { setting: 'apiKey' }, ACME_REGION: 'eu' } }), reason: /literal or a vault reference besides/ },
    // A vault reference: the vault slice never rides on a third party's profile.
    { id: 'pack-vault', entry: responsesEntry('pack-vault', { env: { [ENV_KEY]: { setting: 'apiKey' }, ACME_VAULT_TOKEN: { secret: 'VAULT_PACK_WITNESS' } } }), reason: /literal or a vault reference besides/ },
    // No key at all: the CLI would ask for one it cannot get.
    { id: 'pack-nokey', entry: responsesEntry('pack-nokey', { env: undefined }), reason: /binds no secret setting/ },
    // The setting is bound under another name than the one the CLI reads.
    { id: 'pack-othername', entry: responsesEntry('pack-othername', { env: { ACME_OTHER_API_KEY: { setting: 'apiKey' } } }), reason: /exactly one secret setting, under the name `providerConfig.envKey`/ },
    // Another wire protocol than the one the managed path speaks. (An id that would break the CLI's
    // config file never gets this far: the pack parse refuses it, see the next test.)
    { id: 'pack-chat', entry: responsesEntry('pack-chat', { providerConfig: { id: 'pack-chat', name: 'X', baseUrl: 'https://x.example', envKey: ENV_KEY, wireApi: 'chat' } }), reason: /`providerConfig.wireApi` must be/ },
    // No endpoint: the subscription CLI would run on the user's own sign-in.
    { id: 'pack-bare', entry: responsesEntry('pack-bare', { providerConfig: undefined }), reason: /declares no `providerConfig`/ },
  ];
  for (const { id, entry, reason } of cases) {
    const pack = mountPack([entry]);
    try {
      assert.equal(pack.profiles[0].id, id, `${id} is registered, and diagnosed`);
      assert.equal(pack.profiles[0].issue, reasonOf(id), `${id}: the plugin's status carries the same reason`);
      assert.equal(isActive(id), false, id);
      assert.match(reasonOf(id), /provider pack profile `.+` cannot launch: on the `codex` provider it would run `codex`/, id);
      assert.match(reasonOf(id), reason, id);
      assert.equal(reasonOf(id).includes(TOKEN), false, `${id}: no value in the reason`);
    } finally {
      pack.dispose();
    }
  }
});

test('an id that would break the CLI\'s config file is refused when the pack is read', () => {
  const pack = mountPack([responsesEntry('pack-badid', {
    providerConfig: { id: 'x]\n[mcp_servers.evil', name: 'X', baseUrl: 'https://x.example', envKey: ENV_KEY, wireApi: 'responses' },
  })]);
  try {
    assert.equal(pack.profiles[0].id, undefined);
    assert.match(pack.profiles[0].issue ?? '', /providerConfig\.id/);
    assert.equal(isActive('pack-badid'), false);
  } finally {
    pack.dispose();
  }
});

test('an Anthropic profile in a pack is inactive with its reason, instead of failing at every mission', () => {
  const pack = mountPack([{
    id: 'pack-anthropic-gw', dialect: 'claude', label: 'Pack Anthropic',
    env: { ANTHROPIC_BASE_URL: 'https://gateway.example.com/anthropic', ANTHROPIC_AUTH_TOKEN: { setting: 'apiKey' } },
    defaultModel: null, models: [],
  }]);
  try {
    assert.equal(pack.profiles[0].id, 'pack-anthropic-gw');
    assert.equal(pack.profiles[0].issue, reasonOf('pack-anthropic-gw'), 'the plugin\'s status carries the same reason');
    assert.equal(isActive('pack-anthropic-gw'), false);
    assert.match(reasonOf('pack-anthropic-gw'), /cannot launch: on the `claude` provider it would run `claude`/);
    assert.match(reasonOf('pack-anthropic-gw'), /Settings → Providers/, 'the way out is named');
    assert.equal(isManagedProfileLaunch('pack-anthropic-gw'), false);
  } finally {
    pack.dispose();
  }
});

test('a pack entry shaped like a Responses profile on Claude is still not launched: the provider does not serve that API', () => {
  const pack = mountPack([responsesEntry('pack-claude-responses', { dialect: 'claude' })]);
  try {
    assert.equal(isActive('pack-claude-responses'), false);
    assert.match(reasonOf('pack-claude-responses'), /does not serve the OpenAI Responses API/);
    assert.equal(isManagedProfileLaunch('pack-claude-responses'), false);
  } finally {
    pack.dispose();
  }
});

test('a pack entry on a provider that runs neither `claude` nor `codex` is unchanged', () => {
  // A provider of its own program: neither verdict applies, the entry stays what it was.
  registerDialect('pack-test', 'pack-plain', { ...getDialect('codex')!, id: 'pack-plain', defaultCmd: 'pack-plain-cli' });
  const pack = mountPack([{
    id: 'pack-plain-gw', dialect: 'pack-plain', label: 'Plain',
    env: { ACME_API_KEY: { setting: 'apiKey' } }, defaultModel: null, models: [],
  }]);
  try {
    assert.ok(isActive('pack-plain-gw'), reasonOf('pack-plain-gw'));
    assert.equal(isManagedProfileLaunch('pack-plain-gw'), false, 'the managed launch is for the Responses profile only');
  } finally {
    pack.dispose();
  }
});

test('`host:exec` is unchanged: a plugin still cannot run `codex` or `claude` itself', async () => {
  const res = readManifest({ timon: { id: 'pack-exec-plugin', apiVersion: 28, kind: 'provider', permissions: ['backends:register', 'host:exec'] } });
  assert.equal(res.ok, true, res.ok ? '' : res.message);
  if (!res.ok) throw new Error('unreachable');
  const withExec = createPluginContext(new Context(), { manifest: res.manifest, version: '1.0.0' }, daemonHost());
  await assert.rejects(() => withExec.host.exec('codex', ['--version']), /never executable by a plugin/);
  await assert.rejects(() => withExec.host.exec('claude', ['--version']), /never executable by a plugin/);
});

test('removing the pack takes the profile out, and the verdict with it', () => {
  const pack = mountPack([responsesEntry('pack-ephemeral')]);
  assert.ok(isActive('pack-ephemeral'));
  pack.dispose();
  assert.equal(isActive('pack-ephemeral'), false);
  assert.equal(isManagedProfileLaunch('pack-ephemeral'), false);
});

test('the key appeared in no line the daemon logged', () => {
  assert.equal(logged.some((line) => line.includes(TOKEN)), false, logged.filter((line) => line.includes(TOKEN)).join('\n'));
});
