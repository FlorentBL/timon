/**
 * Pipelines shared through their projects (`docs/PROJECT-SHARING.md`): Alice a
 * contributor of X and a reader of Z, Bob a manager of X who owns Y and Z, Dave
 * a reader of X, Chloe outside. A pipeline works on the projects of its steps'
 * agents.
 *
 * Once the install is members-only, the members of X see a pipeline whose every
 * step works on X; a reader runs nothing, a contributor runs and edits it, and
 * nobody edits it beyond the projects it already had. A pipeline with a step on
 * Y, or on no project at all, stays its owner's. A run shows only the steps the
 * reader may see.
 */
import '../../test-home.js';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { RequestAuth } from '../../users/identity.js';

await import('../../../tests/helpers/paid-license.js');
await import('../../../tests/helpers/claude-provider.js');
const { createTestAccount, grantTestPermissions } = await import('../../../tests/helpers/accounts.js');
const { dbApi } = await import('../../db.js');
const { agentDir } = await import('../../paths.js');
const { createProject } = await import('../../projects.js');
const { createPipeline, getPipeline } = await import('../../pipelines.js');
const { registerRoutes } = await import('./routes.js');
const { registerProjectMembershipSource } = await import('../../users/project-access.js');
const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { pipelinesFor } = await import('../../plugins/pipelines-facade.js');
const { PluginAutomationError } = await import('../../plugins/automation-scope.js');

