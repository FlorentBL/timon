/**
 * Who may read the plugin catalog: a signed-in person, the daemon token (the
 * operator's CLI) and a mission token (an agent's read-only tools), never
 * anonymous. The auth middleware runs in its
 * permissive mode (`required: false`) and the first test runs before any
 * account exists, so its refusals are the routes' own. The service behind is
 * the real one, its network a stub that counts the requests.
 */
import { createTestAccount } from '../../../tests/helpers/accounts.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { FIXTURE_NOW, fixtureText, siteTestKey } from '../../../tests/helpers/marketplace-documents.js';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-marketplace-routes-'));
await import('../../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { dbApi } = await import('../../db.js');
const { hashPassword } = await import('../../users/password.js');
const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { issueMissionApiToken } = await import('../../users/api-tokens.js');
const { SESSION_COOKIE } = await import('../../users/session.js');
const { MarketplaceDocumentStore } = await import('../../plugins/marketplace/store.js');
const { MarketplaceClient } = await import('../../plugins/marketplace/client.js');
const { MarketplacePageCache } = await import('../../plugins/marketplace/pages.js');
const { CatalogMediaCache } = await import('../../plugins/marketplace/media.js');
const { MarketplaceService } = await import('./service.js');
const { registerRoutes } = await import('./routes.js');

const DAEMON_TOKEN = 'marketplace-daemon-token';
const PAGE = {
  id: 'kanban-stats',
  publisher: { handle: 'acme-tools', displayName: 'Acme tools', verified: true },
  trust: 'verified',
  label: 'Kanban statistics',
  latest: { stable: '1.4.1', beta: '2.0.0-beta.1' },
  icon: 'https://catalog.example.com/media/icon.svg',
  cover: 'https://catalog.example.com/media/shot.png',
  palette: ['#112233', '#445566'],
  screenshots: ['https://evil.example.org/shot.png', 'https://catalog.example.com/media/shot.png'],
};
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

const requested: string[] = [];
let online = true;
const cacheDir = mkdtempSync(join(tmpdir(), 'timon-marketplace-routes-cache-'));
const store = new MarketplaceDocumentStore({ dir: cacheDir, keys: () => [siteTestKey()], now: () => FIXTURE_NOW });
const client = new MarketplaceClient({
  baseUrl: () => 'https://catalog.example.com',
  allowed: () => online,
  fetch: async (url) => {
    requested.push(url);
    if (url.endsWith('/api/v1/catalog/index.json')) return new Response(fixtureText('catalog-index.json'));
    if (url.endsWith('/api/v1/plugins/kanban-stats')) return Response.json(PAGE);
    if (url.endsWith('/api/v1/plugins/broken-page')) return Response.json({ ...PAGE, id: 'broken-page', trust: 'gold' });
    if (url.endsWith('/media/icon.svg')) return new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } });
    if (url.endsWith('/media/shot.png')) return new Response(PNG, { headers: { 'content-type': 'image/png' } });
    return new Response('', { status: 404 });
  },
});
const service = new MarketplaceService({
  store,
  client,
  media: new CatalogMediaCache({ dir: cacheDir, download: (url, max) => client.media(url, max), online: () => online }),
  pages: new MarketplacePageCache(cacheDir),
  online: () => online,
  apiVersion: 29,
  now: () => FIXTURE_NOW,
  log: () => undefined,
});

const app = express();
app.use(createDaemonAuthMiddleware({ token: DAEMON_TOKEN, required: false }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerRoutes(app, service);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.close(); });

const ROUTES = [
  '/api/marketplace',
  '/api/marketplace/plugins',
  '/api/marketplace/plugins/kanban-stats',
  '/api/marketplace/plugins/kanban-stats/versions',
  '/api/marketplace/plugins/kanban-stats/readme',
  '/api/marketplace/plugins/kanban-stats/icon',
  '/api/marketplace/plugins/kanban-stats/cover',
  '/api/marketplace/plugins/kanban-stats/screenshots/1',
  '/api/marketplace/publishers/acme-tools',
];

async function login(email = 'admin@example.com', password = 'admin-secret'): Promise<string> {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200);
  for (const line of res.headers.getSetCookie()) {
    const match = new RegExp(`(?:^|,\\s*)${SESSION_COOKIE}=([^;]+)`).exec(line);
    if (match?.[1]) return `${SESSION_COOKIE}=${match[1]}`;
  }
  throw new Error('no session cookie');
}

async function get(path: string, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, { headers });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

test('first run, anonymous: every route refuses, nothing is requested', async () => {
  assert.equal(dbApi.countUsers(), 0);
  for (const path of ROUTES) assert.equal((await get(path)).status, 401, path);
  assert.deepEqual(requested, []);
});

let missionToken = '';
test('accounts exist from here on', async () => {
  createTestAccount(dbApi, { email: 'admin@example.com', name: 'Admin', passwordHash: await hashPassword('admin-secret'), isSuperadmin: true });
  createTestAccount(dbApi, { email: 'member@example.com', name: 'Member', passwordHash: await hashPassword('member-secret') });
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'acme.coder', 'work');
  missionToken = issueMissionApiToken(missionId);
});

test('anonymous or a forged cookie: 401 on every route', async () => {
  for (const headers of [{}, { cookie: `${SESSION_COOKIE}=forged` }] as Record<string, string>[]) {
    for (const path of ROUTES) {
      const res = await get(path, headers);
      assert.equal(res.status, 401, path);
      assert.equal(res.body.items, undefined);
    }
  }
  assert.deepEqual(requested, []);
});

