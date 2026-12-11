/**
 * Who may see and apply plugin updates: the listing is for a signed-in
 * person or the operator's CLI, every route that changes the code the daemon
 * runs for a superadmin signed in to the app or the operator's CLI (the daemon
 * token). Anonymous is 401, a mission token 403, a member 403 on a change. The
 * service behind is a double that counts calls.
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

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-marketplace-update-routes-'));
await import('../../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { dbApi } = await import('../../db.js');
const { hashPassword } = await import('../../users/password.js');
const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { issueMissionApiToken } = await import('../../users/api-tokens.js');
const { SESSION_COOKIE } = await import('../../users/session.js');
const { registerUpdateRoutes } = await import('./update-routes.js');
const { MarketplaceUpdates, UpdateError } = await import('./updates.js');

const DAEMON_TOKEN = 'marketplace-updates-daemon-token';
const calls: string[] = [];

/** The routes only: each method records its call and answers a fixed shape. */
class FakeUpdates extends MarketplaceUpdates {
  constructor() {
    super({} as ConstructorParameters<typeof MarketplaceUpdates>[0]);
  }
  override list() {
    calls.push('list');
    return { channel: 'stable' as const, count: 0, items: [], incompatible: [], plugins: [] };
  }
  override check() {
    calls.push('check');
    return Promise.resolve({ available: 0, applied: [], waiting: [], failed: [] });
  }
  override prepare(id: string): never {
    calls.push(`prepare:${id}`);
    throw new UpdateError('no_update', 'no update of this plugin is offered');
  }
  override setAuto(id: string, enabled: boolean): void {
    calls.push(`auto:${id}:${enabled}`);
  }
  override rollback(id: string) {
    calls.push(`rollback:${id}`);
    return Promise.reject(new UpdateError('no_rollback', 'no previous version of this plugin is kept'));
  }
}

const app = express();
app.use(createDaemonAuthMiddleware({ token: DAEMON_TOKEN, required: false }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerUpdateRoutes(app, new FakeUpdates());
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.close(); });

const CHANGES: Array<[string, string, unknown]> = [
  ['POST', '/api/marketplace/updates/check', {}],
  ['POST', '/api/marketplace/updates/acme-notes/prepare', {}],
  ['PUT', '/api/marketplace/updates/acme-notes/auto', { enabled: true }],
  ['POST', '/api/marketplace/updates/acme-notes/rollback', {}],
];

async function call(method: string, path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  // Express's own 404 page, for a path no route matches, is HTML.
  return { status: res.status, body: (text.startsWith('{') ? JSON.parse(text) : {}) as Record<string, unknown> };
}

async function login(email: string, password: string): Promise<string> {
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

test('first run, anonymous: every route is 401 and the service is never called', async () => {
  assert.equal(dbApi.countUsers(), 0);
  assert.equal((await call('GET', '/api/marketplace/updates', undefined)).status, 401);
  for (const [method, path, body] of CHANGES) assert.equal((await call(method, path, body)).status, 401, path);
  assert.deepEqual(calls, []);
});

let missionToken = '';
test('accounts exist from here on', async () => {
  createTestAccount(dbApi, { email: 'admin@example.com', name: 'Admin', passwordHash: await hashPassword('admin-secret'), isSuperadmin: true });
  createTestAccount(dbApi, { email: 'member@example.com', name: 'Member', passwordHash: await hashPassword('member-secret') });
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'acme.coder', 'work');
  missionToken = issueMissionApiToken(missionId);
});

test('anonymous, a forged cookie or a mission token change nothing', async () => {
  const anonymous = [{}, { cookie: `${SESSION_COOKIE}=forged` }] as Record<string, string>[];
  for (const headers of anonymous) {
    assert.equal((await call('GET', '/api/marketplace/updates', undefined, headers)).status, 401);
    for (const [method, path, body] of CHANGES) assert.equal((await call(method, path, body, headers)).status, 401, path);
  }
  const mission = { authorization: `Bearer ${missionToken}` };
  assert.equal((await call('GET', '/api/marketplace/updates', undefined, mission)).status, 403);
  for (const [method, path, body] of CHANGES) assert.equal((await call(method, path, body, mission)).status, 403, path);
  assert.deepEqual(calls, []);
});

test('the daemon token (`timon plugin outdated|update|rollback`) reaches the service', async () => {
  const operator = { authorization: `Bearer ${DAEMON_TOKEN}` };
  assert.equal((await call('GET', '/api/marketplace/updates', undefined, operator)).status, 200);
  assert.equal((await call('POST', '/api/marketplace/updates/acme-notes/prepare', {}, operator)).status, 404);
  assert.equal((await call('POST', '/api/marketplace/updates/acme-notes/rollback', {}, operator)).status, 404);
  assert.deepEqual(calls, ['list', 'prepare:acme-notes', 'rollback:acme-notes']);
  calls.length = 0;
});

test('a member reads the listing, and may not change anything', async () => {
  const cookie = await login('member@example.com', 'member-secret');
  const listing = await call('GET', '/api/marketplace/updates', undefined, { cookie });
  assert.equal(listing.status, 200);
  assert.equal(listing.body.count, 0);
  for (const [method, path, body] of CHANGES) assert.equal((await call(method, path, body, { cookie })).status, 403, path);
  assert.deepEqual(calls, ['list']);
});

test('a superadmin reaches the service; bodies and ids are strict, refusals map to statuses', async () => {
  calls.length = 0;
  const cookie = await login('admin@example.com', 'admin-secret');
  assert.equal((await call('POST', '/api/marketplace/updates/check', {}, { cookie })).status, 200);
  const auto = await call('PUT', '/api/marketplace/updates/acme-notes/auto', { enabled: true }, { cookie });
  assert.deepEqual(auto, { status: 200, body: { id: 'acme-notes', auto: true } });
  const prepare = await call('POST', '/api/marketplace/updates/acme-notes/prepare', {}, { cookie });
  assert.equal(prepare.status, 404);
  assert.equal(prepare.body.code, 'update_no_update');
  const rollback = await call('POST', '/api/marketplace/updates/acme-notes/rollback', {}, { cookie });
  assert.equal(rollback.status, 404);
  assert.equal(rollback.body.code, 'update_no_rollback');
  assert.equal((await call('PUT', '/api/marketplace/updates/acme-notes/auto', { enabled: 'yes' }, { cookie })).status, 400);
  assert.equal((await call('POST', '/api/marketplace/updates/acme-notes/rollback', { url: 'x' }, { cookie })).status, 400);
  assert.equal((await call('POST', '/api/marketplace/updates/..%2Fadmin/rollback', {}, { cookie })).status, 404);
  assert.equal((await call('GET', '/api/marketplace/updates?x=1', undefined, { cookie })).status, 400);
  assert.deepEqual(calls, ['check', 'list', 'auto:acme-notes:true', 'prepare:acme-notes', 'rollback:acme-notes']);
});
