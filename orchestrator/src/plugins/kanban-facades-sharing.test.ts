/**
 * `ctx.kanban` tasks and ideas under project sharing (`docs/PROJECT-SHARING.md`),
 * for the user of a request: Alice a contributor of X, Bob a manager of X who
 * owns Y, Dave a reader of X, Chloe outside. The façades apply the roles the
 * HTTP routes apply; a plugin job acts for no account and stays unbounded.
 */
import '../test-home.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

await import('../../tests/helpers/paid-license.js');
await import('../../tests/helpers/claude-provider.js');
const { createTestAccount, grantTestPermissions } = await import('../../tests/helpers/accounts.js');
const { dbApi } = await import('../db.js');
const { agentDir } = await import('../paths.js');
const { createProject } = await import('../projects.js');
const { registerProjectMembershipSource } = await import('../users/project-access.js');
const { installTaskProjectResolver } = await import('../plugins-bundled/kanban/project-fence.js');
const { tasksFor, PluginTaskError } = await import('./tasks-facade.js');
const { todosFor, TodoLinkError } = await import('../plugins-bundled/kanban/todo-api.js');

const KANBAN = ['kanban:read', 'kanban:write'];
const alice = createTestAccount(dbApi, { email: 'facade-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'facade-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const chloe = createTestAccount(dbApi, { email: 'facade-chloe@test.local', name: 'Chloe', passwordHash: 'unused' });
const dave = createTestAccount(dbApi, { email: 'facade-dave@test.local', name: 'Dave', passwordHash: 'unused' });
for (const account of [alice, bob, chloe, dave]) grantTestPermissions(dbApi, account.id, KANBAN);

createProject('x', { name: 'X' });
createProject('y', { name: 'Y' });
createProject('z', { name: 'Z' });
dbApi.setProjectOwner('y', bob.id);
dbApi.setProjectOwner('z', bob.id);

function agent(name: string, project: string): void {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify({ cwd: process.env.TIMON_HOME, project }));
}
agent('x-helper', 'x');
agent('y-helper', 'y');
installTaskProjectResolver();

function card(owner: string, project: string): string {
  const id = randomUUID();
  dbApi.createTask(id, `card ${project}`, `${project}-helper`, { ownerUserId: owner, project, type: 'research' });
  return id;
}
const C = { aliceX: card(alice.id, 'x'), bobX: card(bob.id, 'x'), bobY: card(bob.id, 'y') };
const idea = (owner: string, project: string) => dbApi.insertProjectTodo({ text: `idea ${project}`, project, ownerUserId: owner }).id;
const I = {
  aliceX: idea(alice.id, 'x'), aliceZ: idea(alice.id, 'z'), bobX: idea(bob.id, 'x'), bobY: idea(bob.id, 'y'), daveX: idea(dave.id, 'x'),
};

type Account = typeof alice;
const viewerOf = (who: Account) => ({ id: who.id, isSuperadmin: false, permissions: KANBAN });
const tasks = (who: Account | null) => tasksFor({
  pluginId: 'acme-board',
  viewer: who ? viewerOf(who) : { id: 'plugin:acme-board', isSuperadmin: false },
  ownerUserId: who ? who.id : 'plugin:acme-board',
  // The spawn approval of an unattended job is a gate of its own (`plugin-policy`), not the subject here.
  job: who === null, unattended: false, superadmin: false, projects: [],
});
const todos = (who: Account | null) => todosFor({
  viewer: who ? viewerOf(who) : { id: 'plugin:acme-board', isSuperadmin: false },
  ownerUserId: who ? who.id : 'plugin:acme-board',
  pluginId: 'acme-board',
});
const taskErr = (code: string) => (err: unknown) => err instanceof PluginTaskError && err.code === code;
const todoErr = (code: string) => (err: unknown) => err instanceof TodoLinkError && err.code === code;

const memberships: Record<string, { project: string; role: 'reader' | 'contributor' | 'manager' }[]> = {
  [alice.id]: [{ project: 'x', role: 'contributor' }, { project: 'z', role: 'reader' }],
  [bob.id]: [{ project: 'x', role: 'manager' }],
  [dave.id]: [{ project: 'x', role: 'reader' }],
};

test('before the install goes members-only, Bob\'s façade neither sees nor writes Alice\'s card', () => {
  assert.equal(tasks(bob).get(C.aliceX), undefined);
  assert.equal(todos(bob).get(I.aliceX), undefined);
});

let source: ReturnType<typeof registerProjectMembershipSource> | undefined;

test('once shared, the façades list the board and notebook of X to its members, never Y, nothing to Chloe', () => {
  source = registerProjectMembershipSource('acme-team', (userId) => memberships[userId] ?? []);
  const ids = (rows: { id: string | number }[]) => rows.map((r) => String(r.id)).sort();
  assert.deepEqual(ids(tasks(alice).list()), [C.aliceX, C.bobX].sort());
  assert.deepEqual(ids(tasks(dave).list()), [C.aliceX, C.bobX].sort());
  assert.deepEqual(ids(tasks(bob).list()), [C.aliceX, C.bobX, C.bobY].sort());
  assert.deepEqual(tasks(chloe).list(), []);
  assert.equal(tasks(alice).get(C.bobY), undefined);
  assert.deepEqual(ids(todos(alice).list({ limit: 200 })), [I.aliceX, I.aliceZ, I.bobX, I.daveX].map(String).sort());
  assert.equal(todos(alice).get(I.bobY), undefined);
  assert.deepEqual(todos(chloe).list({ limit: 200 }), []);
});

test('Bob edits Alice\'s card and idea of X through the façade; both keep their author', () => {
  tasks(bob).update(C.aliceX, { title: 'reworded by bob' });
  assert.equal(dbApi.getTask(C.aliceX)?.title, 'reworded by bob');
  assert.equal(dbApi.getTask(C.aliceX)?.owner_user_id, alice.id);
  todos(bob).update(I.aliceX, { text: 'idea reworded by bob' });
  assert.equal(dbApi.getProjectTodo(I.aliceX)?.text, 'idea reworded by bob');
  assert.equal(dbApi.getProjectTodo(I.aliceX)?.owner_user_id, alice.id);
});

test('Dave, a reader of X, reads and may write nothing, his own idea included', () => {
  assert.ok(tasks(dave).get(C.aliceX));
  assert.throws(() => tasks(dave).update(C.aliceX, { title: 'taken' }), taskErr('forbidden'));
  assert.throws(() => tasks(dave).block(C.bobX, 'no'), taskErr('forbidden'));
  assert.throws(() => tasks(dave).delete(C.aliceX), taskErr('forbidden'));
  assert.throws(() => tasks(dave).create({ title: 'new', agent: 'x-helper', type: 'research' }), taskErr('forbidden'));
  assert.throws(() => todos(dave).update(I.bobX, { text: 'taken' }), todoErr('forbidden'));
  assert.throws(() => todos(dave).close(I.daveX), todoErr('forbidden'));
  assert.throws(() => todos(dave).create({ text: 'more', project: 'x' }), todoErr('forbidden'));
  assert.equal(dbApi.getTask(C.aliceX)?.title, 'reworded by bob');
});

test('Alice may not reach Y through the façade: not found, never forbidden', () => {
  assert.throws(() => tasks(alice).create({ title: 'on y', agent: 'y-helper', type: 'research' }), taskErr('not_found'));
  assert.throws(() => tasks(alice).update(C.bobY, { title: 'taken' }), taskErr('not_found'));
  assert.throws(() => todos(alice).create({ text: 'on y', project: 'y' }), todoErr('not_found'));
  assert.throws(() => todos(alice).update(I.aliceX, { project: 'y' }), todoErr('not_found'));
  assert.equal(dbApi.getProjectTodo(I.aliceX)?.project, 'x');
});

test('a card of X may not put an agent of Y to work for Alice, at creation or by reassignment; Bob may', () => {
  assert.throws(() => tasks(alice).create({ title: 'drives y', agent: 'y-helper', project: 'x', type: 'research' }), taskErr('not_found'));
  const mine = tasks(alice).create({ title: 'to hand over', agent: 'x-helper', project: 'x', type: 'research' });
  assert.throws(() => tasks(alice).update(mine.id, { agent: 'y-helper' }), taskErr('not_found'));
  assert.equal(dbApi.getTask(mine.id)?.agent_name, 'x-helper');
  // A card of X already on Y's agent: Alice may not send it back to the queue.
  const onY = randomUUID();
  dbApi.createTask(onY, 'x on y', 'y-helper', { ownerUserId: bob.id, project: 'x', type: 'research' });
  dbApi.updateTaskStatus(onY, 'BLOCKED', { blockedReason: 'waiting' });
  assert.throws(() => tasks(alice).update(onY, { status: 'PENDING' }), taskErr('not_found'));
  assert.equal(dbApi.getTask(onY)?.status, 'BLOCKED');
  assert.ok(tasks(bob).create({ title: 'drives y', agent: 'y-helper', project: 'x', type: 'research' }).id);
  tasks(bob).update(mine.id, { agent: 'y-helper' });
  assert.equal(dbApi.getTask(mine.id)?.agent_name, 'y-helper');
});

test('recording a merge is an approval: Alice, a contributor, is refused', () => {
  assert.throws(() => tasks(alice).done(C.bobX, { comment: 'merged', mergedSha: 'a'.repeat(40) }), taskErr('forbidden'));
  assert.equal(dbApi.getTask(C.bobX)?.status, 'PENDING');
});

test('a card linked to an idea asks the edit role on the idea\'s project, not only on the card\'s', () => {
  const made = tasks(alice).create({ title: 'after idea', agent: 'x-helper', type: 'research', todoId: I.aliceX });
  assert.equal(dbApi.getTask(made.id)?.todo_id, I.aliceX);
  // Alice may start work on X, and only reads Z, where her own idea sits.
  const before = dbApi.listTasks().length;
  assert.throws(() => tasks(alice).create({ title: 'after z idea', agent: 'x-helper', type: 'research', todoId: I.aliceZ }), taskErr('forbidden'));
  assert.equal(dbApi.listTasks().length, before);
});

test('a chained delete stops at a card the user only reads', () => {
  // A verification chain rooted on Y, Bob's project, with a follow-up on X.
  const root = card(bob.id, 'y');
  const followUp = card(bob.id, 'x');
  dbApi.setTaskVerificationMeta(followUp, 2, root);
  memberships[bob.id] = [{ project: 'x', role: 'reader' }];
  reload();
  assert.throws(() => tasks(bob).delete(root, { chain: true }), taskErr('forbidden'));
  assert.ok(dbApi.getTask(root));
  assert.ok(dbApi.getTask(followUp));
  memberships[bob.id] = [{ project: 'x', role: 'manager' }];
  reload();
  assert.deepEqual(tasks(bob).delete(root, { chain: true }).deleted.sort(), [root, followUp].sort());
});

test('a plugin job acts for no account: the project roles do not bound it', () => {
  assert.ok(tasks(null).create({ title: 'job on y', agent: 'y-helper', type: 'research' }).id);
  assert.equal(todos(null).create({ text: 'job idea on y', project: 'y' }).item.project, 'y');
});

test('removed from X, Alice loses its cards and ideas through the façade, her own included', () => {
  memberships[alice.id] = [];
  reload();
  assert.equal(tasks(alice).get(C.aliceX), undefined);
  assert.equal(todos(alice).get(I.aliceX), undefined);
  assert.throws(() => tasks(alice).update(C.aliceX, { title: 'mine' }), taskErr('not_found'));
});

function reload(): void {
  source?.invalidate();
}
