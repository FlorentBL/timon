/**
 * The owner of a project: the account that registered it, set once, by the
 * route or the plugin facade, never by a body field.
 */
import './test-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { RequestAuth } from './users/identity.js';

await import('../tests/helpers/paid-license.js');
const { createTestAccount, grantTestPermissions } = await import('../tests/helpers/accounts.js');
const { dbApi } = await import('./db.js');
const { registerRoutes } = await import('./plugins-bundled/projects/routes.js');
const { projectsFor } = await import('./plugins/projects-facade.js');

const operator = createTestAccount(dbApi, { email: 'owner-op@test.local', name: 'Operator', passwordHash: 'unused', isSuperadmin: true });
const alice = createTestAccount(dbApi, { email: 'owner-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'owner-bob@test.local', name: 'Bob', passwordHash: 'unused' });
grantTestPermissions(dbApi, alice.id, ['projects:manage']);
grantTestPermissions(dbApi, bob.id, ['projects:manage']);

const auths: Record<string, () => RequestAuth> = {
  alice: () => ({ kind: 'session', user: alice, isSuperadmin: false }),
  bob: () => ({ kind: 'session', user: bob, isSuperadmin: false }),
  // A mission launched by Bob: its token carries Bob's account and a capped snapshot.
  'bob-mission': () => ({ kind: 'api-token', user: bob, isSuperadmin: false, permissions: ['projects:manage'], missionId: 'm-1' }),
  operator: () => ({ kind: 'daemon-token', user: null, isSuperadmin: true }),
};

async function withServer(fn: (call: (who: string, body: unknown) => Promise<Response>) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.auth = auths[req.header('x-test-who') ?? '']?.(); next(); });
  registerRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as AddressInfo).port;
  try {
    await fn((who, body) => fetch(`http://127.0.0.1:${port}/api/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-who': who },
      body: JSON.stringify(body),
    }));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('the account that registers a project owns it, a mission registers for its launcher', async () => {
  await withServer(async (call) => {
    assert.equal((await call('alice', { slug: 'owned-by-alice' })).status, 200);
    assert.equal((await call('bob-mission', { slug: 'owned-by-bob' })).status, 200);
  });
  assert.equal(dbApi.getProjectRow('owned-by-alice')?.owner_user_id, alice.id);
  assert.equal(dbApi.getProjectRow('owned-by-bob')?.owner_user_id, bob.id);
});

test('the operator token registers a project without an owner', async () => {
  await withServer(async (call) => {
    assert.equal((await call('operator', { slug: 'no-owner' })).status, 200);
  });
  assert.equal(dbApi.getProjectRow('no-owner')?.owner_user_id, null);
});

test('no body field sets or moves the owner', async () => {
  await withServer(async (call) => {
    const res = await call('alice', { slug: 'forged-owner', owner_user_id: bob.id, ownerUserId: bob.id });
    assert.equal(res.status, 200);
    // Registering it again is refused: the second caller does not take it over.
    assert.equal((await call('bob', { slug: 'forged-owner' })).status, 400);
  });
  assert.equal(dbApi.getProjectRow('forged-owner')?.owner_user_id, alice.id);
});

test('the owner is set once and only to an existing account', () => {
  dbApi.upsertProject('set-once', {});
  assert.equal(dbApi.setProjectOwner('set-once', 'no-such-account'), false);
  assert.equal(dbApi.getProjectRow('set-once')?.owner_user_id, null);
  assert.equal(dbApi.setProjectOwner('set-once', alice.id), true);
  assert.equal(dbApi.setProjectOwner('set-once', bob.id), false);
  assert.equal(dbApi.getProjectRow('set-once')?.owner_user_id, alice.id);
});

test('the plugin facade gives the project to the account of the request, never to a job', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'timon-owner-'));
  const asAlice = projectsFor({ pluginId: 'acme', job: false, superadmin: false, manage: true, ownerUserId: alice.id });
  asAlice.create({ slug: 'facade-alice', cwd });
  assert.equal(dbApi.getProjectRow('facade-alice')?.owner_user_id, alice.id);
  const asJob = projectsFor({ pluginId: 'acme', job: true, superadmin: false, manage: true, ownerUserId: operator.id });
  asJob.create({ slug: 'facade-job' });
  assert.equal(dbApi.getProjectRow('facade-job')?.owner_user_id, null);
});
