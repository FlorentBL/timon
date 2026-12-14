/**
 * The project sharing gate, in front of the real routes of several modules
 * (agents, memory, projects, git): Alice and Bob on X, Bob alone on Y (he
 * registered it), Chloe outside the team.
 *
 * Whatever module serves a route about one project or one agent, a caller who
 * may not see the project gets the 404 of a missing one, a role too low for
 * the method gets a 403 `project_role_denied`, and the operator, a superadmin
 * and an install that never went members-only pass as before.
 */
import '../test-home.js';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import type { RequestAuth } from './identity.js';

await import('../../tests/helpers/paid-license.js');
await import('../../tests/helpers/claude-provider.js');
const { createTestAccount, grantTestPermissions } = await import('../../tests/helpers/accounts.js');
const { dbApi } = await import('../db.js');
const { AGENTS_DIR } = await import('../paths.js');
const { createProject } = await import('../projects.js');
const { registerProjectMembershipSource } = await import('./project-access.js');
const { createProjectSharingGate, sharingActionOf, sharingTargetOf } = await import('./sharing-gate.js');
const { createDaemonAuthMiddleware } = await import('../plugins-bundled/http/auth.js');
const { registerRoutes: registerAgentRoutes } = await import('../plugins-bundled/agents/routes.js');
const { registerRoutes: registerMemoryRoutes } = await import('../plugins-bundled/memory/routes.js');
const { registerRoutes: registerProjectRoutes } = await import('../plugins-bundled/projects/routes.js');

