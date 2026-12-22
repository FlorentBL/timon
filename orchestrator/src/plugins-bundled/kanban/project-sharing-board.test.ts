/**
 * The shared board and notebook over HTTP (`docs/PROJECT-SHARING.md`): Alice a
 * contributor of X, Bob a manager of X who owns Y, Dave a reader of X, Chloe
 * outside. Z is Bob's too, and Alice only reads it.
 *
 * Each write asks the role on the card's project after `kanban:write`: a reader
 * sees a card and may not touch it, a contributor edits and starts work, only a
 * manager approves. A project out of reach answers 404, never its name.
 */
import '../../test-home.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
const { registerRoutes, CLOSED_TASK_STOP_DELAY_MS } = await import('./routes.js');
const { registerRoutes: registerTodoRoutes } = await import('./project-todo-routes.js');
const { registerAttachmentRoutes } = await import('./attachment-routes.js');
const { registerProjectMembershipSource } = await import('../../users/project-access.js');
const { createDaemonAuthMiddleware } = await import('../http/auth.js');

const KANBAN = ['kanban:read', 'kanban:write'];
const alice = createTestAccount(dbApi, { email: 'board-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'board-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const chloe = createTestAccount(dbApi, { email: 'board-chloe@test.local', name: 'Chloe', passwordHash: 'unused' });
const dave = createTestAccount(dbApi, { email: 'board-dave@test.local', name: 'Dave', passwordHash: 'unused' });
for (const account of [alice, bob, chloe, dave]) grantTestPermissions(dbApi, account.id, KANBAN);

createProject('x', { name: 'X' });
createProject('y', { name: 'Y' });
createProject('z', { name: 'Z' });
dbApi.setProjectOwner('y', bob.id);
dbApi.setProjectOwner('z', bob.id);
// An agent of Y: a card of X handed to it runs in Y.
mkdirSync(agentDir('y.coder'), { recursive: true });
writeFileSync(join(agentDir('y.coder'), 'config.json'), JSON.stringify({ cwd: process.env.TIMON_HOME, project: 'y' }));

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
  registerTodoRoutes(app);
  registerAttachmentRoutes(app);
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

function card(owner: string, project: string, title = `card ${project}`): string {
  const id = randomUUID();
  dbApi.createTask(id, title, 'helper', { ownerUserId: owner, project, type: 'research' });
  return id;
}
const C = {
  aliceX: card(alice.id, 'x', 'alice on x'),
  bobX: card(bob.id, 'x', 'bob on x'),
  bobY: card(bob.id, 'y', 'bob on y'),
};
const idea = (owner: string, project: string) => dbApi.insertProjectTodo({ text: `idea ${project}`, project, ownerUserId: owner }).id;
const I = { aliceX: idea(alice.id, 'x'), bobX: idea(bob.id, 'x'), bobY: idea(bob.id, 'y'), bobZ: idea(bob.id, 'z') };

const boardOf = async (call: Call, who: string) => {
  const res = await call('GET', '/api/tasks?full=1', who);
  assert.equal(res.status, 200, who);
  const ids = (res.json.tasks as { id: string }[]).map((t) => t.id).sort();
  // The task form's dependency picker reads the same cards, never one more.
  const deps = await call('GET', '/api/tasks?view=deps', who);
  assert.equal(deps.status, 200, who);
  assert.deepEqual((deps.json.tasks as { id: string }[]).map((t) => t.id).sort(), ids, `${who}: view=deps`);
  // So does the queue rail, for the cards still waiting or running.
  const open = (res.json.tasks as { id: string; status: string }[])
    .filter((t) => t.status === 'PENDING' || t.status === 'IN_PROGRESS').map((t) => t.id).sort();
  const queue = await call('GET', '/api/tasks?view=queue', who);
  assert.equal(queue.status, 200, who);
  assert.deepEqual((queue.json.tasks as { id: string }[]).map((t) => t.id).sort(), open, `${who}: view=queue`);
  return ids;
};
const notebookOf = async (call: Call, who: string) => {
  const res = await call('GET', '/api/project-todo?limit=100', who);
  assert.equal(res.status, 200, who);
  return (res.json.items as { id: number }[]).map((t) => t.id).sort((a, b) => a - b);
};

test('before the install goes members-only, Bob does not see nor edit Alice\'s card', async () => {
  await withServer(async (call) => {
    assert.deepEqual(await boardOf(call, 'bob'), [C.bobX, C.bobY].sort());
    assert.equal((await call('PUT', `/api/tasks/${C.aliceX}`, 'bob', { title: 'taken' })).status, 404);
  });
});

const memberships: Record<string, { project: string; role: 'reader' | 'contributor' | 'manager' }[]> = {
  [alice.id]: [{ project: 'x', role: 'contributor' }, { project: 'z', role: 'reader' }],
  [bob.id]: [{ project: 'x', role: 'manager' }],
  [dave.id]: [{ project: 'x', role: 'reader' }],
};
let handle: ReturnType<typeof registerProjectMembershipSource>;

test('an anonymous caller is refused by the real auth middleware', async () => {
  handle = registerProjectMembershipSource('acme-team', (userId) => memberships[userId] ?? []);
  const app = express();
  app.use(createDaemonAuthMiddleware({ token: 'daemon-secret-for-test', required: true }));
  app.use(express.json());
  registerRoutes(app);
  registerTodoRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const port = (server.address() as AddressInfo).port;
    for (const path of ['/api/tasks', '/api/tasks?view=deps', '/api/tasks?view=queue', `/api/tasks/${C.aliceX}`, '/api/project-todo']) {
      assert.equal((await fetch(`http://127.0.0.1:${port}${path}`)).status, 401, path);
    }
    const put = await fetch(`http://127.0.0.1:${port}/api/tasks/${C.aliceX}`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"title":"taken"}',
    });
    assert.equal(put.status, 401);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('the board of X is shared: Alice, Bob and Dave see its cards, Alice never Y, Chloe nothing', async () => {
  await withServer(async (call) => {
    assert.deepEqual(await boardOf(call, 'alice'), [C.aliceX, C.bobX].sort());
    assert.deepEqual(await boardOf(call, 'bob'), [C.aliceX, C.bobX, C.bobY].sort());
    assert.deepEqual(await boardOf(call, 'dave'), [C.aliceX, C.bobX].sort());
    assert.deepEqual(await boardOf(call, 'chloe'), []);
    assert.equal((await call('GET', `/api/tasks/${C.bobY}`, 'alice')).status, 404);
    assert.equal((await call('GET', `/api/tasks/${C.aliceX}`, 'chloe')).status, 404);
  });
});

test('Bob edits Alice\'s card of X; the card keeps its author', async () => {
  await withServer(async (call) => {
    const res = await call('PUT', `/api/tasks/${C.aliceX}`, 'bob', { title: 'reworded by bob' });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const row = dbApi.getTask(C.aliceX);
    assert.equal(row?.title, 'reworded by bob');
    assert.equal(row?.owner_user_id, alice.id);
  });
});

test('Dave, a reader of X, sees the cards and may not change, close, delete or file anything', async () => {
  await withServer(async (call) => {
    const before = dbApi.getTask(C.bobX);
    const refusals: Reply[] = [
      await call('PUT', `/api/tasks/${C.bobX}`, 'dave', { title: 'taken' }),
      await call('POST', '/api/tasks/close', 'dave', { id: C.bobX, outcome: 'failed', reason: 'no' }),
      await call('DELETE', `/api/tasks/${C.bobX}`, 'dave'),
      await call('POST', `/api/tasks/${C.bobX}/attachments`, 'dave', { name: 'a.txt', data: Buffer.from('x').toString('base64') }),
      await call('POST', '/api/tasks', 'dave', { title: 'mine', agent_name: 'helper', project: 'x', type: 'research' }),
    ];
    for (const res of refusals) {
      assert.equal(res.status, 403, JSON.stringify(res.json));
      assert.equal(res.json.code, 'project_role_denied');
    }
    assert.deepEqual(dbApi.getTask(C.bobX), before);
  });
});

test('Alice starts work on X but not on Y, whose name the refusal does not give', async () => {
  await withServer(async (call) => {
    const onX = await call('POST', '/api/tasks', 'alice', { title: 'new on x', agent_name: 'helper', project: 'x', type: 'research' });
    assert.equal(onX.status, 201, JSON.stringify(onX.json));
    const onY = await call('POST', '/api/tasks', 'alice', { title: 'new on y', agent_name: 'helper', project: 'y', type: 'research' });
    assert.equal(onY.status, 404);
    assert.equal(onY.json.code, 'project_not_found');
    // A typo lists the projects she may see, not Y nor Z's neighbours she cannot.
    const typo = await call('POST', '/api/tasks', 'alice', { title: 't', agent_name: 'helper', project: 'nope', type: 'research' });
    assert.equal(typo.status, 400);
    assert.match(String(typo.json.message ?? typo.json.error), /known: x \| z\)/);
  });
});

test('a card of X may not put an agent of Y to work for Alice; Bob, who also holds Y, may', async () => {
  await withServer(async (call) => {
    const viaX = await call('POST', '/api/tasks', 'alice', { title: 'drives y', agent_name: 'y.coder', project: 'x', type: 'research' });
    assert.equal(viaX.status, 404, JSON.stringify(viaX.json));
    assert.equal(viaX.json.code, 'project_not_found');
    assert.doesNotMatch(JSON.stringify(viaX.json), /"y"|\by\.coder\b/);
    const byBob = await call('POST', '/api/tasks', 'bob', { title: 'drives y', agent_name: 'y.coder', project: 'x', type: 'research' });
    assert.equal(byBob.status, 201, JSON.stringify(byBob.json));
    // Without a project of its own, the card is the agent's: refused the same way.
    const bare = await call('POST', '/api/tasks', 'alice', { title: 'bare', agent_name: 'y.coder', type: 'research' });
    assert.equal(bare.status, 404);
    // Promoting an idea of X makes the same card.
    const promoted = await call('POST', `/api/project-todo/${I.aliceX}/promote`, 'alice', { agent_name: 'y.coder' });
    assert.equal(promoted.status, 404, JSON.stringify(promoted.json));
    assert.equal(dbApi.getProjectTodo(I.aliceX)?.promoted_task_id ?? null, null);
  });
});

test('Alice may not hand a card of X to an agent of Y, by an edit or a retry; Bob may', async () => {
  await withServer(async (call) => {
    const open = card(alice.id, 'x', 'to hand over');
    const put = await call('PUT', `/api/tasks/${open}`, 'alice', { agent_name: 'y.coder' });
    assert.equal(put.status, 404, JSON.stringify(put.json));
    assert.equal(put.json.code, 'project_not_found');
    assert.equal(dbApi.getTask(open)?.agent_name, 'helper');

    const blocked = card(alice.id, 'x', 'blocked to hand over');
    dbApi.updateTaskStatus(blocked, 'BLOCKED', { blockedReason: 'waiting' });
    const retry = await call('POST', `/api/tasks/${blocked}/retry`, 'alice', { agent_name: 'y.coder' });
    assert.equal(retry.status, 404, JSON.stringify(retry.json));
    assert.equal(retry.json.code, 'project_not_found');
    assert.equal(dbApi.getTask(blocked)?.status, 'BLOCKED');
    assert.equal(dbApi.getTask(blocked)?.agent_name, 'helper');

    const byBob = await call('PUT', `/api/tasks/${open}`, 'bob', { agent_name: 'y.coder' });
    assert.equal(byBob.status, 200, JSON.stringify(byBob.json));
    assert.equal(dbApi.getTask(open)?.agent_name, 'y.coder');
  });
});

test('a card of X already on an agent of Y: Alice may edit its title, not start it again', async () => {
  await withServer(async (call) => {
    const id = randomUUID();
    dbApi.createTask(id, 'x on y', 'y.coder', { ownerUserId: bob.id, project: 'x', type: 'research' });
    dbApi.updateTaskStatus(id, 'BLOCKED', { blockedReason: 'waiting' });
    assert.equal((await call('PUT', `/api/tasks/${id}`, 'alice', { title: 'renamed' })).status, 200);
    assert.equal((await call('POST', `/api/tasks/${id}/retry`, 'alice', {})).status, 404);
    assert.equal((await call('PUT', `/api/tasks/${id}`, 'alice', { status: 'PENDING' })).status, 404);
    assert.equal(dbApi.getTask(id)?.status, 'BLOCKED');
  });
});

test('recording a merge is an approval: a contributor is refused, a manager passes the role', async () => {
  await withServer(async (call) => {
    const byAlice = await call('POST', `/api/tasks/${C.bobX}/mark-merged`, 'alice', { sha: 'abcdef1' });
    assert.equal(byAlice.status, 403);
    assert.equal(byAlice.json.code, 'project_role_denied');
    // Bob gets past the role and is stopped by the card itself (not a code task).
    const byBob = await call('POST', `/api/tasks/${C.bobX}/mark-merged`, 'bob', { sha: 'abcdef1' });
    assert.equal(byBob.status, 400);
    assert.equal(byBob.json.code, 'task_not_mergeable');
  });
});

test('the notebook of X is shared the same way; Y stays out of Alice\'s sight', async () => {
  await withServer(async (call) => {
    assert.deepEqual(await notebookOf(call, 'alice'), [I.aliceX, I.bobX, I.bobZ].sort((a, b) => a - b));
    assert.deepEqual(await notebookOf(call, 'chloe'), []);
    assert.deepEqual(await notebookOf(call, 'dave'), [I.aliceX, I.bobX].sort((a, b) => a - b));
  });
});

test('ideas: Bob edits Alice\'s idea of X, Dave may not, Alice may not move one to Y nor file one there', async () => {
  await withServer(async (call) => {
    const byBob = await call('PATCH', `/api/project-todo/${I.aliceX}`, 'bob', { text: 'sharpened by bob' });
    assert.equal(byBob.status, 200, JSON.stringify(byBob.json));
    assert.equal(dbApi.getProjectTodo(I.aliceX)?.owner_user_id, alice.id);

    for (const res of [
      await call('PATCH', `/api/project-todo/${I.aliceX}`, 'dave', { text: 'taken' }),
      await call('DELETE', `/api/project-todo/${I.bobX}`, 'dave'),
      await call('POST', '/api/project-todo', 'dave', { text: 'mine', project: 'x' }),
      await call('POST', `/api/project-todo/${I.bobX}/promote`, 'dave', { agent_name: 'helper' }),
    ]) {
      assert.equal(res.status, 403, JSON.stringify(res.json));
      assert.equal(res.json.code, 'project_role_denied');
    }
    assert.equal(dbApi.getProjectTodo(I.aliceX)?.text, 'sharpened by bob');

    assert.equal((await call('PATCH', `/api/project-todo/${I.aliceX}`, 'alice', { project: 'y' })).status, 404);
    assert.equal(dbApi.getProjectTodo(I.aliceX)?.project, 'x');
    assert.equal((await call('POST', '/api/project-todo', 'alice', { text: 'on y', project: 'y' })).status, 404);
    assert.equal((await call('POST', '/api/project-todo', 'alice', { text: 'on x', project: 'x' })).status, 201);
  });
});

test('linking a card to an idea is an edit of the idea: Alice may not link Z\'s idea she only reads', async () => {
  await withServer(async (call) => {
    const res = await call('POST', '/api/tasks', 'alice', { title: 'closes z', agent_name: 'helper', project: 'x', type: 'research', todo_id: I.bobZ });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.json.code, 'project_role_denied');
    const unseen = await call('POST', '/api/tasks', 'alice', { title: 'closes y', agent_name: 'helper', project: 'x', type: 'research', todo_id: I.bobY });
    assert.equal(unseen.status, 400);
    assert.equal(unseen.json.code, 'todo_link_not_found');
    const ok = await call('POST', '/api/tasks', 'bob', { title: 'closes x', agent_name: 'helper', project: 'x', type: 'research', todo_id: I.bobX });
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
  });
});

