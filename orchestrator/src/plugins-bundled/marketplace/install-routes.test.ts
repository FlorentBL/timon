/**
 * `POST /api/marketplace/install` through the real routes: a superadmin
 * signed in to the app, or the operator's CLI (the daemon token), stages from
 * the catalog (anonymous 401; a member and a mission token 403); the body names
 * an id, never an address; and the token it hands back is installed by the
 * gallery's own `POST /api/plugins/-/install/confirm`, the one way in, which
 * takes the daemon token for a catalog preview only.
 *
 * A Pro plugin goes the same way, with the licence on top: without one, neither
 * the route nor the CLI makes a single request; with one, the token goes to the
 * official catalog and no further.
 */
import { createTestAccount } from '../../../tests/helpers/accounts.js';
import '../../test-home.js';
import { paidTestLicense } from '../../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import type { RequestAuth } from '../../users/identity.js';
import {
  CATALOG_KEYS, archiveUrl, catalogPackage, fakeNpm, indexPayload, indexPlugin,
} from '../../../tests/helpers/catalog-packages.js';

const { dbApi } = await import('../../db.js');
const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { createBodyParser } = await import('../../kernel/body-parser.js');
const { registerRoutes: registerPluginRoutes } = await import('../plugins/routes.js');
const { attachPluginInstallSources } = await import('../plugins/install-routes.js');
const { PluginInstallSources } = await import('../../plugins/install-sources.js');
const { CatalogInstaller } = await import('../../plugins/marketplace/install.js');
const { CatalogIndexPayloadSchema } = await import('../../plugins/marketplace/contract.js');
const { RevocationIndex } = await import('../../plugins/marketplace/revocation.js');
const { MarketplaceDocumentStore } = await import('../../plugins/marketplace/store.js');
const { MarketplaceClient } = await import('../../plugins/marketplace/client.js');
const { MarketplacePageCache } = await import('../../plugins/marketplace/pages.js');
const { MarketplaceService } = await import('./service.js');
const { registerRoutes } = await import('./routes.js');
const { fetchProArchive, installedLicence } = await import('../../plugins/marketplace/pro-download.js');
const { setLicenseState } = await import('../../license/runtime.js');
const { unlicensed } = await import('../../license/license.js');
const { BRAND } = await import('../../brand.js');
const { cmdPluginCatalog } = await import('../../../bin/cli-marketplace.mjs');
const { TIMON_HOME, LICENSE_FILE } = await import('../../paths.js');

const DAEMON = 'daemon-catalog-install-token';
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

const pkg = catalogPackage({ id: 'kanban-stats', permissions: ['usage:read'] });
const revoked = catalogPackage({ id: 'revoked-plugin' });
const future = catalogPackage({ id: 'future-plugin' });
const other = catalogPackage({ id: 'queue-stats' });
const risky = catalogPackage({ id: 'shell-helper', permissions: ['usage:read', 'host:exec'] });
const pro = catalogPackage({ id: 'multi-user' });
const PRO_URL = `${BRAND.catalogUrl}/dl/multi-user/1.0.0.tgz`;
const STORAGE_URL = 'https://storage.example.net/signed/multi-user-1.0.0.tgz?sig=abc';
const index = CatalogIndexPayloadSchema.parse(indexPayload([
  indexPlugin(pkg), indexPlugin(revoked), indexPlugin(future, { apiVersion: 30 }), indexPlugin(other), indexPlugin(risky, {}, 'community'),
  { ...indexPlugin(pro, { url: PRO_URL }, 'official'), access: 'pro' },
]));