const KANBAN = ['kanban:read', 'kanban:write'];
const alice = createTestAccount(dbApi, { email: 'pipe-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'pipe-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const chloe = createTestAccount(dbApi, { email: 'pipe-chloe@test.local', name: 'Chloe', passwordHash: 'unused' });
const dave = createTestAccount(dbApi, { email: 'pipe-dave@test.local', name: 'Dave', passwordHash: 'unused' });
for (const account of [alice, bob, chloe, dave]) grantTestPermissions(dbApi, account.id, KANBAN);

createProject('x', { name: 'X' });
createProject('y', { name: 'Y' });
createProject('z', { name: 'Z' });
dbApi.setProjectOwner('y', bob.id);
dbApi.setProjectOwner('z', bob.id);

function agent(name: string, project: string | null): void {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify({ cwd: process.env.TIMON_HOME, ...(project ? { project } : {}) }));
}
agent('x-coder', 'x');
agent('y-coder', 'y');
agent('z-coder', 'z');
agent('loose', null);

const step = (id: string, on: string) => ({ id, agent: on, type: 'research' as const, prompt: `${id} {{input.what}}` });
const P = {
  aliceX: createPipeline({ name: 'alice-x', description: null, definition: { steps: [step('plan', 'x-coder')] }, ownerUserId: alice.id }),
  bobXY: createPipeline({ name: 'bob-xy', description: null, definition: { steps: [step('plan', 'x-coder'), step('ship', 'y-coder')] }, ownerUserId: bob.id }),
  bobLoose: createPipeline({ name: 'bob-loose', description: null, definition: { steps: [step('plan', 'loose')] }, ownerUserId: bob.id }),
};

const auths: Record<string, () => RequestAuth> = {
  alice: () => ({ kind: 'session', user: alice, isSuperadmin: false }),
  bob: () => ({ kind: 'session', user: bob, isSuperadmin: false }),
  chloe: () => ({ kind: 'session', user: chloe, isSuperadmin: false }),
  dave: () => ({ kind: 'session', user: dave, isSuperadmin: false }),
};

type Reply = { status: number; json: Record<string, unknown> };
type Call = (method: string, path: string, who: string | null, body?: unknown) => Promise<Reply>;

async function withServer(fn: (call: Call) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.auth = auths[req.header('x-test-who') ?? '']?.(); next(); });
  registerRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as AddressInfo).port;
  try {
    await fn(async (method, path, who, body) => {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (who) headers['x-test-who'] = who;
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> };
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const listOf = async (call: Call, who: string): Promise<string[]> => {
  const res = await call('GET', '/api/pipelines', who);
  assert.equal(res.status, 200, who);
  return (res.json.pipelines as { id: string }[]).map((p) => p.id).sort();
};
const taskCount = () => dbApi.listTasks().length;

test('before the install goes members-only, Bob does not see Alice\'s pipeline', async () => {
  await withServer(async (call) => {
    assert.deepEqual(await listOf(call, 'bob'), [P.bobXY.id, P.bobLoose.id].sort());
    assert.equal((await call('GET', `/api/pipelines/${P.aliceX.id}`, 'bob')).status, 404);
  });
});

const memberships: Record<string, { project: string; role: 'reader' | 'contributor' | 'manager' }[]> = {
  [alice.id]: [{ project: 'x', role: 'contributor' }, { project: 'z', role: 'reader' }],
  [bob.id]: [{ project: 'x', role: 'manager' }],
  [dave.id]: [{ project: 'x', role: 'reader' }],
};
let handle: ReturnType<typeof registerProjectMembershipSource>;

test('an anonymous caller is refused by the real auth middleware', async () => {
  handle = registerProjectMembershipSource('acme-pipelines', (userId) => memberships[userId] ?? []);
  const app = express();
  app.use(createDaemonAuthMiddleware({ token: 'daemon-secret-for-test', required: true }));
  app.use(express.json());
  registerRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const port = (server.address() as AddressInfo).port;
    for (const path of ['/api/pipelines', `/api/pipelines/${P.aliceX.id}`]) {
      assert.equal((await fetch(`http://127.0.0.1:${port}${path}`)).status, 401, path);
    }
    const run = await fetch(`http://127.0.0.1:${port}/api/pipelines/${P.aliceX.id}/run`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(run.status, 401);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('a pipeline of X is shared with X\'s members; one touching Y or no project stays its owner\'s', async () => {
  await withServer(async (call) => {
    assert.deepEqual(await listOf(call, 'bob'), [P.aliceX.id, P.bobXY.id, P.bobLoose.id].sort());
    assert.deepEqual(await listOf(call, 'dave'), [P.aliceX.id]);
    assert.deepEqual(await listOf(call, 'alice'), [P.aliceX.id]);
    assert.deepEqual(await listOf(call, 'chloe'), []);
    assert.equal((await call('GET', `/api/pipelines/${P.bobXY.id}`, 'alice')).status, 404);
    assert.equal((await call('GET', `/api/pipelines/${P.bobLoose.id}`, 'alice')).status, 404);
    assert.equal((await call('GET', `/api/pipelines/${P.aliceX.id}`, 'chloe')).status, 404);
    assert.equal((await call('GET', `/api/pipelines/${P.aliceX.id}`, 'dave')).status, 200);
  });
});

test('Dave, a reader of X, sees Alice\'s pipeline and may not change, delete or run it', async () => {
  await withServer(async (call) => {
    const before = getPipeline(P.aliceX.id);
    const tasks = taskCount();
    for (const res of [
      await call('PUT', `/api/pipelines/${P.aliceX.id}`, 'dave', { name: 'taken' }),
      await call('DELETE', `/api/pipelines/${P.aliceX.id}`, 'dave'),
      await call('POST', `/api/pipelines/${P.aliceX.id}/run`, 'dave', { input: { what: 'x' } }),
    ]) {
      assert.equal(res.status, 403, JSON.stringify(res.json));
      assert.equal(res.json.code, 'project_role_denied');
    }
    assert.deepEqual(getPipeline(P.aliceX.id), before);
    assert.equal(taskCount(), tasks, 'no card opened');
  });
});

test('Bob edits Alice\'s pipeline of X, which keeps its owner, and may not take it out of X', async () => {
  await withServer(async (call) => {
    const res = await call('PUT', `/api/pipelines/${P.aliceX.id}`, 'bob', { description: 'tightened by bob' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(getPipeline(P.aliceX.id)?.description, 'tightened by bob');
    assert.equal(getPipeline(P.aliceX.id)?.owner_user_id, alice.id);

    // A step outside any project, or on a project the pipeline did not have:
    // the pipeline would leave X, or show Y to its owner.
    for (const extra of [step('loose', 'loose'), step('ship', 'z-coder')]) {
      const widened = await call('PUT', `/api/pipelines/${P.aliceX.id}`, 'bob', { definition: { steps: [step('plan', 'x-coder'), extra] } });
      assert.equal(widened.status, 403, JSON.stringify(widened.json));
      assert.equal(widened.json.code, 'project_role_denied');
    }
    assert.equal(getPipeline(P.aliceX.id)?.definition.steps.length, 1);
    // Within X, a new step is fine.
    const within = await call('PUT', `/api/pipelines/${P.aliceX.id}`, 'bob', { definition: { steps: [step('plan', 'x-coder'), step('check', 'x-coder')] } });
    assert.equal(within.status, 200, JSON.stringify(within.json));
  });
});

test('creating a pipeline asks the role on every project of its steps; Y is never named', async () => {
  await withServer(async (call) => {
    const onY = await call('POST', '/api/pipelines', 'alice', { name: 'a-y', definition: { steps: [step('plan', 'y-coder')] } });
    assert.equal(onY.status, 404);
    assert.equal(onY.json.code, 'project_not_found');
    assert.doesNotMatch(JSON.stringify(onY.json), /\by\b|Y/);
    const onZ = await call('POST', '/api/pipelines', 'alice', { name: 'a-z', definition: { steps: [step('plan', 'z-coder')] } });
    assert.equal(onZ.status, 403);
    assert.equal(onZ.json.code, 'project_role_denied');
    const byDave = await call('POST', '/api/pipelines', 'dave', { name: 'd-x', definition: { steps: [step('plan', 'x-coder')] } });
    assert.equal(byDave.status, 403);
    const onX = await call('POST', '/api/pipelines', 'alice', { name: 'a-x2', definition: { steps: [step('plan', 'x-coder')] } });
    assert.equal(onX.status, 201, JSON.stringify(onX.json));
  });
});

test('a run is the project\'s: Alice reads Bob\'s run of X, never a run with a step on Y', async () => {
  await withServer(async (call) => {
    const runX = await call('POST', `/api/pipelines/${P.aliceX.id}/run`, 'bob', { input: { what: 'x' } });
    assert.equal(runX.status, 201, JSON.stringify(runX.json));
    const runXId = runX.json.run_id as string;
    const byAlice = await call('GET', `/api/pipelines/runs/${runXId}`, 'alice');
    assert.equal(byAlice.status, 200, JSON.stringify(byAlice.json));
    assert.equal((byAlice.json.steps as unknown[]).length, 2);
    assert.equal((await call('GET', `/api/pipelines/runs/${runXId}`, 'chloe')).status, 404);

    // Bob runs his own X+Y pipeline once he owns Y: Alice cannot see that run.
    const runXY = await call('POST', `/api/pipelines/${P.bobXY.id}/run`, 'bob', { input: { what: 'xy' } });
    assert.equal(runXY.status, 201, JSON.stringify(runXY.json));
    assert.equal((await call('GET', `/api/pipelines/runs/${runXY.json.run_id as string}`, 'alice')).status, 404);
  });
});

test('the plugin façade applies the same roles for the user of a request; a job stays unbounded', () => {
  const caller = (viewer: typeof alice | null) => ({
    pluginId: 'acme-pipes', viewer: viewer ? { id: viewer.id, isSuperadmin: false, permissions: KANBAN } : null,
    job: viewer === null, superadmin: false, declared: KANBAN, unattended: false,
  });
  const tasks = taskCount();
  assert.throws(() => pipelinesFor(caller(dave)).run(P.aliceX.id, { what: 'x' }),
    (err: unknown) => err instanceof PluginAutomationError && err.code === 'forbidden');
  assert.throws(() => pipelinesFor(caller(alice)).create({ name: 'via-plugin', steps: [step('plan', 'y-coder')] }),
    (err: unknown) => err instanceof PluginAutomationError && err.code === 'not_found');
  assert.equal(taskCount(), tasks);
  const run = pipelinesFor(caller(alice)).run(P.aliceX.id, { what: 'x' });
  assert.equal(run.steps.length, 2);
  // A job has no user: the project role does not bound it.
  const made = pipelinesFor(caller(null)).create({ name: 'job-y', steps: [step('plan', 'y-coder')] });
  assert.equal(made.stepCount, 1);
});

test('removed from X, Dave no longer sees its pipelines', async () => {
  memberships[dave.id] = [];
  handle.invalidate(dave.id);
  await withServer(async (call) => {
    assert.deepEqual(await listOf(call, 'dave'), []);
    assert.equal((await call('GET', `/api/pipelines/${P.aliceX.id}`, 'dave')).status, 404);
  });
});
