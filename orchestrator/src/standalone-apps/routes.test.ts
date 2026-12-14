/**
 * `/api/standalone-apps` behind the real auth middleware: an anonymous caller
 * is refused everywhere, the daemon token reads but never writes, a person
 * installs, renames, changes the logo and uninstalls their own apps and never
 * sees another account's. Isolated TIMON_HOME, witness on 127.0.0.1:0, a fake
 * plugin list in place of the loader.
 */
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { grantTestPermissions, postTestAccount } from '../../tests/helpers/accounts.js';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-standalone-routes-'));
await import('../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { createDaemonAuthMiddleware } = await import('../plugins-bundled/http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../plugins-bundled/users/routes.js');
const { registerStandaloneAppRoutes } = await import('./routes.js');
const { StandaloneAppStore } = await import('./store.js');
const { bus } = await import('../bus.js');
const { dbApi } = await import('../db.js');
const { SESSION_COOKIE } = await import('../users/session.js');
type BusEvent = import('../bus.js').BusEvent;
type PluginSource = import('./routes.js').StandalonePluginSource;

const TOKEN = 'witness-daemon-token';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>';
const svgUrl = (text: string) => `data:image/svg+xml;base64,${Buffer.from(text).toString('base64')}`;

function png(width: number, height: number): Buffer {
  const out = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(out, 0);
  out.writeUInt32BE(13, 8);
  out.write('IHDR', 12, 'latin1');
  out.writeUInt32BE(width, 16);
  out.writeUInt32BE(height, 20);
  return out;
}

const pluginDir = mkdtempSync(join(tmpdir(), 'timon-standalone-plugin-'));
writeFileSync(join(pluginDir, 'app-icon.svg'), SVG);
type Standalone = NonNullable<import('../plugins/manifest.js').PluginManifest['standalone']>;
const page = (id: string, standalone: Standalone, state = 'active'): PluginSource => ({
  id, dir: pluginDir, state,
  manifest: { kind: ['page'], route: `/${id}`, label: `Label ${id}`, standalone },
});
const BLOCK: Standalone = { enabled: true, route: 'inbox', defaultName: 'Acme Mail', icon: 'app-icon.svg', permissions: ['notifications'] };
const plugins: PluginSource[] = [
  page('acme-mail', BLOCK),
  page('acme-off', { ...BLOCK, defaultName: 'Off', enabled: false }),
  page('acme-disabled', { ...BLOCK, defaultName: 'Disabled' }, 'disabled'),
  page('acme-hidden', { ...BLOCK, defaultName: 'Hidden' }),
  page('acme-notes', { ...BLOCK, defaultName: 'Notes', route: '' }),
];

const storeFile = join(process.env.TIMON_HOME, 'standalone-apps.json');
const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json({ limit: '2mb' }));
registerUserRoutes(app, { setupPolicy: 'free' });
type DraftRunner = import('./logo-drafts.js').LogoDraftRunner;
let draftRunner: DraftRunner = async () => '';
const draftPrompts: string[] = [];
registerStandaloneAppRoutes(app, {
  store: new StandaloneAppStore(storeFile),
  plugins: () => plugins,
  logoDrafts: (message, system, timeoutMs) => { draftPrompts.push(message); return draftRunner(message, system, timeoutMs); },
});

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address() as AddressInfo;
const base = `http://127.0.0.1:${port}`;
test.after(() => { server.close(); });

const events: Extract<BusEvent, { kind: 'standalone_app' }>[] = [];
bus.on('event', (ev: BusEvent) => { if (ev.kind === 'standalone_app') events.push(ev); });

type Json = Record<string, unknown> & { apps?: Record<string, unknown>[]; eligible?: Record<string, unknown>[] };

async function call(method: string, path: string, opts: { cookie?: string; bearer?: string; body?: unknown } = {}): Promise<{ status: number; json: Json }> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = `${SESSION_COOKIE}=${encodeURIComponent(opts.cookie)}`;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  const res = await fetch(`${base}${path}`, { method, headers, ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }) });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) as Json : {} };
}

