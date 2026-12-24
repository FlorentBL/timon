/**
 * Uninstall from the app (`/api/plugins/-/uninstall…`), through the real routes,
 * a real loader and the real `removePlugin` (npm doubled): only a superadmin
 * signed in to the app; modules, built-ins and needed plugins stay; a bundle
 * lists what it takes before taking it; grants go, data stays.
 */
import { createTestAccount } from '../../../tests/helpers/accounts.js';
import '../../test-home.js';
import { paidTestLicense } from '../../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { Context } from '@deepseek-ai/cordis';
import type { RequestAuth } from '../../users/identity.js';
import type { NpmRunner } from '../../plugins/install.js';

const { dbApi } = await import('../../db.js');
const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { createBodyParser } = await import('../../kernel/body-parser.js');
const { createHttpPlugin } = await import('../../kernel/http-service.js');
const { registerRoutes } = await import('./routes.js');
const { attachPluginUninstallOptions } = await import('./uninstall-routes.js');
const { PluginLoader } = await import('../../plugins/loader.js');
const { daemonHost } = await import('../../plugins/context.js');
const { attachPluginLoader } = await import('../../plugins/runtime.js');
const { CONFIG_FILE } = await import('../../config/load.js');
const { setLicenseState } = await import('../../license/runtime.js');
const { createSecret, getSecret } = await import('../../secrets/store.js');
const { pluginDataDir } = await import('../../paths.js');

const DAEMON = 'daemon-uninstall-token';
function user(name: string, superadmin: boolean) {
  const id = randomUUID();
  return createTestAccount(dbApi, { id, email: `${name}-${id}@example.test`, name, passwordHash: 'x', isSuperadmin: superadmin });
}
const admin = user('admin', true);
const bob = user('bob', false);
const IDENTITIES: Record<string, RequestAuth> = {
  admin: { kind: 'session', user: admin, isSuperadmin: true },
  bob: { kind: 'session', user: bob, isSuperadmin: false, permissions: ['plugins:manage'] },
  mission: { kind: 'api-token', user: admin, isSuperadmin: true, missionId: 'm-1' },
};

const app = express();
app.use((req, res, next) => {
  const as = req.header('x-test-as');
  if (as && IDENTITIES[as]) { req.auth = IDENTITIES[as]; next(); return; }
  createDaemonAuthMiddleware({ token: DAEMON, required: true })(req, res, next);
});
app.use(createBodyParser());
const ctx = new Context();
await ctx.plugin(createHttpPlugin(app));
registerRoutes(ctx.http.router());

const WORK = mkdtempSync(join(tmpdir(), 'timon-uninstall-'));
const ROOT = join(WORK, 'plugins');
const dependencies: Record<string, string> = {};
const writeRoot = () => writeFileSync(join(ROOT, 'package.json'), JSON.stringify({ name: 'timon-plugins', private: true, dependencies }));

function install(pkg: string, id: string, manifest: Record<string, unknown> = {}, deps: Record<string, string> = {}) {
  const dir = join(ROOT, 'node_modules', pkg);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: pkg, version: '1.0.0', type: 'module', main: 'index.js', dependencies: deps,
    timon: { id, apiVersion: 1, kind: ['behavior'], label: `Label of ${id}`, ...manifest },
  }));
  writeFileSync(join(dir, 'index.js'), 'export function apply() {}\n');
  dependencies[pkg] = '1.0.0';
  writeRoot();
}

let npmFails = false;
const npm: NpmRunner = async (args) => {
  if (npmFails) throw new Error(`npm ERR! EACCES ${ROOT}/node_modules`);
  assert.equal(args[0], 'uninstall');
  const pkg = args[args.length - 1]!;
  rmSync(join(ROOT, 'node_modules', pkg), { recursive: true, force: true });
  delete dependencies[pkg];
  writeRoot();
};

