/**
 * "Managed outside Timon" (ai-timon/timon#603): off, nothing changes; on, the
 * sign-in state is the configured CLI's own answer and Timon neither installs,
 * updates nor signs it in. The CLIs are fake scripts of a temporary folder,
 * pinned under `host.binaries`. Isolated TIMON_HOME, witness server on 127.0.0.1:0.
 */
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { postTestAccount } from '../../../tests/helpers/accounts.js';

const HOME = mkdtempSync(join(tmpdir(), 'timon-externally-managed-'));
// Outside the home: Timon runs no program a mission could have written there.
const BIN = mkdtempSync(join(tmpdir(), 'timon-fake-cli-'));
const answer = join(BIN, 'answer');
const EMAIL = 'launcher@example.com';

/** What the fake CLI answers is read from a file: `in`, `out`, or anything else (it breaks). */
function fakeCli(name: string, body: string): string {
  const script = join(BIN, name);
  writeFileSync(script, `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const state = readFileSync(${JSON.stringify(answer)}, 'utf8');
const args = process.argv.slice(2).join(' ');
// A launcher that refuses to run anything, as \`sudo -n\` does: code 1 whatever it is asked.
if (state === 'refused') process.exit(1);
if (args === '--version') { console.log('1.2.3'); process.exit(0); }
console.error('token sk-secret-of-the-launcher for ${EMAIL}');
${body}
process.exit(70);
`);
  chmodSync(script, 0o755);
  if (process.platform !== 'win32') return script;
  writeFileSync(`${script}.cmd`, `@"${process.execPath}" "${script}" %*\r\n`);
  return `${script}.cmd`;
}

const claude = fakeCli('claude', `if (args === 'auth status --json' && (state === 'in' || state === 'out')) {
  const signedIn = state === 'in' || (process.env.CLAUDE_CODE_OAUTH_TOKEN === 'saved-in-timon' && !process.env.WITNESS_DAEMON_SECRET);
  console.log(JSON.stringify({ loggedIn: signedIn, email: '${EMAIL}' }));
  process.exit(signedIn ? 0 : 1);
}`);
const codex = fakeCli('codex', `if (args === 'login status' && (state === 'in' || state === 'out')) process.exit(state === 'in' ? 0 : 1);`);
const say = (state: 'in' | 'out' | 'broken' | 'refused') => writeFileSync(answer, state);
say('in');