function sessionCookie(res: Response): string {
  for (const line of res.headers.getSetCookie()) {
    const match = new RegExp(`(?:^|,\\s*)${SESSION_COOKIE}=([^;]+)`).exec(line);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  throw new Error('no session cookie');
}

const setup = await fetch(`${base}/api/auth/setup`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'admin@example.com', name: 'Admin', password: 'admin-secret' }),
});
assert.equal(setup.status, 201);
const admin = sessionCookie(setup);
const created = await postTestAccount(dbApi, { email: 'member@example.com', name: 'member', password: 'member-secret' });
assert.equal(created.status, 201);
grantTestPermissions(dbApi, created.json.user!.id, ['plugin:acme-mail', 'plugin:acme-notes']);
const memberLogin = await fetch(`${base}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'member@example.com', password: 'member-secret' }),
});
const member = sessionCookie(memberLogin);

test('an anonymous caller is refused on every route', async () => {
  assert.equal((await call('GET', '/api/standalone-apps')).status, 401);
  assert.equal((await call('POST', '/api/standalone-apps', { body: { pluginId: 'acme-mail' } })).status, 401);
  assert.equal((await call('PATCH', '/api/standalone-apps/app_0123456789abcdef', { body: { name: 'X' } })).status, 401);
  assert.equal((await call('DELETE', '/api/standalone-apps/app_0123456789abcdef')).status, 401);
  assert.equal((await call('POST', '/api/standalone-apps/logo-drafts', { body: { pluginId: 'acme-mail' } })).status, 401);
  assert.equal((await call('GET', '/api/standalone-apps', { bearer: 'not-the-token' })).status, 401);
});

test('the daemon token reads, but never installs, renames or uninstalls', async () => {
  const read = await call('GET', '/api/standalone-apps', { bearer: TOKEN });
  assert.equal(read.status, 200);
  assert.deepEqual(read.json.eligible, [], 'the CLI is nobody: no plugin to install');
  assert.equal((await call('POST', '/api/standalone-apps', { bearer: TOKEN, body: { pluginId: 'acme-mail' } })).status, 403);
  assert.equal((await call('PATCH', '/api/standalone-apps/app_0123456789abcdef', { bearer: TOKEN, body: { name: 'X' } })).status, 403);
  assert.equal((await call('DELETE', '/api/standalone-apps/app_0123456789abcdef', { bearer: TOKEN })).status, 403);
  assert.equal((await call('POST', '/api/standalone-apps/logo-drafts', { bearer: TOKEN, body: { pluginId: 'acme-mail' } })).status, 403);
});

test('only active pages with an enabled block, visible to the person, are offered', async () => {
  const adminList = await call('GET', '/api/standalone-apps', { cookie: admin });
  assert.equal(adminList.status, 200);
  assert.deepEqual(adminList.json.eligible!.map((p) => p.pluginId), ['acme-mail', 'acme-hidden', 'acme-notes']);
  const mail = adminList.json.eligible![0]!;
  assert.equal(mail.pagePath, '/acme-mail/inbox');
  assert.equal(mail.defaultName, 'Acme Mail');
  assert.deepEqual(mail.permissions, ['notifications']);
  assert.equal(mail.icon, svgUrl(SVG));
  assert.equal(adminList.json.eligible![2]!.pagePath, '/acme-notes');
  const memberList = await call('GET', '/api/standalone-apps', { cookie: member });
  assert.deepEqual(memberList.json.eligible!.map((p) => p.pluginId), ['acme-mail', 'acme-notes']);
});

test('a person installs, renames, changes the logo and uninstalls their app; each write carries its origin', async () => {
  events.length = 0;
  const install = await call('POST', '/api/standalone-apps', { cookie: member, body: { pluginId: 'acme-mail' } });
  assert.equal(install.status, 201, JSON.stringify(install.json));
  const id = String(install.json.id);
  assert.match(id, /^app_[a-z0-9]{16}$/);
  assert.equal(install.json.name, 'Acme Mail');
  assert.equal(install.json.logo, svgUrl(SVG), 'the plugin icon until another is picked');
  assert.equal(install.json.link, `timon://app/${id}`);
  assert.equal(install.json.windowRoute, `/standalone/${id}`);
  assert.equal(install.json.available, true);
  assert.equal(install.json.ownerUserId, undefined);

  const logo = `data:image/png;base64,${png(64, 64).toString('base64')}`;
  const renamed = await call('PATCH', `/api/standalone-apps/${id}`, { cookie: member, body: { name: 'Courrier', logo } });
  assert.equal(renamed.status, 200, JSON.stringify(renamed.json));
  assert.equal(renamed.json.name, 'Courrier');
  assert.equal(renamed.json.logo, logo);
  const reset = await call('PATCH', `/api/standalone-apps/${id}`, { cookie: member, body: { logo: null } });
  assert.equal(reset.json.logo, svgUrl(SVG), '`null` puts the plugin icon back');

  const stored = JSON.parse(readFileSync(storeFile, 'utf8')) as { version: number; apps: { id: string; ownerUserId: string }[] };
  assert.equal(stored.version, 1);
  assert.equal(stored.apps.find((a) => a.id === id)?.ownerUserId, created.json.user!.id);

  assert.equal((await call('DELETE', `/api/standalone-apps/${id}`, { cookie: member })).status, 204);
  assert.equal((await call('DELETE', `/api/standalone-apps/${id}`, { cookie: member })).status, 404);
  assert.deepEqual(events.map((e) => [e.event, e.changed]), [['installed', []], ['updated', ['name', 'logo']], ['updated', ['logo']], ['uninstalled', []]]);
  for (const e of events) {
    assert.equal(e.appId, id);
    assert.equal(e.pluginId, 'acme-mail');
    assert.deepEqual(e.origin, { kind: 'user', id: created.json.user!.id });
  }
});