/** Every request a Pro download makes, and what the site answers the first one. */
const proRequests: Array<{ url: string; authorization: string | null }> = [];
const redirected = (): Response => new Response(null, { status: 302, headers: { location: STORAGE_URL } });
let siteAnswer: () => Response = redirected;
const site = async (url: string, init: RequestInit): Promise<Response> => {
  proRequests.push({ url, authorization: new Headers(init.headers).get('authorization') });
  return url === STORAGE_URL ? new Response(new Uint8Array(pro.tgz)) : siteAnswer();
};
/** A token is only read for its expiry here: the site is the one that verifies it. */
const LICENCE_TOKEN = `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.secret-signature`;
const revocations = RevocationIndex.fromPayload({
  schema: 1, kind: 'revocations', seq: 3, generatedAt: '2026-12-11T00:00:00Z', expiresAt: '2026-12-18T00:00:00Z',
  entries: [{ id: 'rev-00000000000a', target: { type: 'plugin', pluginId: 'revoked-plugin', version: '*' }, reason: 'malware', message: 'Malicious.', revokedAt: '2026-12-11T01:00:00Z' }],
});
const downloads: string[] = [];
const installer = new CatalogInstaller({
  index: () => index,
  revocations,
  download: async (url) => {
    downloads.push(url);
    if (url === archiveUrl(pkg)) return pkg.tgz;
    if (url === archiveUrl(other)) return other.tgz;
    if (url === archiveUrl(risky)) return risky.tgz;
    throw new Error('unexpected download');
  },
  downloadPro: (entry) => fetchProArchive(entry, {
    allowed: () => true, catalog: () => BRAND.catalogUrl, licence: installedLicence(), fetch: site,
  }),
  online: () => true,
  apiVersion: 29,
  timonVersion: '0.1.15',
  node: () => '24.11.0',
  maxArchiveBytes: 25 * 1024 * 1024,
});
const cacheDir = mkdtempSync(join(tmpdir(), 'timon-catalog-routes-cache-'));
const service = new MarketplaceService({
  store: new MarketplaceDocumentStore({ dir: cacheDir, keys: () => [] }),
  client: new MarketplaceClient({ baseUrl: () => 'https://catalog.example.com', allowed: () => false }),
  pages: new MarketplacePageCache(cacheDir),
  online: () => false,
  apiVersion: 29,
  log: () => undefined,
});

const root = mkdtempSync(join(tmpdir(), 'timon-catalog-routes-'));
const config = join(root, 'timon.config.json');
const { npm, calls: npmCalls } = fakeNpm();
const sources = new PluginInstallSources({
  pluginsRoot: join(root, 'plugins'), stagingRoot: join(root, 'staging'), forbiddenRoots: [TIMON_HOME],
  publicKeys: CATALOG_KEYS, unsignedLoads: () => false, install: { npm, config, publicKeys: CATALOG_KEYS }, configFile: config,
});

const app = express();
attachPluginInstallSources(app, sources);
app.use((req, res, next) => {
  const as = req.header('x-test-as');
  if (as && IDENTITIES[as]) { req.auth = IDENTITIES[as]; next(); return; }
  createDaemonAuthMiddleware({ token: DAEMON, required: true })(req, res, next);
});
app.use(createBodyParser());
registerRoutes(app, service, installer);
registerPluginRoutes(app);
const server: Server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.closeAllConnections(); server.close(); });

type Caller = 'admin' | 'bob' | 'mission' | 'daemon' | null;
async function post(path: string, body: unknown, as: Caller = 'admin') {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (as === 'daemon') headers.authorization = `Bearer ${DAEMON}`;
  else if (as) headers['x-test-as'] = as;
  const res = await fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> };
}

test('anonymous is refused (401), before anything is downloaded', async () => {
  assert.equal((await post('/api/marketplace/install', { id: 'kanban-stats' }, null)).status, 401);
  assert.deepEqual(downloads, []);
});

test('a member and a superadmin mission token are refused (403): an agent never installs', async () => {
  for (const as of ['bob', 'mission'] as const) {
    const res = await post('/api/marketplace/install', { id: 'kanban-stats' }, as);
    assert.equal(res.status, 403, as);
    assert.match(String(res.json.hint), /person/);
  }
  assert.deepEqual(downloads, []);
});

