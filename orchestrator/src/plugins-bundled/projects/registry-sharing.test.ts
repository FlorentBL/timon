/**
 * The project registry under project sharing, beyond the project list: the
 * lead a pole names, the folders a project is given, the agents pinned to its
 * task roles, where a removal moves its agents, and the scores board.
 *
 * Alice manages X, Bob reads X and owns Y, Chloe is outside the team. A member
 * of X never learns who works on Y, nor reaches Y's files through a folder.
 * The operator and a superadmin are untouched; an install that never went
 * members-only behaves as before.
 */
import '../../test-home.js';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import type { RequestAuth } from '../../users/identity.js';

await import('../../../tests/helpers/paid-license.js');
await import('../../../tests/helpers/claude-provider.js');
const { createTestAccount, grantTestPermissions } = await import('../../../tests/helpers/accounts.js');
const { dbApi } = await import('../../db.js');
const { AGENTS_DIR } = await import('../../paths.js');
const { createProject, listProjects } = await import('../../projects.js');
const { createWorkspace } = await import('../../workspaces.js');
const { registerRoutes } = await import('./routes.js');
const { registerProjectExtraDirsRoutes } = await import('./extra-dirs-routes.js');
const { registerRoutes: registerDreamsRoutes } = await import('../dreams/routes.js');
const { registerProjectMembershipSource } = await import('../../users/project-access.js');