test('another account\'s app answers 404, and lists stay per owner', async () => {
  const mine = await call('POST', '/api/standalone-apps', { cookie: admin, body: { pluginId: 'acme-notes', name: 'Admin notes' } });
  assert.equal(mine.status, 201);
  const id = String(mine.json.id);
  assert.equal((await call('PATCH', `/api/standalone-apps/${id}`, { cookie: member, body: { name: 'Mine now' } })).status, 404);
  assert.equal((await call('DELETE', `/api/standalone-apps/${id}`, { cookie: member })).status, 404);
  assert.deepEqual((await call('GET', '/api/standalone-apps', { cookie: member })).json.apps, []);
  const all = await call('GET', '/api/standalone-apps', { bearer: TOKEN });
  assert.equal(all.json.apps!.find((a) => a.id === id)?.ownerUserId, dbApi.getActiveSuperadmin()!.id);
  assert.equal((await call('DELETE', `/api/standalone-apps/${id}`, { cookie: admin })).status, 204);
});

test('a plugin that does not offer an app, a second install and a taken name are refused', async () => {
  for (const pluginId of ['acme-off', 'acme-disabled', 'acme-hidden', 'nope']) {
    const res = await call('POST', '/api/standalone-apps', { cookie: member, body: { pluginId } });
    assert.equal(res.status, 404, pluginId);
    assert.equal(res.json.code, 'standalone_plugin_unknown');
  }
  const first = await call('POST', '/api/standalone-apps', { cookie: member, body: { pluginId: 'acme-mail' } });
  assert.equal(first.status, 201);
  assert.equal((await call('POST', '/api/standalone-apps', { cookie: member, body: { pluginId: 'acme-mail' } })).json.code, 'standalone_app_exists');
  const clash = await call('POST', '/api/standalone-apps', { cookie: member, body: { pluginId: 'acme-notes', name: 'acme MAIL' } });
  assert.equal(clash.status, 409);
  assert.equal(clash.json.code, 'standalone_app_name_taken');
  const second = await call('POST', '/api/standalone-apps', { cookie: member, body: { pluginId: 'acme-notes' } });
  assert.equal((await call('PATCH', `/api/standalone-apps/${String(second.json.id)}`, { cookie: member, body: { name: 'Acme Mail' } })).status, 409);
  await call('DELETE', `/api/standalone-apps/${String(first.json.id)}`, { cookie: member });
  await call('DELETE', `/api/standalone-apps/${String(second.json.id)}`, { cookie: member });
});