test('promoting an idea of X into Y is refused: the task would start on Y', async () => {
  await withServer(async (call) => {
    const res = await call('POST', `/api/project-todo/${I.aliceX}/promote`, 'alice', { agent_name: 'helper', project: 'y' });
    assert.equal(res.status, 404);
    assert.equal(dbApi.getProjectTodo(I.aliceX)?.status, 'open');
  });
});

test('a deferred stop respects loss of access to the closed card', async () => {
  const taskId = card(alice.id, 'x');
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'helper', 'Shared task');
  dbApi.assignTaskMission(taskId, missionId);
  const previous = memberships[bob.id]!;
  try {
    await withServer(async (call) => {
      const res = await call('POST', '/api/tasks/close', 'bob', { id: taskId, outcome: 'failed', reason: 'Waiting' });
      assert.equal(res.status, 200, JSON.stringify(res.json));
      memberships[bob.id] = [];
      handle.invalidate(bob.id);
      assert.equal((await call('GET', `/api/tasks/${taskId}`, 'bob')).status, 404);
      await new Promise((resolve) => setTimeout(resolve, CLOSED_TASK_STOP_DELAY_MS + 100));
      assert.equal(dbApi.getTask(taskId)?.status, 'BLOCKED');
      assert.equal(dbApi.getMission(missionId)?.status, 'running');
    });
  } finally {
    memberships[bob.id] = previous;
    handle.invalidate(bob.id);
  }
});

test('removed from X, Bob loses its cards and ideas, his own included; Y stays his', async () => {
  memberships[bob.id] = [];
  handle.invalidate(bob.id);
  await withServer(async (call) => {
    assert.deepEqual(await boardOf(call, 'bob'), [C.bobY]);
    assert.equal((await call('PUT', `/api/tasks/${C.bobX}`, 'bob', { title: 'still mine?' })).status, 404);
    assert.equal((await call('PATCH', `/api/project-todo/${I.bobX}`, 'bob', { text: 'still mine?' })).status, 404);
    assert.equal((await call('PUT', `/api/tasks/${C.bobY}`, 'bob', { title: 'y is mine' })).status, 200);
    // X keeps what he did there.
    assert.ok((await boardOf(call, 'alice')).includes(C.bobX));
  });
});
