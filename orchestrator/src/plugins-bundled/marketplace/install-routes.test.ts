/**
 * `POST /api/marketplace/install` through the real routes: a superadmin
 * signed in to the app, or the operator's CLI (the daemon token), stages from
 * the catalog (anonymous 401; a member and a mission token 403); the body names
 * an id, never an address; and the token it hands back is installed by the
 * gallery's own `POST /api/plugins/-/install/confirm`, the one way in, which
 * takes the daemon token for a catalog preview only.
 */
import { createTestAccount } from '../../../tests/helpers/accounts.js';
import '../../test-home.js';
import '../../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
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
const { TIMON_HOME } = await import('../../paths.js');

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
const index = CatalogIndexPayloadSchema.parse(indexPayload([
  indexPlugin(pkg), indexPlugin(revoked), indexPlugin(future, { apiVersion: 30 }), indexPlugin(other), indexPlugin(risky, {}, 'community'),
]));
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
