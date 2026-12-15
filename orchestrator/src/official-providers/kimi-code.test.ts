/**
 * Kimi Code as the release's official provider (`official-providers/provider-kimi-code`): what its row and
 * its manifest declare, the command line, the profile, the sign-in sentence, the session opened through the
 * backend (permissions on the card, the agent's own modes, Timon's MCP servers), the model probe and the
 * version floor. Always against scripted stand-ins, never a real `kimi`: what the agent announces is
 * written down in `provider-kimi-code/lib/agent.js` (Kimi Code 0.27.0). It sits beside the `kimi` profile
 * (Claude Code on Moonshot's API, `kimi.test.ts`), which keeps its own id, program and folder. The trust
 * of a real launch is in `acp-trust.test.ts`, the generic ACP contract in `acp.test.ts`.
 */
import '../test-home.js';
import '../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn as nodeSpawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
process.env.PORT = '3010';
const HERE = dirname(fileURLToPath(import.meta.url));
const FAKE = join(HERE, '..', 'backends', 'acp', '__fixtures__', 'fake-acp-agent.mjs');
const posix = process.platform !== 'win32';

/**
 * A `kimi` on the PATH that answers the model probe in Kimi Code's shape (`session/new` with no `modes`
 * nor `models`, only config options), and writes the arguments and the update switch it was started with
 * next to itself. A shell script, hence POSIX only; elsewhere an empty stand-in makes the profile exist.
 */