test('bodies are strict: bad names, logos and unknown keys are refused with their field', async () => {
  const bad = async (body: unknown) => {
    const res = await call('POST', '/api/standalone-apps', { cookie: member, body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.json.code, 'standalone_app_invalid');
    return String(res.json.error);
  };
  for (const name of ['', 'CON', 'a/b', 'Mail.', ' Mail', 'x'.repeat(65), 'a\u0000b', 'nul.txt']) {
    assert.match(await bad({ pluginId: 'acme-mail', name }), /^name:/, name);
  }
  for (const logo of [
    'https://evil.example/logo.png', 'data:image/jpeg;base64,AAAA', `data:image/png;base64,${png(8, 8).toString('base64')}`,
    `data:image/png;base64,${Buffer.from('not a png at all, really not').toString('base64')}`,
    svgUrl('<svg><script>alert(1)</script></svg>'), svgUrl('<svg onload="x()"/>'), svgUrl('<svg><image href="https://evil.example/x.png"/></svg>'),
    svgUrl('<!DOCTYPE svg [<!ENTITY a "b">]><svg/>'), svgUrl('<svg><foreignObject/></svg>'), svgUrl('<html/>'),
    svgUrl(`<svg>${'a'.repeat(300 * 1024)}</svg>`),
    svgUrl('<svg><use href="#a"><set attributeName="href" to="https://evil.example/x.svg#a"/></use></svg>'),
    svgUrl('<svg><animate attributeName="xlink:href" values="https://evil.example/x.svg"/></svg>'),
    svgUrl('<svg><style>rect { fill: image-set("https://evil.example/x.png" 1x) }</style></svg>'),
  ]) {
    assert.match(await bad({ pluginId: 'acme-mail', logo }), /^logo:/, logo.slice(0, 60));
  }
  assert.match(await bad({ pluginId: 'acme-mail', owner: 'someone' }), /owner|Unrecognized/i);
  assert.match(await bad({ pluginId: 'ACME MAIL' }), /^pluginId:/);
  const patch = await call('PATCH', '/api/standalone-apps/app_0123456789abcdef', { cookie: member, body: {} });
  assert.equal(patch.status, 404, 'an unknown app before a body');
  const ok = await call('POST', '/api/standalone-apps', { cookie: member, body: { pluginId: 'acme-mail' } });
  const empty = await call('PATCH', `/api/standalone-apps/${String(ok.json.id)}`, { cookie: member, body: {} });
  assert.equal(empty.status, 400);
  assert.equal((await call('PATCH', '/api/standalone-apps/not-an-id', { cookie: member, body: { name: 'X' } })).status, 404);
  await call('DELETE', `/api/standalone-apps/${String(ok.json.id)}`, { cookie: member });
});

test('an app whose plugin stops offering it stays, marked unavailable', async () => {
  const res = await call('POST', '/api/standalone-apps', { cookie: member, body: { pluginId: 'acme-notes' } });
  const notes = plugins.find((p) => p.id === 'acme-notes')!;
  notes.state = 'disabled';
  try {
    const list = await call('GET', '/api/standalone-apps', { cookie: member });
    assert.equal(list.json.apps!.find((a) => a.id === res.json.id)?.available, false);
  } finally {
    notes.state = 'active';
  }
  await call('DELETE', `/api/standalone-apps/${String(res.json.id)}`, { cookie: member });
});

test('logo drafts: a person gets the agent\'s valid drawings for a plugin they may install, nothing is stored', async () => {
  const good = (fill: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><rect width="256" height="256" fill="${fill}"/></svg>`;
  draftRunner = async () => `${good('#111')}\n<svg viewBox="0 0 256 256"><script>x</script></svg>\n${good('#222')}`;
  const before = readFileSync(storeFile, 'utf8');
  const res = await call('POST', '/api/standalone-apps/logo-drafts', {
    cookie: member, body: { pluginId: 'acme-mail', name: 'My Mail', description: 'team inbox', style: 'flat' },
  });
  assert.equal(res.status, 200);
  const drafts = res.json.drafts as string[];
  assert.equal(drafts.length, 2, 'the drawing with a script is dropped');
  assert.ok(drafts.every((url) => url.startsWith('data:image/svg+xml;base64,')));
  assert.match(draftPrompts.at(-1)!, /Application name: My Mail/);
  assert.match(draftPrompts.at(-1)!, /team inbox/);
  assert.equal(readFileSync(storeFile, 'utf8'), before);

  const badName = await call('POST', '/api/standalone-apps/logo-drafts', { cookie: member, body: { pluginId: 'acme-mail', name: 'a/b' } });
  assert.equal(badName.status, 200);
  assert.match(draftPrompts.at(-1)!, /Application name: Acme Mail/, 'a name that is not one falls back to the default');
});

test('logo drafts: refusals carry their code, and one request runs at a time per account', async () => {
  assert.equal((await call('POST', '/api/standalone-apps/logo-drafts', { cookie: member, body: { pluginId: 'acme-hidden' } })).json.code, 'standalone_plugin_unknown');
  assert.equal((await call('POST', '/api/standalone-apps/logo-drafts', { cookie: member, body: { pluginId: 'acme-mail', style: 'neon' } })).status, 400);
  assert.equal((await call('POST', '/api/standalone-apps/logo-drafts', { cookie: member, body: { pluginId: 'acme-mail', description: 'x'.repeat(301) } })).status, 400);
  assert.equal((await call('POST', '/api/standalone-apps/logo-drafts', { cookie: member, body: { pluginId: 'acme-mail', extra: 1 } })).status, 400);

  draftRunner = async () => 'I cannot draw.';
  const unusable = await call('POST', '/api/standalone-apps/logo-drafts', { cookie: member, body: { pluginId: 'acme-mail' } });
  assert.deepEqual([unusable.status, unusable.json.code], [422, 'standalone_logo_unusable']);

  draftRunner = async () => { throw new Error('codex exited with /home/someone/.codex/auth.json'); };
  const failed = await call('POST', '/api/standalone-apps/logo-drafts', { cookie: member, body: { pluginId: 'acme-mail' } });
  assert.deepEqual([failed.status, failed.json.code], [502, 'standalone_logo_failed']);
  assert.doesNotMatch(JSON.stringify(failed.json), /auth\.json/, 'the cause stays in the log');

  const { LogoDraftUnavailableError } = await import('./logo-drafts.js');
  draftRunner = async () => { throw new LogoDraftUnavailableError('no main agent'); };
  const unavailable = await call('POST', '/api/standalone-apps/logo-drafts', { cookie: member, body: { pluginId: 'acme-mail' } });
  assert.deepEqual([unavailable.status, unavailable.json.code], [503, 'standalone_logo_unavailable']);

  const pending: (() => void)[] = [];
  draftRunner = () => new Promise((resolve) => { pending.push(() => resolve('<svg viewBox="0 0 8 8"><rect width="8" height="8"/></svg>')); });
  const first = call('POST', '/api/standalone-apps/logo-drafts', { cookie: member, body: { pluginId: 'acme-mail' } });
  while (pending.length < 1) await new Promise((resolve) => setTimeout(resolve, 10));
  const second = await call('POST', '/api/standalone-apps/logo-drafts', { cookie: member, body: { pluginId: 'acme-mail' } });
  assert.deepEqual([second.status, second.json.code], [409, 'standalone_logo_busy']);
  const other = call('POST', '/api/standalone-apps/logo-drafts', { cookie: admin, body: { pluginId: 'acme-mail' } });
  while (pending.length < 2) await new Promise((resolve) => setTimeout(resolve, 10));
  for (const release of pending) release();
  assert.equal((await first).status, 200);
  assert.equal((await other).status, 200, 'another account is not held by the first');
  draftRunner = async () => '';
  const again = await call('POST', '/api/standalone-apps/logo-drafts', { cookie: member, body: { pluginId: 'acme-mail' } });
  assert.equal(again.status, 422, 'the account is free again once its request ended');
  draftRunner = async () => '';
});