test('the body names a catalog id, never an address', async () => {
  for (const body of [
    { id: 'kanban-stats', url: 'https://evil.example.com/x.tgz' },
    { url: 'https://evil.example.com/x.tgz' },
    { id: '../etc' },
    { id: 'kanban-stats', channel: 'nightly' },
  ]) {
    assert.equal((await post('/api/marketplace/install', body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(downloads, []);
});

test('revoked, incompatible or unknown: refused with the reason, nothing downloaded', async () => {
  const gone = await post('/api/marketplace/install', { id: 'revoked-plugin' });
  assert.equal(gone.status, 422);
  assert.equal(gone.json.error, 'revoked');
  const newer = await post('/api/marketplace/install', { id: 'future-plugin' });
  assert.equal(newer.status, 422);
  assert.equal(newer.json.error, 'incompatible');
  assert.deepEqual(newer.json.requires, { kind: 'api', apiVersion: 30, daemonApiVersion: 29, timonVersion: '0.1.15' });
  assert.equal((await post('/api/marketplace/install', { id: 'not-listed' })).status, 404);
  assert.deepEqual(downloads, []);
});

test('a superadmin stages from the catalog, and the gallery confirmation installs it', async () => {
  const staged = await post('/api/marketplace/install', { id: 'kanban-stats' });
  assert.equal(staged.status, 201, JSON.stringify(staged.json));
  assert.deepEqual(downloads, [archiveUrl(pkg)]);
  const preview = staged.json.preview as { token: string; origin: string; installable: boolean };
  const catalog = staged.json.catalog as { publisher: string; trust: string };
  assert.equal(preview.origin, 'catalog');
  assert.equal(preview.installable, true);
  assert.equal(catalog.trust, 'verified');
  assert.doesNotMatch(JSON.stringify(staged.json), new RegExp(root.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')), 'no path of this machine');
  assert.equal(npmCalls.length, 0, 'nothing installed before the click');

  // Not a mission: the same door as every gallery install.
  assert.equal((await post('/api/plugins/-/install/confirm', { token: preview.token, confirm: true }, 'mission')).status, 403);
  const done = await post('/api/plugins/-/install/confirm', { token: preview.token, confirm: true });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.equal(done.json.ok, true);
  assert.equal(done.json.id, 'kanban-stats');
  assert.deepEqual(done.json.signature, { state: 'signed', keyId: CATALOG_KEYS[0]?.keyId });
  assert.equal(npmCalls.length, 1);
  assert.ok(npmCalls[0]?.includes('--ignore-scripts'));
});

test('the operator\'s CLI (daemon token) stages and confirms a catalog package, never another preview', async () => {
  const uploaded = sources.stageUpload(other.tgz);
  assert.equal((await post('/api/plugins/-/install/confirm', { token: uploaded.token, confirm: true }, 'daemon')).status, 403, 'an upload stays the app\'s');
  const unknown = 'a'.repeat(48);
  assert.equal((await post('/api/plugins/-/install/confirm', { token: unknown, confirm: true }, 'daemon')).status, 403);
  sources.discard(uploaded.token);

  const staged = await post('/api/marketplace/install', { id: 'queue-stats' }, 'daemon');
  assert.equal(staged.status, 201, JSON.stringify(staged.json));
  const preview = staged.json.preview as { token: string; origin: string };
  assert.equal(preview.origin, 'catalog');
  assert.equal((await post('/api/plugins/-/install/confirm', { token: preview.token, confirm: true }, 'mission')).status, 403);
  const done = await post('/api/plugins/-/install/confirm', { token: preview.token, confirm: true }, 'daemon');
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.equal(done.json.id, 'queue-stats');
  assert.equal(npmCalls.length, 2);
});

test('a community plugin with a sensitive permission installs only once that permission is acknowledged', async () => {
  const staged = await post('/api/marketplace/install', { id: 'shell-helper' }, 'daemon');
  assert.equal(staged.status, 201, JSON.stringify(staged.json));
  const catalog = staged.json.catalog as { trust: string; sensitive: string[] };
  assert.equal(catalog.trust, 'community');
  assert.deepEqual(catalog.sensitive, ['host:exec']);
  const token = (staged.json.preview as { token: string }).token;

  const before = npmCalls.length;
  const plain = await post('/api/plugins/-/install/confirm', { token, confirm: true }, 'daemon');
  assert.equal(plain.status, 428, '`--yes` alone is not enough');
  assert.equal(plain.json.error, 'unreviewed-acknowledgement-required');
  assert.match(String(plain.json.message), /host:exec/);
  assert.equal((await post('/api/plugins/-/install/confirm', { token, confirm: true, acknowledgeUnreviewed: false }, 'daemon')).status, 400);
  assert.equal(npmCalls.length, before, 'nothing installed without the acknowledgement');

  // The preview stayed: the same sheet is confirmed again, this time in so many words.
  const done = await post('/api/plugins/-/install/confirm', { token, confirm: true, acknowledgeUnreviewed: true }, 'daemon');
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.equal(done.json.id, 'shell-helper');
  assert.equal(npmCalls.length, before + 1);
});

/** `timon plugin install` against these very routes, with the operator's token. */
async function cliInstall(id: string): Promise<{ out: string; err: string; code: number | null }> {
  const result = { out: '', err: '', code: null as number | null };
  await cmdPluginCatalog('install', [id, '--yes'], {
    api: base,
    httpRaw: async (method: string, path: string, body: unknown) => {
      const res = await fetch(`${base}${path}`, {
        method, headers: { 'content-type': 'application/json', authorization: `Bearer ${DAEMON}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) };
    },
    confirm: async () => false,
    out: (text: string) => { result.out += text; },
    err: (text: string) => { result.err += text; },
    exit: (code: number) => { result.code = code; },
  });
  return result;
}

test('a Pro plugin without a licence: neither the route nor the CLI makes a single request', async () => {
  setLicenseState(unlicensed('missing'));
  try {
    for (const as of ['admin', 'daemon'] as const) {
      const res = await post('/api/marketplace/install', { id: 'multi-user' }, as);
      assert.equal(res.status, 403, as);
      assert.equal(res.json.error, 'license_required');
      assert.match(String(res.json.message), /timon license activate/);
    }
    assert.equal((await post('/api/marketplace/install', { id: 'multi-user' }, null)).status, 401);
    const cli = await cliInstall('multi-user');
    assert.equal(cli.code, 2);
    assert.match(cli.err, /Timon Pro/);
    assert.match(cli.err, /\/pricing/);
    assert.deepEqual(proRequests, [], 'no byte was asked for');
  } finally {
    setLicenseState(paidTestLicense());
  }
});

test('with a licence: the token goes to the official catalog only, and appears in no answer and no log', async (t) => {
  writeFileSync(LICENSE_FILE, LICENCE_TOKEN);
  const logged: string[] = [];
  for (const level of ['log', 'warn', 'error'] as const) t.mock.method(console, level, (...args: unknown[]) => { logged.push(args.join(' ')); });

  // Each refusal of the site, as the route says it.
  for (const [status, error, answered] of [
    [401, 'license_required', 403], [401, 'license_invalid', 403], [403, 'license_inactive', 403], [403, 'not_entitled', 403], [503, 'not_configured', 503],
  ] as const) {
    proRequests.length = 0;
    siteAnswer = () => new Response(JSON.stringify({ error }), { status });
    const res = await post('/api/marketplace/install', { id: 'multi-user' });
    assert.equal(res.status, answered, error);
    assert.equal(res.json.error, error);
    assert.doesNotMatch(JSON.stringify(res.json), /secret-signature/, error);
    // A refused token is renewed and presented once more; nothing else is retried.
    assert.equal(proRequests.length, error === 'license_invalid' ? 2 : 1, error);
  }

  proRequests.length = 0;
  siteAnswer = redirected;
  const staged = await post('/api/marketplace/install', { id: 'multi-user' });
  assert.equal(staged.status, 201, JSON.stringify(staged.json));
  assert.deepEqual(proRequests, [
    { url: PRO_URL, authorization: `Bearer ${LICENCE_TOKEN}` },
    { url: STORAGE_URL, authorization: null },
  ]);
  assert.doesNotMatch(JSON.stringify(staged.json), /secret-signature/);
  assert.doesNotMatch(logged.join('\n'), /secret-signature/);
  sources.discard((staged.json.preview as { token: string }).token);
});