const BIN = mkdtempSync(join(tmpdir(), 'timon-kimi-code-bin-'));
process.on('exit', () => rmSync(BIN, { recursive: true, force: true }));
const ARGV_FILE = join(BIN, 'argv.json');
const KIMI_MODES = ['default', 'plan', 'auto', 'yolo'];
const SESSION_NEW = {
  sessionId: 'session-kimi-code-probe',
  configOptions: [
    {
      id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'kimi-code/model-a',
      options: [{ value: 'kimi-code/model-a', name: 'Model A' }],
    },
    { id: 'thinking', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: 'on', options: [{ value: 'on', name: 'On' }] },
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: KIMI_MODES.map((value) => ({ value, name: value })) },
  ],
};
if (posix) {
  const agent = join(BIN, 'kimi-agent.mjs');
  writeFileSync(agent, [
    "import { createInterface } from 'node:readline';",
    "import { writeFileSync } from 'node:fs';",
    `writeFileSync(${JSON.stringify(ARGV_FILE)}, JSON.stringify({ argv: process.argv.slice(2), noAutoUpdate: process.env.KIMI_CODE_NO_AUTO_UPDATE ?? null }));`,
    "const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\\n');",
    "createInterface({ input: process.stdin }).on('line', (l) => { const m = JSON.parse(l);",
    "  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, authMethods: [{ id: 'login', name: 'Login with Kimi account', type: 'terminal' }] } });",
    `  else if (m.method === 'session/new') send({ id: m.id, result: ${JSON.stringify(SESSION_NEW)} });`,
    "  else if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: 'Method not found' } });",
    '});',
  ].join('\n'));
  writeFileSync(join(BIN, 'kimi'), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 0.27.0; exit 0; fi\nexec "${process.execPath}" "${agent}" "$@"\n`);
  chmodSync(join(BIN, 'kimi'), 0o755);
} else {
  writeFileSync(join(BIN, 'kimi.cmd'), '');
}
process.env.PATH = `${BIN}${delimiter}${process.env.PATH ?? ''}`;

const { mountOfficialProviders, buildUnderSeal } = await import('../../tests/helpers/official-providers.js');
assert.ok((await mountOfficialProviders()).includes('provider-kimi-code'));
const { activeProfiles, backendTakesHttpMcp, backendTrust, getDialect, isProductBackend, profileDeclarations, registeredBackendOwners } = await import('../backends/registry.js');
const { getBackend } = await import('../backends/index.js');
const { BUILTIN_DECLARATIONS } = await import('../backends/builtin-declarations.js');
const { openLaunchSeal, closeLaunchSeal } = await import('../backends/launch-seal.js');
const { KIMI_CODE_AGENT, KIMI_SIGN_IN, KIMI_SUPPORTED_MODES } = await import('../../official-providers/provider-kimi-code/lib/agent.js');
const { KIMI_CODE_PROFILE } = await import('../../official-providers/provider-kimi-code/lib/profile.js');
const { withMinimumVersion } = await import('../../official-providers/provider-kimi-code/lib/version.js');
type BuildSpawnOpts = import('../backends/types.js').BuildSpawnOpts;
type NormalizedEvent = import('../backends/types.js').NormalizedEvent;
type Dialect = import('../backends/types.js').Dialect;
type NativeProviderDefinition = import('../backends/engine/definition.js').NativeProviderDefinition;

const dialect = (): Dialect => getDialect('kimi-code') as Dialect;

function opts(over: Partial<BuildSpawnOpts> = {}, cfg: Partial<BuildSpawnOpts['cfg']> = {}): BuildSpawnOpts {
  return {
    agentName: 'timon.kimi-code-test',
    systemPrompt: 'You are a Timon agent.',
    message: 'hello',
    resumeSession: null,
    cfg: { cwd: tmpdir(), permission_mode: 'acceptEdits', ...cfg },
    missionId: `mission-${Math.random().toString(36).slice(2, 10)}`,
    ...over,
  };
}

/** A session on `kimi-code` through the backend, the scripted fake agent behind its pipes. */
function open(cfg: Partial<BuildSpawnOpts['cfg']> = {}, env: Record<string, string> = {}) {
  const child = nodeSpawn(process.execPath, [FAKE], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  child.stderr.resume();
  const events: NormalizedEvent[] = [];
  const asks: unknown[] = [];
  const spawn = opts({}, cfg);
  const seal = openLaunchSeal(spawn.missionId, 'kimi-code', spawn, () => 'issued-token');
  const driver = getBackend('kimi-code').openSession!({
    io: { stdin: child.stdin, stdout: child.stdout },
    spawn,
    host: {
      emit: (ev) => { events.push(ev); },
      requestPermission: async (req) => { asks.push(req); return { allow: true }; },
    },
  });
  return { driver, events, asks, close: () => { driver.close(); child.kill('SIGKILL'); closeLaunchSeal(seal); } };
}

function said(events: NormalizedEvent[]): string {
  return events.filter((e) => e.type === 'assistant_delta').map((e) => (e.payload as { text: string }).text).join('');
}

test('registered by its own plugin under the `kimi-code` id, as one of the release\'s own providers', () => {
  assert.equal(registeredBackendOwners().dialects['kimi-code'], 'provider-kimi-code');
  assert.equal(backendTrust('kimi-code'), 'official');
  assert.equal(isProductBackend('kimi-code'), true);
});

test('the `kimi` profile stays Claude Code on Moonshot\'s API, with its own folder', () => {
  const kimi = activeProfiles().find((candidate) => candidate.profile.id === 'kimi');
  if (kimi) assert.notEqual(kimi.profile.dialect, 'kimi-code');
  assert.deepEqual(BUILTIN_DECLARATIONS.kimi?.credentialDirs, ['.kimi']);
  assert.notEqual(BUILTIN_DECLARATIONS.kimi?.signInCommand, 'kimi login');
});

test('a session-driven, resumable agent that asks Timon before its tool uses, with stdio MCP servers only', () => {
  const d = dialect();
  assert.equal(d.persistentProcess, true);
  assert.equal(d.finishMissionOnExit, true);
  assert.equal(d.sessionResumable, true);
  assert.equal(d.sessionStore, 'global');
  assert.equal(d.permissionModel, 'protocol');
  assert.equal(d.permissionsByAgent?.('kimi-code') ?? false, false, 'in `default` Kimi Code sends session/request_permission');
  assert.equal(typeof d.discoverModels, 'function');
  assert.equal(d.localEnv, undefined, 'no user file may set a variable on this dialect');
  // Kimi Code announces HTTP servers too; the ACP driver declares the stdio ones only.
  assert.equal(backendTakesHttpMcp('kimi-code'), false);
});

test('the manifest is the one place the program, its identity and the sign-in folder are written', () => {
  const manifest = JSON.parse(readFileSync(join(HERE, '..', '..', 'official-providers', 'provider-kimi-code', 'package.json'), 'utf8')) as {
    timon: { provider: { binaries: Array<{ name: string; identity?: { args?: string[]; pattern: string } }>; credentialDirs: string[] } };
  };
  const declared = profileDeclarations('kimi-code');
  assert.deepEqual(declared?.binary?.names, ['kimi']);
  assert.deepEqual(declared?.credentialDirs, ['.kimi-code']);
  assert.deepEqual(manifest.timon.provider.binaries.map((b) => b.name), ['kimi'], 'the program the operator authorizes');
  assert.deepEqual(manifest.timon.provider.credentialDirs, ['.kimi-code']);

  // The older Python kimi-cli installs a `kimi` too: only Kimi Code's ACP help names `kimi-code`.
  const identity = manifest.timon.provider.binaries[0]!.identity;
  assert.deepEqual(identity?.args, ['acp', '--help']);
  assert.match('Run kimi-code as an Agent Client Protocol (ACP) server over stdio.', new RegExp(identity!.pattern));

  const product = BUILTIN_DECLARATIONS['kimi-code']!;
  const publicOnly = JSON.parse(JSON.stringify(product.binary, (key, value) => (key === 'standaloneInstaller' ? undefined : value)));
  assert.deepEqual(JSON.parse(JSON.stringify(declared?.binary)), publicOnly, 'the plugin declares what the product reads');
  assert.deepEqual(product.binary?.identity, identity, 'the product and the operator check the same identity');
  assert.deepEqual(product.binary?.install, { any: { kind: 'npm', package: '@moonshot-ai/kimi-code' } });
  assert.match(product.binary?.standaloneInstaller?.posix ?? '', /^curl -fsSL https:\/\/code\.kimi\.ai\/kimi-code\/install\.sh \| bash$/);
  assert.match(product.binary?.standaloneInstaller?.windows ?? '', /^irm https:\/\/code\.kimi\.ai\/kimi-code\/install\.ps1 \| iex$/);
  assert.deepEqual(product.binary?.searchDirs, { any: ['~/.kimi-code/bin'] }, 'where the installers write kimi');
  // npm `latest` is a 2.x: a 0.x is offered the update, a 2.x is not flagged as unsupported.
  assert.deepEqual(product.updateCheck, { latest: { npm: '@moonshot-ai/kimi-code' }, supportedMajor: 2 });
  assert.equal(product.installDocs, 'https://moonshotai.github.io/kimi-code/');
});

test('signing in is `kimi login`, the Kimi account, never an API key Timon would hold', () => {
  assert.equal(BUILTIN_DECLARATIONS['kimi-code']?.signInCommand, 'kimi login');
  assert.equal(KIMI_CODE_AGENT.signIn?.fallback, KIMI_SIGN_IN);
  assert.equal(KIMI_CODE_AGENT.signIn?.byMethod?.login, KIMI_SIGN_IN, 'the one method Kimi Code announces');
  assert.match(KIMI_SIGN_IN, /`kimi login`.*under the account that runs Timon/);
  assert.doesNotMatch(JSON.stringify(KIMI_CODE_AGENT.signIn), /API_KEY/);
  assert.equal(KIMI_CODE_AGENT.authenticateWith, undefined, '`authenticate login` only checks a token `kimi login` stored');
});

test('the profile names its program, pins the verified version, invents no model and turns the self-update off', () => {
  const entry = activeProfiles().find((candidate) => candidate.profile.id === 'kimi-code');
  assert.ok(entry, 'the profile exists once its CLI is found');
  assert.equal(KIMI_CODE_PROFILE.dialect, 'kimi-code');
  assert.equal(KIMI_CODE_PROFILE.label, 'Kimi Code');
  assert.equal(KIMI_CODE_PROFILE.vendor, 'Moonshot');
  assert.equal(KIMI_CODE_PROFILE.brand, 'moonshot', 'the logo the `kimi` profile already carries');
  assert.equal(KIMI_CODE_PROFILE.requiredBinary, 'kimi');
  assert.equal(KIMI_CODE_PROFILE.minCliVersion, '0.27.0');
  assert.equal(KIMI_CODE_PROFILE.defaultModel, null);
  assert.deepEqual(KIMI_CODE_PROFILE.models, []);
  assert.deepEqual(KIMI_CODE_PROFILE.env, { KIMI_CODE_NO_AUTO_UPDATE: '1' });
  assert.match(KIMI_CODE_PROFILE.subscription?.note ?? '', /`kimi login`/);
});

test('buildSpawn: every mission is `kimi acp`; nothing goes on stdin or argv, the mode rides on the session', async () => {
  for (const mode of ['plan', 'default', 'acceptEdits', 'dontAsk', 'bypassPermissions', undefined]) {
    const o = opts({}, { permission_mode: mode });
    const spawn = await buildUnderSeal('kimi-code', o);
    assert.match(spawn.cmd, /kimi/);
    assert.deepEqual(spawn.args, ['acp'], String(mode));
    assert.equal(spawn.initialStdin, null);
    assert.equal(spawn.cwd, o.cfg.cwd);
    assert.equal(spawn.env.KIMI_CODE_NO_AUTO_UPDATE, '1', String(mode));
    assert.ok(!spawn.args.some((a) => a.includes(o.systemPrompt) || a.includes(o.message)));
  }
});

test('Auto is not offered: Kimi Code\'s own auto runs everything, with no judge behind it', () => {
  const definition = getBackend('kimi-code');
  assert.deepEqual([...KIMI_SUPPORTED_MODES], ['plan', 'default', 'acceptEdits', 'dontAsk', 'bypassPermissions']);
  assert.equal(KIMI_SUPPORTED_MODES.includes('auto'), false);
  const supported = (definition as unknown as { permission?: { supportedModes?: readonly string[] } }).permission?.supportedModes;
  if (supported) assert.deepEqual([...supported], [...KIMI_SUPPORTED_MODES]);
  assert.equal(Object.values(KIMI_CODE_AGENT.sessionModes ?? {}).includes('auto'), false, 'no Timon mode reaches Kimi\'s auto');
});

test('through the backend: Kimi Code asks, Timon\'s card answers', async () => {
  const s = open();
  try {
    const info = await s.driver.start();
    assert.equal(info.capabilities.permissionsByAgent, undefined);
    s.events.length = 0;
    await s.driver.prompt('perm');
    assert.equal(s.asks.length, 1);
    assert.equal(said(s.events), 'selected:allow');
  } finally {
    s.close();
  }
});

test('the session mode follows its table, by ids Kimi Code announces in its `mode` config option', async () => {
  assert.deepEqual({ ...KIMI_CODE_AGENT.sessionModes }, {
    plan: 'plan', default: 'default', acceptEdits: 'default', dontAsk: 'default', bypassPermissions: 'yolo',
  });
  for (const [mode, id] of Object.entries(KIMI_CODE_AGENT.sessionModes ?? {})) assert.ok(KIMI_MODES.includes(id as string), `${mode} → ${id}`);
  // The generic stand-in announces `default`, `plan` and `accept-edits` as a `mode` config option: a mapped
  // mode it does not announce (`yolo`) keeps the one the session opened in.
  const cases = [
    ['plan', 'mode:plan via:set_config_option'],
    ['default', /^mode:default /],
    ['acceptEdits', /^mode:default /],
    ['bypassPermissions', /^mode:default /],
  ] as const;
  for (const [mode, expected] of cases) {
    const s = open({ permission_mode: mode }, { FAKE_ACP_MODES: 'config' });
    try {
      await s.driver.start();
      s.events.length = 0;
      await s.driver.prompt('mode');
      if (typeof expected === 'string') assert.equal(said(s.events), expected, mode);
      else assert.match(said(s.events), expected, mode);
    } finally {
      s.close();
    }
  }
});

test('the session declares Timon\'s two MCP servers over stdio', async () => {
  const s = open();
  try {
    await s.driver.start();
    s.events.length = 0;
    await s.driver.prompt('mcp');
    const servers = JSON.parse(said(s.events)) as Array<{ name: string; command: string; type?: string }>;
    assert.deepEqual(servers.map((x) => x.name), ['timon', 'timon_ask']);
    for (const server of servers) assert.equal(server.command, 'node', server.name);
  } finally {
    s.close();
  }
});

test('an agent that is not signed in names `kimi login`', async () => {
  const s = open({}, { FAKE_ACP_AUTH: '1' });
  try {
    await assert.rejects(() => s.driver.start(), /run `kimi login` in a terminal on this machine/);
  } finally {
    s.close();
  }
});

test('the model list comes from the agent\'s own `session/new`, started with the same command line', { skip: !posix }, async () => {
  const entry = activeProfiles().find((candidate) => candidate.profile.id === 'kimi-code')!;
  const resolved = await entry.runtimeFor();
  const found = await dialect().discoverModels!(resolved.runtime);
  assert.deepEqual(found.map((model) => (typeof model === 'string' ? model : model.slug)), ['kimi-code/model-a']);
  assert.deepEqual(JSON.parse(readFileSync(ARGV_FILE, 'utf8')), { argv: ['acp'], noAutoUpdate: '1' }, 'the probe updates nothing either');
});

/* ── The version floor ─────────────────────────────────────────────────── */

function floored(version: string | null | Error) {
  const launches: string[] = [];
  const asked: string[] = [];
  const inner = { id: 'kimi-code', launch: async () => { launches.push('launched'); return { cmd: 'kimi', args: [], env: {}, initialStdin: null }; } } as unknown as NativeProviderDefinition;
  const services = { binary: { version: async (name: string) => { asked.push(name); if (version instanceof Error) throw version; return version; } } } as never;
  return { definition: withMinimumVersion(inner, services, 'kimi'), launches, asked };
}
const PROFILE = { id: 'kimi-code', cmd: 'kimi', env: {}, minCliVersion: '0.27.0' };

test('a Kimi Code older than the verified version is refused with the command that updates it', async () => {
  const old = floored('0.26.9');
  await assert.rejects(old.definition.launch(opts(), PROFILE), /Kimi Code 0\.26\.9 is older than 0\.27\.0.*kimi upgrade/);
  assert.deepEqual(old.launches, []);
  assert.deepEqual(old.asked, ['kimi']);
});

test('the verified version and a newer one start, and the version is asked once', async () => {
  for (const version of ['0.27.0', 'kimi 0.28.0', '1.0.0', '2.10.0']) {
    const ok = floored(version);
    await ok.definition.launch(opts(), PROFILE);
    await ok.definition.launch(opts(), PROFILE);
    assert.deepEqual(ok.launches, ['launched', 'launched'], version);
    assert.deepEqual(ok.asked, ['kimi'], version);
  }
});

test('an unreadable version is no verdict: the launch goes ahead', async () => {
  for (const version of [null, 'unknown', new Error('spawn failed')]) {
    const unread = floored(version);
    await unread.definition.launch(opts(), PROFILE);
    assert.deepEqual(unread.launches, ['launched']);
  }
  const unpinned = floored('0.1.0');
  await unpinned.definition.launch(opts(), { ...PROFILE, minCliVersion: undefined });
  assert.deepEqual(unpinned.asked, [], 'a profile without a floor asks nothing');
});