test('the daemon token (the CLI) and a mission token (an agent\'s tools) read the catalog held, nothing requested', async () => {
  for (const headers of [{ authorization: `Bearer ${DAEMON_TOKEN}` }, { authorization: `Bearer ${missionToken}` }]) {
    for (const path of ['/api/marketplace', '/api/marketplace/plugins']) {
      const res = await get(path, headers);
      assert.equal(res.status, 200, path);
    }
  }
  assert.deepEqual(requested, []);
});

test('a signed-in member reads the catalog, a plugin page and its signed entry', async () => {
  await service.refresh();
  const cookie = await login('member@example.com', 'member-secret');
  const list = await get('/api/marketplace/plugins?q=acme&channel=stable&limit=10', { cookie });
  assert.equal(list.status, 200);
  assert.deepEqual((list.body.items as { id: string }[]).map((item) => item.id), ['kanban-stats']);
  const page = await get('/api/marketplace/plugins/kanban-stats', { cookie });
  assert.equal(page.status, 200);
  assert.equal((page.body.page as { label: string }).label, 'Kanban statistics');
  assert.equal((page.body.indexed as { latest: { stable: string } }).latest.stable, '1.4.1');
  const status = await get('/api/marketplace', { cookie });
  assert.equal((status.body.index as { seq: number }).seq, 42);
  assert.equal(status.body.origin, 'https://catalog.example.com');
  const viaMission = await get('/api/marketplace/plugins/kanban-stats', { authorization: `Bearer ${missionToken}` });
  assert.equal(viaMission.status, 200);
  assert.equal((viaMission.body.page as { label: string }).label, 'Kanban statistics');
});

test('images: served by the daemon, sandboxed, from the catalog\'s origin only', async () => {
  const cookie = await login('member@example.com', 'member-secret');
  const page = await get('/api/marketplace/plugins/kanban-stats', { cookie });
  const media = page.body.media as { icon: string; cover: string; screenshots: string[] };
  assert.match(media.icon, /^\/api\/marketplace\/plugins\/kanban-stats\/icon\?rev=[a-f0-9]{16}$/);
  assert.match(media.cover, /^\/api\/marketplace\/plugins\/kanban-stats\/cover\?rev=[a-f0-9]{16}$/);
  assert.deepEqual((page.body.page as { palette?: string[] }).palette, ['#112233', '#445566']);
  const cover = await fetch(base + media.cover, { headers: { cookie } });
  assert.equal(cover.headers.get('content-type'), 'image/png');
  assert.equal((await get('/api/marketplace/plugins/unknown-plugin/cover', { cookie })).status, 404);
  assert.equal(media.screenshots.length, 1, 'the screenshot of another origin has no path');
  assert.match(media.screenshots[0] ?? '', /\/screenshots\/1\?rev=/);

  const icon = await fetch(base + media.icon, { headers: { cookie } });
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('content-type'), 'image/svg+xml');
  assert.equal(icon.headers.get('x-content-type-options'), 'nosniff');
  assert.match(icon.headers.get('content-security-policy') ?? '', /default-src 'none';.*sandbox/);
  const shot = await fetch(base + (media.screenshots[0] ?? ''), { headers: { authorization: `Bearer ${missionToken}` } });
  assert.deepEqual(Buffer.from(await shot.arrayBuffer()), PNG);

  assert.equal((await get('/api/marketplace/plugins/kanban-stats/screenshots/0', { cookie })).status, 404);
  assert.equal((await get('/api/marketplace/plugins/kanban-stats/screenshots/9', { cookie })).status, 404);
  assert.equal((await get('/api/marketplace/plugins/unknown-plugin/icon', { cookie })).status, 404);
  assert.equal((await get('/api/marketplace/plugins/kanban-stats/icon?url=https://evil.example.org/x.png', { cookie })).status, 400);
  assert.equal(requested.some((url) => url.includes('evil.example.org')), false);
});

test('queries are strict, failures map to statuses without a cause', async () => {
  const cookie = await login();
  assert.equal((await get('/api/marketplace/plugins?url=https://evil.example/', { cookie })).status, 400);
  assert.equal((await get('/api/marketplace/plugins?limit=1000', { cookie })).status, 400);
  assert.equal((await get('/api/marketplace?x=1', { cookie })).status, 400);
  const missing = await get('/api/marketplace/plugins/unknown-plugin', { cookie });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'marketplace_not_found');
  assert.equal((await get('/api/marketplace/plugins/..%2Fadmin', { cookie })).status, 404);
  const broken = await get('/api/marketplace/plugins/broken-page', { cookie });
  assert.equal(broken.status, 502, 'a page out of schema is never shown');
  assert.equal(broken.body.code, 'marketplace_unavailable');
  assert.doesNotMatch(JSON.stringify(broken.body), /catalog\.example\.com|trust/);
});

test('offline: the cached state answers, an uncached page is 503, nothing is requested', async () => {
  const cookie = await login();
  online = false;
  const before = requested.length;
  assert.equal((await get('/api/marketplace/plugins', { cookie })).status, 200);
  const unknown = await get('/api/marketplace/publishers/acme-tools', { cookie });
  assert.equal(unknown.status, 503);
  assert.equal(unknown.body.code, 'marketplace_offline');
  assert.equal(requested.length, before);
  online = true;
});