process.env.TIMON_HOME = HOME;
writeFileSync(join(HOME, 'timon.config.json'), JSON.stringify({ host: { binaries: { claude, codex } } }));
await import('../../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
process.env.TIMON_CLI_UPDATE_CHECK = '0';

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { registerCustomBackendRoutes } = await import('./custom-routes.js');
const { registerRoutes: registerCatalogRoutes } = await import('./routes.js');
const { onBackendsChanged } = await import('../../backends/registry.js');
const { registerProviderCliRoutes } = await import('./provider-cli-routes.js');
const { registerProviderOverviewRoutes } = await import('./provider-overview-routes.js');
const { registerHostSignInRoutes } = await import('./host-sign-in-routes.js');
const { registerAccountRoutes } = await import('./account-routes.js');
const { createBackendAccount } = await import('../../backends/accounts.js');
const { getHostSignIn, recordHostSignIn } = await import('../../backends/host-sign-in.js');
const { externalAuthStatus } = await import('../../backends/externally-managed.js');
const { providerSignedIn, refreshProviderSignIn, setSignInEnv } = await import('../../backends/sign-in-state.js');
const { dbApi } = await import('../../db.js');
const { SESSION_COOKIE } = await import('../../users/session.js');
const { issueMissionApiToken } = await import('../../users/api-tokens.js');
{
  const { mountOfficialProviders } = await import('../../../tests/helpers/official-providers.js');
  await mountOfficialProviders();
}

const logged: string[] = [];
for (const level of ['log', 'warn', 'error'] as const) {
  const original = console[level];
  console[level] = (...parts: unknown[]) => { logged.push(parts.map(String).join(' ')); original(...parts); };
}

const DAEMON = 'witness-daemon-token';
const installed: string[][] = [];
const app = express();
app.use(createDaemonAuthMiddleware({ token: DAEMON, required: true }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerCustomBackendRoutes(app);
registerCatalogRoutes(app);
registerAccountRoutes(app);
registerHostSignInRoutes(app);
registerProviderOverviewRoutes(app, { acpAgents: async () => [] });
registerProviderCliRoutes(app, {
  platform: 'linux',
  exec: async (command, args) => { installed.push([command, ...args]); return { code: 0, stdout: '', stderr: '' }; },
});
setSignInEnv(() => ({}));
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.close(); });

type Provider = {
  status: string;
  externallyManaged: boolean | null;
  connection: { signedIn: boolean | null; signInCommand: string | null; host: unknown };
  programs: Array<{ installable: boolean; installCommand: string | null; installDocs: string | null; otherCopy: unknown }>;
  backends: Array<{ id: string; defaultModel: string | null }>;
};
const replies: string[] = [];

async function call(method: string, path: string, opts: { body?: unknown; cookie?: string; bearer?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = `${SESSION_COOKIE}=${encodeURIComponent(opts.cookie)}`;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  const res = await fetch(`${base}${path}`, { method, headers, ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }) });
  const text = await res.text();
  replies.push(text);
  return { status: res.status, text, json: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}

async function login(email: string, password: string): Promise<string> {
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  const line = res.headers.getSetCookie().find((l) => l.startsWith(`${SESSION_COOKIE}=`))!;
  return decodeURIComponent(line.split(';')[0]!.slice(SESSION_COOKIE.length + 1));
}

assert.equal((await call('POST', '/api/auth/setup', { body: { email: 'admin@example.com', name: 'Admin', password: 'admin-secret' } })).status, 201);
const admin = await login('admin@example.com', 'admin-secret');
assert.equal((await postTestAccount(dbApi, { email: 'ada@example.com', name: 'ada', password: 'ada-secret' })).status, 201);
const ada = await login('ada@example.com', 'ada-secret');

const manage = (backend: string, body: unknown, opts: { cookie?: string; bearer?: string } = { cookie: admin }) =>
  call('PATCH', `/api/backends/manage/${backend}`, { body, ...opts });

async function providerOf(backend: string): Promise<Provider> {
  const res = await call('GET', '/api/providers/overview', { cookie: admin });
  assert.equal(res.status, 200, res.text);
  return (res.json.providers as Provider[]).find((provider) => provider.backends.some((entry) => entry.id === backend))!;
}

test('off by default: the card offers what it offered before, and no status command is run', async () => {
  say('broken');
  const provider = await providerOf('claude');
  assert.equal(provider.externallyManaged, false);
  assert.notEqual(provider.status, 'unknown');
  assert.notEqual(provider.connection.signInCommand, null);
  assert.equal(provider.programs[0]!.installable, true);
});

test('only the full level of the Providers screen turns the switch, and only with a boolean', async () => {
  assert.equal((await manage('claude', { externallyManaged: true }, {})).status, 401);
  assert.equal((await manage('claude', { externallyManaged: true }, { cookie: ada })).status, 403);
  dbApi.createMission('mission-ext-1', 'ext-agent', 'brief', undefined, dbApi.getUserByEmail('admin@example.com')!.id);
  assert.equal((await manage('claude', { externallyManaged: true }, { bearer: issueMissionApiToken('mission-ext-1') })).status, 403);
  assert.equal((await manage('claude', { externallyManaged: 'yes' })).status, 400);
  assert.equal((await providerOf('claude')).externallyManaged, false);
});

test('on: the CLI says whether it is signed in, and the switch touches nothing else', async () => {
  say('out');
  const before = (await providerOf('claude')).backends;
  assert.equal((await manage('claude', { externallyManaged: true })).status, 200);
  assert.equal(dbApi.listBackendOverlays().find((row) => row.id === 'claude')!.models, null);
  assert.equal(await refreshProviderSignIn('claude', true), false);
  assert.equal((await providerOf('claude')).connection.signedIn, false);
  say('in');
  assert.equal(await refreshProviderSignIn('claude', true), true);
  const provider = await providerOf('claude');
  assert.equal(provider.status, 'connected');
  assert.equal(provider.externallyManaged, true);
  assert.equal(provider.connection.signInCommand, null);
  assert.equal(provider.connection.host, null);
  // The default backend follows who is signed in; the models do not follow the switch.
  assert.deepEqual(provider.backends.map((entry) => entry.defaultModel), before.map((entry) => entry.defaultModel));
  assert.deepEqual(
    provider.programs.map(({ installable, installCommand, installDocs, otherCopy }) => ({ installable, installCommand, installDocs, otherCopy })),
    [{ installable: false, installCommand: null, installDocs: null, otherCopy: null }],
  );
});

test('a status command answered by its exit code alone', async () => {
  assert.equal((await manage('codex', { externallyManaged: true })).status, 200);
  say('in');
  assert.equal(await refreshProviderSignIn('codex', true), true);
  say('out');
  assert.equal(await refreshProviderSignIn('codex', true), false);
});

test('no answer is unknown, said as such, never connected', async () => {
  say('broken');
  assert.equal(await refreshProviderSignIn('claude', true), null);
  assert.equal(providerSignedIn('claude'), null);
  const provider = await providerOf('claude');
  assert.equal(provider.connection.signedIn, null);
  assert.equal(provider.status, 'unknown');
  // A provider that declares no status command has nothing to ask.
  assert.equal(await externalAuthStatus('grok'), null);
});

test('a launcher that refuses is unknown, not "signed out"', async () => {
  say('refused');
  for (const backend of ['claude', 'codex']) assert.equal(await refreshProviderSignIn(backend, true), null, backend);
});

test('a sign-in token saved in Timon counts, as it does for missions, and nothing else of the daemon goes along', async () => {
  say('out');
  setSignInEnv(() => ({ CLAUDE_CODE_OAUTH_TOKEN: 'saved-in-timon', WITNESS_DAEMON_SECRET: 'kept' }));
  assert.equal(await refreshProviderSignIn('claude', true), true);
  setSignInEnv(() => ({}));
  assert.equal(await refreshProviderSignIn('claude', true), false);
});

type CatalogEntry = { id: string; signInCommand?: string; signInThen?: string; externallyManaged?: boolean };
async function catalogued(backend: string): Promise<CatalogEntry> {
  const res = await call('GET', '/api/backends/catalog', { cookie: admin });
  assert.equal(res.status, 200, res.text);
  return (res.json.backends as CatalogEntry[]).find((entry) => entry.id === backend)!;
}

test('the catalogue names no command to sign in such a CLI, and the screens are told when that changes', async () => {
  const managed = await catalogued('claude');
  assert.equal(managed.externallyManaged, true);
  assert.equal(managed.signInCommand, undefined);
  assert.equal(managed.signInThen, undefined);
  let announced = 0;
  const stop = onBackendsChanged(() => { announced += 1; });
  assert.equal((await manage('claude', { externallyManaged: false })).status, 200);
  const own = await catalogued('claude');
  assert.equal(own.externallyManaged, undefined);
  assert.notEqual(own.signInCommand, undefined);
  assert.equal((await manage('claude', { externallyManaged: true })).status, 200);
  stop();
  assert.ok(announced >= 2);
});

test('a provider reached with a key has no CLI of its own to hand over', async () => {
  for (const backend of ['zai', 'kimi', 'ollama-cloud']) {
    const provider = await providerOf(backend);
    assert.equal(provider.externallyManaged, null, backend);
    assert.equal((await manage(backend, { externallyManaged: true })).status, 409, backend);
  }
});

test('install, update and every sign-in are refused by the daemon', async () => {
  const account = createBackendAccount({ backend: 'claude', name: 'Spare', ownerUserId: dbApi.getUserByEmail('admin@example.com')!.id });
  recordHostSignIn('codex', { key: 'k', label: EMAIL });
  assert.equal(getHostSignIn('codex'), undefined, 'a sign-in Timon keeps is put aside while the CLI is managed outside');
  const refused: Array<[string, string]> = [
    ['POST', '/api/host/provider-clis/claude/install'],
    ['POST', '/api/host/provider-clis/codex/install'],
    ['POST', '/api/backends/host-sign-in/claude/login'],
    ['POST', '/api/backends/host-sign-in/claude/token'],
    ['POST', '/api/backends/host-sign-in/codex/login'],
    ['DELETE', '/api/backends/host-sign-in/codex'],
    ['POST', `/api/backends/accounts/${account.id}/login`],
  ];
  for (const [method, path] of refused) {
    const res = await call(method, path, { cookie: admin, body: {} });
    assert.equal(res.status, 409, `${method} ${path}: ${res.text}`);
    assert.equal(res.json.code, 'managed_externally', `${method} ${path}`);
    assert.equal((await call(method, path, { body: {} })).status, 401, `anonymous ${method} ${path}`);
  }
  assert.deepEqual(installed, []);
});

test('nothing the CLI prints reaches a reply or the log', () => {
  const seen = [...replies, ...logged].join('\n');
  assert.doesNotMatch(seen, /sk-secret-of-the-launcher|launcher@example\.com.*loggedIn|token sk-/);
});

test('off again: as before, the kept sign-in back', async () => {
  assert.equal((await manage('claude', { externallyManaged: false })).status, 200);
  assert.equal((await manage('codex', { externallyManaged: false })).status, 200);
  assert.ok(getHostSignIn('codex'));
  const provider = await providerOf('claude');
  assert.equal(provider.externallyManaged, false);
  assert.notEqual(provider.connection.signInCommand, null);
  assert.equal(provider.programs[0]!.installable, true);
});