const root = createTestAccount(dbApi, { email: 'gate-root@test.local', name: 'Root', passwordHash: 'unused', isSuperadmin: true });
const alice = createTestAccount(dbApi, { email: 'gate-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'gate-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const chloe = createTestAccount(dbApi, { email: 'gate-chloe@test.local', name: 'Chloe', passwordHash: 'unused' });
for (const account of [alice, bob, chloe]) {
  grantTestPermissions(dbApi, account.id, ['agents:read', 'agents:manage', 'projects:read', 'projects:manage']);
}

const folder = (name: string) => realpathSync.native(mkdtempSync(join(tmpdir(), `timon-sharing-gate-${name}-`)));
createProject('x', { name: 'X', cwd: folder('x') });
createProject('y', { name: 'Y', cwd: folder('y') });
dbApi.setProjectOwner('y', bob.id);
// A project named like a fixed route of `/api/projects`: Bob's alone too.
createProject('demo', { name: 'Demo', cwd: folder('demo') });
dbApi.setProjectOwner('demo', bob.id);

function seedAgent(name: string, config: Record<string, unknown>): void {
  mkdirSync(join(AGENTS_DIR, name), { recursive: true });
  writeFileSync(join(AGENTS_DIR, name, 'config.json'), JSON.stringify(config));
}
seedAgent('x.coder', { project: 'x' });
seedAgent('y.coder', { project: 'y' });
seedAgent('hub', {});
// Agents named like fixed routes of `/api/agents`, attached to Y.
seedAgent('main', { project: 'y' });
seedAgent('active', { project: 'y' });

const auths: Record<string, () => RequestAuth> = {
  root: () => ({ kind: 'session', user: root, isSuperadmin: true }),
  operator: () => ({ kind: 'daemon-token', user: null, isSuperadmin: true }),
  alice: () => ({ kind: 'session', user: alice, isSuperadmin: false }),
  bob: () => ({ kind: 'session', user: bob, isSuperadmin: false }),
  chloe: () => ({ kind: 'session', user: chloe, isSuperadmin: false }),
  // A mission Alice launched: her account, a capped snapshot of her rights.
  'alice-mission': () => ({ kind: 'api-token', user: alice, isSuperadmin: false, permissions: ['agents:read', 'agents:manage'], missionId: 'm-alice' }),
};

type Call = (method: string, path: string, who: string, body?: string) => Promise<{ status: number; json: Record<string, unknown> }>;

async function withServer(fn: (call: Call) => Promise<void>): Promise<void> {
  const app = express();
  app.use((req, _res, next) => { req.auth = auths[req.header('x-test-who') ?? '']?.(); next(); });
  app.use(createProjectSharingGate());
  app.use(express.json());
  registerAgentRoutes(app);
  registerMemoryRoutes(app);
  registerProjectRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as AddressInfo).port;
  try {
    await fn(async (method, path, who, body) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { 'content-type': body === undefined ? 'application/json' : 'text/plain', 'x-test-who': who },
        body,
      });
      return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> };
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const READS = [
  '/api/agents/y.coder',
  '/api/agents/y.coder/memory',
  '/api/agents/y.coder/docs',
  '/api/projects/y/memory',
  '/api/projects/y/meta',
];

test('the gate knows which paths name a project or an agent', () => {
  const get = (path: string) => sharingTargetOf('GET', path);
  assert.deepEqual(get('/api/projects/y/memory/notes.md'), { kind: 'project', key: 'y', rest: ['memory', 'notes.md'] });
  assert.deepEqual(get('/api/memory/projects/y/proposals/3'), { kind: 'project', key: 'y', rest: ['proposals', '3'] });
  assert.equal(get('/api/git-remote/y/push')?.key, 'y');
  assert.equal(get('/api/grepai/y')?.key, 'y');
  assert.equal(get('/api/docker/y/rebuild')?.key, 'y');
  assert.deepEqual(get('/api/agents/y.coder/files'), { kind: 'agent', key: 'y.coder', rest: ['files'] });
  assert.equal(get('/api/agents/Caf%C3%A9')?.key, 'Café', 'a percent-encoded non-ASCII name is decoded'); // french-ok: a non-ASCII agent name under test
  assert.equal(get('/api/workflows/import/agent/y.coder')?.read, true);
  // Express routes ignore case: so does the gate, the name keeps its own.
  assert.deepEqual(get('/API/Agents/y.coder'), { kind: 'agent', key: 'y.coder', rest: [] });
  assert.equal(get('/Api/Projects/Y/meta')?.key, 'Y');
  for (const path of ['/api/projects', '/api/agents', '/api/grepai', '/api/tasks', '/api/agents/%E0%A4%A']) {
    assert.equal(get(path), null, path);
  }
});

test('only the exact fixed routes are left alone, never a name that looks like one', () => {
  for (const [method, path] of [
    ['POST', '/api/agents/spawn'], ['GET', '/api/agents/active'], ['HEAD', '/api/agents/active'],
    ['POST', '/api/agents/ephemeral'], ['PUT', '/api/agents/main'], ['PUT', '/API/Agents/Main/'],
    ['GET', '/api/projects/activity'], ['GET', '/api/projects/scores'], ['POST', '/api/projects/score'],
    ['POST', '/api/projects/demo'],
  ] as const) {
    assert.equal(sharingTargetOf(method, path), null, `${method} ${path}`);
  }
  for (const [method, path, key] of [
    // Another method on the same path is the agent or the project route.
    ['GET', '/api/agents/main', 'main'], ['DELETE', '/api/agents/main', 'main'], ['PATCH', '/api/agents/active', 'active'],
    ['GET', '/api/agents/spawn', 'spawn'], ['GET', '/api/projects/demo', 'demo'], ['DELETE', '/api/projects/activity', 'activity'],
    // A longer path is a sub-route of the agent or the project.
    ['GET', '/api/agents/main/config', 'main'], ['PUT', '/api/agents/main/config', 'main'], ['GET', '/api/agents/active/docs', 'active'],
    ['GET', '/api/projects/demo/meta', 'demo'], ['POST', '/api/projects/demo/memory/a.md', 'demo'],
    // Other prefixes have no collection: the segment is a project there.
    ['GET', '/api/grepai/demo', 'demo'], ['POST', '/api/docker/scores/rebuild', 'scores'], ['GET', '/api/git-remote/activity', 'activity'],
    ['GET', '/api/memory/projects/demo', 'demo'],
    // Express matches the raw path: an escaped `main` is not the fixed route.
    ['PUT', '/api/agents/%6Dain', 'main'],
  ] as const) {
    assert.equal(sharingTargetOf(method, path)?.key, key, `${method} ${path}`);
  }
});

test('a read needs view, a write edit, deleting or renaming an agent administer', () => {
  const agent = (path: string) => sharingTargetOf('GET', path)!;
  assert.equal(sharingActionOf('GET', agent('/api/agents/a')), 'view');
  assert.equal(sharingActionOf('PATCH', agent('/api/agents/a/config')), 'edit');
  assert.equal(sharingActionOf('PUT', agent('/api/agents/a/memory/x.md')), 'edit');
  assert.equal(sharingActionOf('DELETE', agent('/api/agents/a')), 'administer');
  assert.equal(sharingActionOf('POST', agent('/api/agents/a/rename')), 'administer');
  assert.equal(sharingActionOf('POST', agent('/api/agents/a/files/reveal')), 'view');
  assert.equal(sharingActionOf('DELETE', agent('/api/agents/a/approvals/7')), 'view');
  assert.equal(sharingActionOf('POST', agent('/api/workflows/import/agent/a')), 'view');
  assert.equal(sharingActionOf('POST', agent('/api/projects/x/memory/a.md')), 'edit');
});

test('before the install goes members-only, the gate lets every account through', async () => {
  await withServer(async (call) => {
    for (const path of READS) assert.equal((await call('GET', path, 'chloe')).status, 200, path);
  });
});

const memberships: Record<string, { project: string; role: 'reader' | 'contributor' | 'manager' }[]> = {
  [alice.id]: [{ project: 'x', role: 'contributor' }],
  [bob.id]: [{ project: 'x', role: 'reader' }],
};

test('an anonymous caller is refused by the real auth middleware, the gate opens nothing', async () => {
  registerProjectMembershipSource('acme-team', (userId) => memberships[userId] ?? []);
  const app = express();
  app.use(createDaemonAuthMiddleware({ token: 'daemon-secret-for-test', required: true }));
  app.use(createProjectSharingGate());
  registerAgentRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const port = (server.address() as AddressInfo).port;
    for (const path of ['/api/agents/x.coder', '/api/agents/y.coder', '/api/agents/y.coder/docs']) {
      assert.equal((await fetch(`http://127.0.0.1:${port}${path}`)).status, 401, path);
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('outside a project, its agents and its routes answer like missing ones, whatever the module', async () => {
  await withServer(async (call) => {
    for (const who of ['alice', 'alice-mission', 'chloe']) {
      for (const path of READS) {
        const r = await call('GET', path, who);
        assert.equal(r.status, 404, `${who} ${path}`);
        assert.equal(r.json.code, path.startsWith('/api/agents') ? 'agent_not_found' : 'project_not_found', `${who} ${path}`);
      }
      // What the agent is told at spawn: its rules, its project's files.
      assert.equal((await call('GET', '/api/agents/y.coder/injections', who)).status, 404, who);
      // A write learns nothing more than a read.
      assert.equal((await call('PUT', '/api/agents/y.coder/memory/notes.md', who, 'hello')).status, 404, who);
      assert.equal((await call('PATCH', '/api/agents/Y.CODER/config', who, '{}')).status, 404, `${who}: another case`);
      assert.equal((await call('DELETE', '/api/agents/y.coder', who)).status, 404, who);
    }
    // A project named in the query of an agent route must be visible too.
    assert.equal((await call('GET', '/api/agents/hub/memory?slug=y', 'alice')).status, 404);
    // The agent still exists for whoever may see it.
    assert.equal((await call('GET', '/api/agents/y.coder', 'bob')).status, 200);
  });
});

test('an agent or a project named like a fixed route stays out of reach', async () => {
  await withServer(async (call) => {
    for (const who of ['alice', 'chloe']) {
      for (const [method, path] of [
        ['GET', '/api/agents/main'], ['GET', '/api/agents/main/config'], ['DELETE', '/api/agents/main'],
        ['GET', '/api/agents/active/docs'], ['PATCH', '/api/agents/active/config'],
        // Any case reaches the agent route: it does not slip past the gate.
        ['GET', '/API/Agents/y.coder'],
      ] as const) {
        const r = await call(method, path, who, method === 'PATCH' ? '{}' : undefined);
        assert.equal(r.status, 404, `${who} ${method} ${path}`);
        assert.equal(r.json.code, 'agent_not_found', `${who} ${method} ${path}`);
      }
      // The projects route and a prefix no module of this server serves: the gate answers alone.
      for (const path of ['/api/projects/demo/meta', '/api/grepai/demo', '/api/memory/projects/demo']) {
        const r = await call('GET', path, who);
        assert.equal(r.status, 404, `${who} ${path}`);
        assert.equal(r.json.code, 'project_not_found', `${who} ${path}`);
      }
    }
    // Bob sees Y and Demo: the same routes answer him.
    for (const path of ['/api/agents/main', '/api/agents/active', '/api/projects/demo/meta']) {
      assert.equal((await call('GET', path, 'bob')).status, 200, path);
    }
  });
});

test('the fixed routes themselves are not stopped by a same-named agent or project', async () => {
  const app = express();
  app.use((req, _res, next) => { req.auth = auths[req.header('x-test-who') ?? '']?.(); next(); });
  app.use(createProjectSharingGate());
  // Stands for the real handlers, which keep their own checks: only the gate is under test.
  app.use((_req, res) => { res.json({ reached: true }); });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const port = (server.address() as AddressInfo).port;
    for (const [method, path] of [
      ['POST', '/api/agents/spawn'], ['GET', '/api/agents/active'], ['POST', '/api/agents/ephemeral'],
      ['PUT', '/api/agents/main'], ['GET', '/api/projects/activity'], ['GET', '/api/projects/scores'],
      ['POST', '/api/projects/score'], ['POST', '/api/projects/demo'],
    ] as const) {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'x-test-who': 'alice' } });
      assert.equal(res.status, 200, `${method} ${path}`);
      assert.deepEqual(await res.json(), { reached: true }, `${method} ${path}`);
    }
    // The control: the same server stops the agent route.
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/agents/main`, { headers: { 'x-test-who': 'alice' } })).status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('members reach their project\'s agents with the actions their role gives', async () => {
  await withServer(async (call) => {
    for (const who of ['alice', 'alice-mission', 'bob']) {
      for (const path of ['/api/agents/x.coder', '/api/agents/x.coder/memory', '/api/projects/x/memory']) {
        assert.equal((await call('GET', path, who)).status, 200, `${who} ${path}`);
      }
    }
    // Alice contributes to X: she edits its agent's memory.
    assert.equal((await call('PUT', '/api/agents/x.coder/memory/notes.md', 'alice', 'hello')).status, 200);
    // Bob only reads X: the write is refused, saying why.
    const write = await call('PUT', '/api/agents/x.coder/memory/notes.md', 'bob', 'hello');
    assert.equal(write.status, 403);
    assert.equal(write.json.code, 'project_role_denied');
    // Deleting an agent is the project manager's: a contributor is refused.
    const removal = await call('DELETE', '/api/agents/x.coder', 'alice');
    assert.equal(removal.status, 403);
    assert.equal(removal.json.code, 'project_role_denied');
  });
});

test('an agent attached to no project, the operator and a superadmin are untouched', async () => {
  await withServer(async (call) => {
    for (const who of ['alice', 'chloe']) assert.equal((await call('GET', '/api/agents/hub', who)).status, 200, who);
    for (const who of ['root', 'operator']) {
      for (const path of READS) assert.equal((await call('GET', path, who)).status, 200, `${who} ${path}`);
    }
    // An unknown agent is still the route's 404, not the gate's.
    assert.equal((await call('GET', '/api/agents/nobody', 'chloe')).status, 404);
  });
});