const root = createTestAccount(dbApi, { email: 'registry-root@test.local', name: 'Root', passwordHash: 'unused', isSuperadmin: true });
const alice = createTestAccount(dbApi, { email: 'registry-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'registry-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const chloe = createTestAccount(dbApi, { email: 'registry-chloe@test.local', name: 'Chloe', passwordHash: 'unused' });
for (const account of [alice, bob, chloe]) {
  grantTestPermissions(dbApi, account.id, ['projects:read', 'projects:manage', 'agents:manage', 'agents:privileged-config']);
}

const folder = (name: string) => realpathSync.native(mkdtempSync(join(tmpdir(), `timon-registry-sharing-${name}-`)));
const xRoot = folder('x');
const yRoot = folder('y');
const ySub = join(yRoot, 'sub');
const ySecrets = join(yRoot, 'secrets');
mkdirSync(ySub);
mkdirSync(ySecrets);
createProject('x', { name: 'X', cwd: xRoot });
createProject('y', { name: 'Y', cwd: yRoot });
dbApi.setProjectOwner('y', bob.id);

function seedAgent(name: string, config: Record<string, unknown>): void {
  mkdirSync(join(AGENTS_DIR, name), { recursive: true });
  writeFileSync(join(AGENTS_DIR, name, 'config.json'), JSON.stringify(config));
}
seedAgent('x.coder', { project: 'x', cwd: xRoot });
seedAgent('y.coder', { project: 'y', cwd: yRoot });
createWorkspace({ name: 'Lab', slug: 'lab', lead_agent: 'y.coder' });

const auths: Record<string, () => RequestAuth> = {
  root: () => ({ kind: 'session', user: root, isSuperadmin: true }),
  operator: () => ({ kind: 'daemon-token', user: null, isSuperadmin: true }),
  alice: () => ({ kind: 'session', user: alice, isSuperadmin: false }),
  bob: () => ({ kind: 'session', user: bob, isSuperadmin: false }),
  chloe: () => ({ kind: 'session', user: chloe, isSuperadmin: false }),
};

type Call = (method: string, path: string, who: string, body?: unknown) => Promise<{ status: number; json: Record<string, unknown> }>;

async function withServer(fn: (call: Call) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.auth = auths[req.header('x-test-who') ?? '']?.(); next(); });
  registerRoutes(app);
  registerProjectExtraDirsRoutes(app);
  registerDreamsRoutes(app);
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

async function leadOf(call: Call, who: string): Promise<string | null> {
  const res = await call('GET', '/api/workspaces', who);
  assert.equal(res.status, 200, who);
  return (res.json.workspaces as { slug: string; lead_agent: string | null }[]).find((w) => w.slug === 'lab')!.lead_agent;
}

test('before the install goes members-only, a pole names its lead and any folder is accepted', async () => {
  await withServer(async (call) => {
    assert.equal(await leadOf(call, 'chloe'), 'y.coder');
    const dirs = await call('PUT', '/api/projects/x/extra-dirs', 'alice', { extra_dirs: [{ path: ySub, mode: 'read' }] });
    assert.equal(dirs.status, 200, JSON.stringify(dirs.json));
  });
});

test('with a source, a pole does not name a lead of a project the caller may not see', async () => {
  registerProjectMembershipSource('acme-team', (userId) => (
    userId === alice.id ? [{ project: 'x', role: 'manager' }]
      : userId === bob.id ? [{ project: 'x', role: 'reader' }]
        : []
  ));
  await withServer(async (call) => {
    assert.equal(await leadOf(call, 'alice'), null);
    assert.equal(await leadOf(call, 'chloe'), null);
    assert.equal(await leadOf(call, 'bob'), 'y.coder');
    assert.equal(await leadOf(call, 'root'), 'y.coder');
    assert.equal(await leadOf(call, 'operator'), 'y.coder');
    // Nor may she make one of Y's agents a pole's lead: it answers like an unknown agent.
    const created = await call('POST', '/api/workspaces', 'alice', { name: 'Spy', lead_agent: 'y.coder' });
    assert.equal(created.status, 404);
    assert.equal(created.json.code, 'agent_not_found');
    const patched = await call('PATCH', '/api/workspaces/lab', 'alice', { lead_agent: 'y.coder' });
    assert.equal(patched.status, 404);
    assert.equal((await call('POST', '/api/workspaces', 'alice', { name: 'Own', lead_agent: 'x.coder' })).status, 201);
  });
});

test('a folder inside, around or equal to a project out of reach is refused, naming no project', async () => {
  await withServer(async (call) => {
    for (const cwd of [ySub, yRoot, join(yRoot, '..')]) {
      const created = await call('POST', '/api/projects', 'alice', { slug: 'spy', name: 'Spy', cwd });
      assert.equal(created.status, 403, cwd);
      assert.equal(created.json.code, 'project_role_denied');
      assert.doesNotMatch(JSON.stringify(created.json), /"y"|\bY\b/, 'the answer does not name Y');
    }
    assert.ok(!listProjects().includes('spy'));
    const moved = await call('PUT', '/api/projects/x/meta', 'alice', { cwd: ySub });
    assert.equal(moved.status, 403);
    assert.equal(dbApi.getProjectRow('x')?.cwd, xRoot, 'X kept its folder');
    // A new extra folder in Y is refused; the one stored before the switch stays editable around it.
    const opened = await call('PUT', '/api/projects/x/extra-dirs', 'alice', { extra_dirs: [{ path: ySub, mode: 'read' }, { path: ySecrets, mode: 'read' }] });
    assert.equal(opened.status, 403);
    const added = await call('POST', '/api/projects/x/extra-dirs', 'alice', { path: ySecrets, mode: 'read' });
    assert.equal(added.status, 403);
    const kept = await call('PUT', '/api/projects/x/extra-dirs', 'alice', { extra_dirs: [{ path: ySub, mode: 'write' }] });
    assert.equal(kept.status, 200, JSON.stringify(kept.json));
    // A folder of her own, or of no project, is hers to use.
    const own = await call('POST', '/api/projects', 'alice', { slug: 'z', name: 'Z', cwd: folder('z') });
    assert.equal(own.status, 200, JSON.stringify(own.json));
    // Bob owns Y: its folders are his; the operator and a superadmin are not bounded.
    const bobs = await call('POST', '/api/projects/y/extra-dirs', 'bob', { path: ySecrets, mode: 'read' });
    assert.equal(bobs.status, 200, JSON.stringify(bobs.json));
    assert.equal((await call('POST', '/api/projects', 'root', { slug: 'y-web', name: 'Y web', cwd: ySub })).status, 200);
  });
});

test('a task role cannot pin an agent of a project out of reach', async () => {
  await withServer(async (call) => {
    const put = await call('PUT', '/api/projects/x/roles', 'alice', { code: { agent: 'y.coder' } });
    assert.equal(put.status, 404);
    assert.equal(put.json.code, 'agent_not_found');
    const patch = await call('PATCH', '/api/projects/x/roles/code', 'alice', { agent: 'y.coder' });
    assert.equal(patch.status, 404);
    assert.equal(patch.json.code, 'agent_not_found');
    const own = await call('PATCH', '/api/projects/x/roles/code', 'alice', { agent: 'x.coder' });
    assert.equal(own.status, 200, JSON.stringify(own.json));
  });
});

test('removing a project cannot move its agents into a project out of reach', async () => {
  await withServer(async (call) => {
    const res = await call('DELETE', '/api/projects/x?agents=move&to=y', 'alice');
    assert.equal(res.status, 404);
    assert.equal(res.json.code, 'project_not_found');
    assert.ok(listProjects().includes('x'), 'X is still there');
  });
});

test('the scores board lists only the projects the caller sees', async () => {
  await withServer(async (call) => {
    const slugs = async (who: string) => {
      const res = await call('GET', '/api/projects/scores', who);
      assert.equal(res.status, 200, who);
      return (res.json.projects as { slug: string }[]).map((p) => p.slug).sort();
    };
    assert.deepEqual(await slugs('alice'), ['x', 'z']);
    assert.deepEqual(await slugs('chloe'), []);
    // Y web lies in Y's folder but is registered by Root: Bob is no member of it.
    assert.deepEqual(await slugs('bob'), ['x', 'y']);
    assert.deepEqual(await slugs('root'), ['x', 'y', 'y-web', 'z']);
  });
});