mkdirSync(ROOT, { recursive: true });
install('@acme/solo', 'solo');
install('@acme/child', 'kit-child');
install('@acme/kit', 'kit', { kind: ['bundle'], contains: ['kit-child'] });
install('@acme/library', 'library');
install('@acme/consumer', 'consumer', {}, { '@acme/library': '1.0.0' });
writeFileSync(CONFIG_FILE, JSON.stringify({
  plugins: { 'kit-child': { enabled: true, installedBy: 'kit' } },
  pluginPolicy: { spawn: { approved: ['solo', 'kit-child'] } },
}));

const BUILTIN = join(WORK, 'builtin');
mkdirSync(BUILTIN, { recursive: true });
writeFileSync(join(BUILTIN, 'package.json'), JSON.stringify({ name: '@timon-ai/shipped', version: '1.0.0', timon: { id: 'shipped', apiVersion: 1, kind: ['behavior'] } }));
attachPluginUninstallOptions(app, { root: ROOT, npm, builtins: [{ pkg: '@timon-ai/shipped', dir: BUILTIN, trust: { ok: true } }] });

const changes: string[][] = [];
/** What the daemon holds or stops, as on a disable. */
const stopped: Array<{ id: string; cause: string }> = [];
const loader = new PluginLoader(ctx, {
  dir: ROOT,
  host: daemonHost(ctx),
  plugins: () => ({}),
  allowUnsigned: () => true,
  onChange: (records) => { changes.push(records.map((r) => r.id).sort()); },
  onActivity: ({ deactivated }) => { stopped.push(...deactivated); },
});
attachPluginLoader(app, loader);
await loader.update();

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(async () => {
  await loader.dispose();
  server.closeAllConnections();
  server.close();
  await ctx.fiber.dispose();
  rmSync(WORK, { recursive: true, force: true });
});

