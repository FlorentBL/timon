/**
 * The routes of one project under project sharing: Alice and Bob on X, Bob
 * alone on Y (he registered it), Chloe outside the team.
 *
 * A caller who may not see a project gets the 404 of a project that does not
 * exist; a member whose role is too low gets a 403 `project_role_denied`; the
 * operator and a superadmin reach everything; an install that never went
 * members-only behaves as before.
 */
import '../../test-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { RequestAuth } from '../../users/identity.js';

await import('../../../tests/helpers/paid-license.js');
const { createTestAccount, grantTestPermissions } = await import('../../../tests/helpers/accounts.js');
const { dbApi } = await import('../../db.js');
const { createProject } = await import('../../projects.js');
const { registerRoutes } = await import('./routes.js');
const { registerProjectCardTimeoutRoutes } = await import('./card-timeout-routes.js');
const { registerProjectExtraDirsRoutes } = await import('./extra-dirs-routes.js');
const { registerProjectUsageRoutes } = await import('./usage-routes.js');
const { registerProjectBudgetRoutes } = await import('./budget-routes.js');
const { registerProjectMembershipSource } = await import('../../users/project-access.js');
const { createDaemonAuthMiddleware } = await import('../http/auth.js');

const root = createTestAccount(dbApi, { email: 'routes-root@test.local', name: 'Root', passwordHash: 'unused', isSuperadmin: true });
const alice = createTestAccount(dbApi, { email: 'routes-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'routes-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const chloe = createTestAccount(dbApi, { email: 'routes-chloe@test.local', name: 'Chloe', passwordHash: 'unused' });
for (const account of [alice, bob, chloe]) grantTestPermissions(dbApi, account.id, ['projects:read', 'projects:manage']);

// One pole holds both, so its member list is filtered too.
createProject('x', { name: 'X', workspace: 'team' });
createProject('y', { name: 'Y', workspace: 'team' });
dbApi.setProjectOwner('y', bob.id);

const auths: Record<string, () => RequestAuth> = {
  root: () => ({ kind: 'session', user: root, isSuperadmin: true }),
  operator: () => ({ kind: 'daemon-token', user: null, isSuperadmin: true }),
  alice: () => ({ kind: 'session', user: alice, isSuperadmin: false }),
  bob: () => ({ kind: 'session', user: bob, isSuperadmin: false }),
  chloe: () => ({ kind: 'session', user: chloe, isSuperadmin: false }),
  // A mission Alice launched: her account, a capped snapshot of her rights.
  'alice-mission': () => ({ kind: 'api-token', user: alice, isSuperadmin: false, permissions: ['projects:manage'], missionId: 'm-alice' }),
};

type Call = (method: string, path: string, who: string, body?: unknown) => Promise<{ status: number; json: Record<string, unknown> }>;

async function withServer(fn: (call: Call) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.auth = auths[req.header('x-test-who') ?? '']?.(); next(); });
  registerRoutes(app);
  registerProjectCardTimeoutRoutes(app);
  registerProjectExtraDirsRoutes(app);
  registerProjectUsageRoutes(app);
  registerProjectBudgetRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as AddressInfo).port;
  try {
    await fn(async (method, path, who, body) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-test-who': who },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> };
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const READS = ['/meta', '/roles', '/card-timeout', '/extra-dirs', '/usage', '/budget'];

/** The slugs each list route shows `who`: the project list, the poles' members, the activity. */
async function listedBy(call: Call, who: string): Promise<{ projects: string[]; poles: string[]; activity: string[] }> {
  const list = await call('GET', '/api/projects', who);
  assert.equal(list.status, 200, who);
  const workspaces = await call('GET', '/api/workspaces', who);
  assert.equal(workspaces.status, 200, who);
  const activity = await call('GET', '/api/projects/activity', who);
  assert.equal(activity.status, 200, who);
  return {
    projects: (list.json.projects as { slug: string }[]).map((p) => p.slug).sort(),
    poles: (workspaces.json.workspaces as { projects: string[] }[]).flatMap((w) => w.projects).sort(),
    activity: Object.keys(activity.json.activity as Record<string, number>).sort(),
  };
}

dbApi.touchProjectActivity('x');
dbApi.touchProjectActivity('y');

test('before the install goes members-only, every account lists every project', async () => {
  await withServer(async (call) => {
    for (const who of ['alice', 'bob', 'chloe', 'root', 'operator']) {
      assert.deepEqual(await listedBy(call, who), { projects: ['x', 'y'], poles: ['x', 'y'], activity: ['x', 'y'] }, who);
    }
  });
});

test('before the install goes members-only, every account reads and edits as before', async () => {
  await withServer(async (call) => {
    for (const suffix of READS) assert.equal((await call('GET', `/api/projects/y${suffix}`, 'chloe')).status, 200, suffix);
    assert.equal((await call('PUT', '/api/projects/y/card-timeout', 'chloe', { card_timeout_ms: 60_000 })).status, 200);
  });
});

const memberships: Record<string, { project: string; role: 'reader' | 'contributor' | 'manager' }[]> = {
  [alice.id]: [{ project: 'x', role: 'contributor' }],
  [bob.id]: [{ project: 'x', role: 'manager' }],
};
let handle: ReturnType<typeof registerProjectMembershipSource>;

test('an anonymous caller is refused by the real auth middleware', async () => {
  handle = registerProjectMembershipSource('acme-team', (userId) => memberships[userId] ?? []);
  const app = express();
  app.use(createDaemonAuthMiddleware({ token: 'daemon-secret-for-test', required: true }));
  registerRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const port = (server.address() as AddressInfo).port;
    for (const path of ['/api/projects/x/meta', '/api/projects/x/roles']) {
      assert.equal((await fetch(`http://127.0.0.1:${port}${path}`)).status, 401, path);
    }
    const put = await fetch(`http://127.0.0.1:${port}/api/projects/x/meta`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"name":"Z"}' });
    assert.equal(put.status, 401);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('the project lists show each account only its projects: Alice X, Bob X and Y, Chloe none', async () => {
  await withServer(async (call) => {
    const expected: Record<string, string[]> = {
      alice: ['x'],
      'alice-mission': ['x'],
      bob: ['x', 'y'],
      chloe: [],
      root: ['x', 'y'],
      operator: ['x', 'y'],
    };
    for (const [who, slugs] of Object.entries(expected)) {
      assert.deepEqual(await listedBy(call, who), { projects: slugs, poles: slugs, activity: slugs }, who);
    }
  });
});

test('Chloe, outside the team, gets the 404 of a project that does not exist', async () => {
  await withServer(async (call) => {
    for (const slug of ['x', 'y']) {
      for (const suffix of READS) {
        const res = await call('GET', `/api/projects/${slug}${suffix}`, 'chloe');
        assert.equal(res.status, 404, `${slug}${suffix}`);
        assert.equal(res.json.code, 'project_not_found');
      }
      assert.equal((await call('PUT', `/api/projects/${slug}/meta`, 'chloe', { name: 'Taken' })).status, 404);
      assert.equal((await call('DELETE', `/api/projects/${slug}`, 'chloe')).status, 404);
    }
    // The same answer as a slug nobody registered: existence does not leak.
    const ghost = await call('GET', '/api/projects/ghost/usage', 'chloe');
    assert.deepEqual([ghost.status, ghost.json.code], [404, 'project_not_found']);
  });
  assert.equal(dbApi.getProjectRow('x')?.name, 'X');
  assert.ok(dbApi.getProjectRow('y'));
});

test('Alice reads X, cannot administer it, and does not see Y', async () => {
  await withServer(async (call) => {
    for (const suffix of READS) assert.equal((await call('GET', `/api/projects/x${suffix}`, 'alice')).status, 200, suffix);
    const put = await call('PUT', '/api/projects/x/meta', 'alice', { name: 'Renamed by Alice' });
    assert.equal(put.status, 403);
    assert.equal(put.json.code, 'project_role_denied');
    assert.equal((await call('PUT', '/api/projects/x/card-timeout', 'alice', { card_timeout_ms: 1000 })).status, 403);
    assert.equal((await call('PUT', '/api/projects/x/budget', 'alice', { tokens: 1000, period: 'day' })).status, 403);
    assert.equal((await call('DELETE', '/api/projects/x/budget', 'alice')).status, 403);
    assert.equal((await call('PATCH', '/api/projects/x/roles/code', 'alice', { agent: 'nobody' })).status, 403);
    assert.equal((await call('DELETE', '/api/projects/x', 'alice')).status, 403);
    assert.equal((await call('GET', '/api/projects/y/meta', 'alice')).status, 404);
    // Her mission reaches what she reaches, no more.
    assert.equal((await call('GET', '/api/projects/x/meta', 'alice-mission')).status, 200);
    assert.equal((await call('GET', '/api/projects/y/meta', 'alice-mission')).status, 404);
    assert.equal((await call('PUT', '/api/projects/x/meta', 'alice-mission', { name: 'By her mission' })).status, 403);
  });
  assert.equal(dbApi.getProjectRow('x')?.name, 'X');
});

test('Bob manages X as its manager and Y as its owner', async () => {
  await withServer(async (call) => {
    assert.equal((await call('PUT', '/api/projects/x/meta', 'bob', { name: 'X by Bob' })).status, 200);
    assert.equal((await call('PUT', '/api/projects/y/card-timeout', 'bob', { card_timeout_ms: 120_000 })).status, 200);
    assert.equal((await call('GET', '/api/projects/y/roles', 'bob')).status, 200);
  });
  assert.equal(dbApi.getProjectRow('x')?.name, 'X by Bob');
});

test('the role decides, the account right still applies', async () => {
  // Bob loses projects:manage: managing X is no longer his, reading it still is.
  grantTestPermissions(dbApi, bob.id, ['projects:read']);
  await withServer(async (call) => {
    const put = await call('PUT', '/api/projects/x/meta', 'bob', { name: 'Again' });
    assert.equal(put.status, 403);
    assert.equal(put.json.code, 'account_lacks_permission');
    assert.equal((await call('PUT', '/api/projects/x/budget', 'bob', { tokens: 1000, period: 'day' })).status, 403);
    assert.equal((await call('GET', '/api/projects/x/meta', 'bob')).status, 200);
  });
  grantTestPermissions(dbApi, bob.id, ['projects:read', 'projects:manage']);
});

test('removing Bob from X closes X to him at the next request, Y stays his', async () => {
  memberships[bob.id] = [];
  handle.invalidate(bob.id);
  await withServer(async (call) => {
    assert.equal((await call('GET', '/api/projects/x/meta', 'bob')).status, 404);
    assert.equal((await call('GET', '/api/projects/y/meta', 'bob')).status, 200);
  });
});

test('the operator and a superadmin reach every project', async () => {
  await withServer(async (call) => {
    for (const who of ['operator', 'root']) {
      assert.equal((await call('GET', '/api/projects/y/meta', who)).status, 200, who);
      assert.equal((await call('PUT', '/api/projects/x/meta', who, { name: 'X' })).status, 200, who);
    }
  });
});