type Caller = 'admin' | 'bob' | 'mission' | 'daemon' | null;
async function call(path: '' | '/preview', body: unknown, as: Caller = 'admin') {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (as === 'daemon') headers.authorization = `Bearer ${DAEMON}`;
  else if (as) headers['x-test-as'] = as;
  const res = await fetch(`${base}/api/plugins/-/uninstall${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() as Record<string, unknown> };
}
const listed = () => loader.list().map((p) => p.id).sort();
const approved = () => (JSON.parse(readFileSync(CONFIG_FILE, 'utf8')) as { pluginPolicy: { spawn: { approved: string[] } } }).pluginPolicy.spawn.approved;

test('only a superadmin signed in to the app: anonymous 401, member, daemon and mission tokens 403', async () => {
  for (const path of ['', '/preview'] as const) {
    const body = path ? { id: 'solo' } : { id: 'solo', confirm: true, children: [] };
    assert.equal((await call(path, body, null)).status, 401);
    for (const as of ['bob', 'daemon', 'mission'] as const) assert.equal((await call(path, body, as)).status, 403, as);
  }
  assert.ok(listed().includes('solo'));
});

test('the body is checked: no id, no confirmation, an unknown key', async () => {
  for (const [path, body] of [['/preview', {}], ['', { id: 'solo' }], ['', { id: 'solo', confirm: true, children: [], force: true }]] as const) {
    const res = await call(path, body);
    assert.deepEqual([res.status, res.json.code], [400, 'invalid_body']);
  }
});

test('a module, a built-in, an unknown id and a needed plugin are refused, each with its code', async () => {
  const cases: Array<[string, number, string]> = [
    ['@timon/plugins', 409, 'plugin_uninstall_module'],
    ['shipped', 409, 'plugin_uninstall_builtin'],
    ['@timon-ai/shipped', 409, 'plugin_uninstall_builtin'],
    ['nothing-here', 404, 'plugin_unknown'],
    ['kit-child', 409, 'plugin_uninstall_required'],
    ['library', 409, 'plugin_uninstall_required'],
  ];
  for (const [id, status, code] of cases) {
    for (const res of [await call('/preview', { id }), await call('', { id, confirm: true, children: [] })]) {
      assert.deepEqual([res.status, res.json.code], [status, code], id);
    }
  }
  assert.deepEqual((await call('/preview', { id: 'kit-child' })).json.params, { plugins: 'kit' });
  assert.deepEqual((await call('/preview', { id: 'library' })).json.params, { plugins: 'consumer' });
  assert.equal(listed().length, 5);
});

test('a fixed composition refuses both steps', async () => {
  setLicenseState({ ...paidTestLicense(), capabilities: { version: 1, plugins: 'fixed', accounts: 'standard' } });
  try {
    for (const res of [await call('/preview', { id: 'solo' }), await call('', { id: 'solo', confirm: true, children: [] })]) {
      assert.deepEqual([res.status, res.json.code], [403, 'plugin_composition_fixed']);
    }
    assert.ok(existsSync(join(ROOT, 'node_modules', '@acme', 'solo')));
  } finally {
    setLicenseState(paidTestLicense());
  }
});

test('a failing npm says so without naming the folders of this machine', async () => {
  npmFails = true;
  try {
    const res = await call('', { id: 'solo', confirm: true, children: [] });
    assert.deepEqual([res.status, res.json.code], [500, 'plugin_uninstall_failed']);
    assert.ok(!JSON.stringify(res.json).includes(WORK));
    assert.ok(approved().includes('solo'), 'nothing withdrawn from a plugin still there');
  } finally {
    npmFails = false;
  }
});

test('an uninstall withdraws the grants, keeps the data and recomposes before answering', async () => {
  dbApi.pluginKvSet('solo', 'note', 'kept');
  mkdirSync(pluginDataDir('solo'), { recursive: true });
  writeFileSync(join(pluginDataDir('solo'), 'file.txt'), 'kept');
  const secret = createSecret({ name: 'UNINSTALL_TOKEN', value: 'v', grants: ['agent:plugin:solo'] }).id;

  const preview = await call('/preview', { id: 'solo' });
  assert.deepEqual(preview.json, { id: 'solo', pkg: '@acme/solo', label: 'Label of solo', children: [], dataKept: true });
  changes.length = 0;
  stopped.length = 0;
  const res = await call('', { id: 'solo', confirm: true, children: [] });

  assert.equal(res.status, 200);
  assert.equal(res.json.dataKept, true);
  const revoked = res.json.revoked as Record<string, string[]>;
  assert.deepEqual(revoked.spawnApprovals, ['solo']);
  assert.deepEqual(revoked.secretGrants, ['solo/UNINSTALL_TOKEN']);
  assert.deepEqual(approved(), ['kit-child']);
  assert.deepEqual(getSecret(secret)?.grants, []);
  assert.equal(dbApi.pluginKvGet('solo', 'note'), 'kept');
  assert.equal(readFileSync(join(pluginDataDir('solo'), 'file.txt'), 'utf8'), 'kept');
  assert.ok(!listed().includes('solo'), 'the list read after the answer no longer holds it');
  assert.ok(changes.length === 1 && !changes[0]!.includes('solo'), 'one change published, without it');
  assert.deepEqual(stopped, [{ id: 'solo', cause: 'removed' }], 'its missions stop and its tasks wait');
});

test('a bundle lists its children, and is confirmed with that list', async () => {
  const preview = await call('/preview', { id: 'kit' });
  assert.deepEqual(preview.json.children, [{ id: 'kit-child', label: 'Label of kit-child' }]);

  const stale = await call('', { id: 'kit', confirm: true, children: [] });
  assert.deepEqual([stale.status, stale.json.code], [409, 'plugin_uninstall_changed']);
  assert.ok(listed().includes('kit-child'));

  const res = await call('', { id: 'kit', confirm: true, children: ['kit-child'] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.json.children, ['kit-child']);
  assert.deepEqual(approved(), []);
  assert.deepEqual(listed(), ['consumer', 'library']);
});

test('a package listed under its scoped npm name is uninstalled by that name', async () => {
  const dir = join(ROOT, 'node_modules', '@acme', 'broken');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@acme/broken', version: '1.0.0' }));
  dependencies['@acme/broken'] = '1.0.0';
  writeRoot();
  await loader.update();
  assert.ok(listed().includes('@acme/broken'));

  const res = await call('', { id: '@acme/broken', confirm: true, children: [] });

  assert.equal(res.status, 200);
  assert.ok(!listed().includes('@acme/broken'));
});
