/**
 * The Kanban board and the TO DO notebook shared by project (`docs/PROJECT-SHARING.md`):
 * Alice and Bob on X, Bob alone on Y, Chloe outside, Dave a reader of X who
 * also holds `tasks:read:all` and `project_todo:read:all`.
 *
 * Read at the database layer, where every route, the plugin façades and the
 * stream take their rows from: once the install is members-only, a row of a
 * registered project follows the project, whoever owns it; a row with no
 * project keeps the owner rule.
 */
import '../test-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

await import('../../tests/helpers/paid-license.js');
const { createTestAccount, grantTestPermissions } = await import('../../tests/helpers/accounts.js');
const { dbApi, setTaskProjectResolver } = await import('../db.js');
const { createProject } = await import('../projects.js');
const { registerProjectMembershipSource } = await import('./project-access.js');
type DbViewer = import('../db.js').DbViewer;

const root = createTestAccount(dbApi, { email: 'rows-root@test.local', name: 'Root', passwordHash: 'unused', isSuperadmin: true });
const alice = createTestAccount(dbApi, { email: 'rows-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'rows-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const chloe = createTestAccount(dbApi, { email: 'rows-chloe@test.local', name: 'Chloe', passwordHash: 'unused' });
const dave = createTestAccount(dbApi, { email: 'rows-dave@test.local', name: 'Dave', passwordHash: 'unused' });
const READ_ALL = ['tasks:read:all', 'project_todo:read:all'];
grantTestPermissions(dbApi, dave.id, READ_ALL);

createProject('x', { name: 'X' });
createProject('y', { name: 'Y' });
dbApi.setProjectOwner('y', bob.id);

// A task with no `project` of its own takes its agent's: `y.coder` works on Y.
setTaskProjectResolver((project, agent) => project || (agent === 'y.coder' ? 'y' : null));

function task(id: string, owner: string, project: string | null, agent = 'helper'): string {
  dbApi.createTask(id, `card ${id}`, agent, { ownerUserId: owner, project });
  return id;
}
const T = {
  aliceX: task('t-alice-x', alice.id, 'x'),
  bobX: task('t-bob-x', bob.id, 'x'),
  bobY: task('t-bob-y', bob.id, 'y'),
  bobYByAgent: task('t-bob-y-agent', bob.id, null, 'y.coder'),
  aliceNone: task('t-alice-none', alice.id, null),
  chloeNone: task('t-chloe-none', chloe.id, null),
  // A slug nobody registered is no project: the owner rule keeps it private.
  chloeGhost: task('t-chloe-ghost', chloe.id, 'ghost'),
};

function idea(text: string, owner: string, project: string | null): number {
  return dbApi.insertProjectTodo({ text, project, ownerUserId: owner }).id;
}
const I = {
  aliceX: idea('alice x', alice.id, 'x'),
  bobX: idea('bob x', bob.id, 'x'),
  bobY: idea('bob y', bob.id, 'y'),
  aliceNone: idea('alice private', alice.id, null),
  chloeNone: idea('chloe private', chloe.id, null),
};

const viewers: Record<string, DbViewer> = {
  alice: { id: alice.id, isSuperadmin: false },
  bob: { id: bob.id, isSuperadmin: false },
  chloe: { id: chloe.id, isSuperadmin: false },
  dave: { id: dave.id, isSuperadmin: false, permissions: READ_ALL },
  root: { id: root.id, isSuperadmin: true },
};

const ALL_TASKS = Object.values(T).sort();
const ALL_IDEAS = Object.values(I).sort((a, b) => a - b);

function tasksOf(who: string): string[] {
  const listed = dbApi.listTasks(undefined, viewers[who]).map((t) => t.id).sort();
  // The single read and the list keep one rule.
  const single = ALL_TASKS.filter((id) => dbApi.getTask(id, viewers[who]) !== undefined);
  assert.deepEqual(single, listed, `${who}: getTask and listTasks disagree`);
  const pending = dbApi.listTasks('PENDING', viewers[who]).map((t) => t.id).sort();
  assert.deepEqual(pending, listed, `${who}: the status filter changes the scope`);
  return listed;
}

function ideasOf(who: string): number[] {
  const listed = dbApi.listProjectTodo({ viewer: viewers[who], limit: 100 }).map((t) => t.id).sort((a, b) => a - b);
  const single = ALL_IDEAS.filter((id) => dbApi.getProjectTodo(id, viewers[who]) !== undefined);
  assert.deepEqual(single, listed, `${who}: getProjectTodo and listProjectTodo disagree`);
  assert.equal(dbApi.countOpenProjectTodo(viewers[who]), listed.length, `${who}: the count differs from the list`);
  return listed;
}

test('before the install goes members-only, each account sees its own rows, as before', () => {
  assert.deepEqual(tasksOf('alice'), [T.aliceNone, T.aliceX].sort());
  assert.deepEqual(tasksOf('bob'), [T.bobX, T.bobY, T.bobYByAgent].sort());
  assert.deepEqual(tasksOf('chloe'), [T.chloeGhost, T.chloeNone].sort());
  assert.deepEqual(tasksOf('dave'), ALL_TASKS);
  assert.deepEqual(ideasOf('alice'), [I.aliceX, I.aliceNone].sort((a, b) => a - b));
  assert.deepEqual(ideasOf('dave'), ALL_IDEAS);
});

const memberships: Record<string, { project: string; role: 'reader' | 'contributor' | 'manager' }[]> = {
  [alice.id]: [{ project: 'x', role: 'contributor' }],
  [bob.id]: [{ project: 'x', role: 'manager' }],
  [dave.id]: [{ project: 'x', role: 'reader' }],
};
let handle: ReturnType<typeof registerProjectMembershipSource>;

test('members of X share its board; Y stays out of reach of Alice', () => {
  handle = registerProjectMembershipSource('acme-team', (userId) => memberships[userId] ?? []);
  assert.deepEqual(tasksOf('alice'), [T.aliceNone, T.aliceX, T.bobX].sort());
  assert.deepEqual(tasksOf('bob'), [T.aliceX, T.bobX, T.bobY, T.bobYByAgent].sort());
});

test('Chloe, a member of nothing, keeps only her private rows', () => {
  assert.deepEqual(tasksOf('chloe'), [T.chloeGhost, T.chloeNone].sort());
  assert.deepEqual(ideasOf('chloe'), [I.chloeNone]);
});

test('a read-all right is bounded by the projects: Dave reads X and the rows with no project, never Y', () => {
  assert.deepEqual(tasksOf('dave'), [T.aliceNone, T.aliceX, T.bobX, T.chloeGhost, T.chloeNone].sort());
  assert.deepEqual(ideasOf('dave'), [I.aliceX, I.bobX, I.aliceNone, I.chloeNone].sort((a, b) => a - b));
});

test('a task with no project of its own follows its agent\'s project', () => {
  assert.equal(dbApi.getTask(T.bobYByAgent, viewers.alice), undefined);
  assert.ok(dbApi.getTask(T.bobYByAgent, viewers.bob));
});

test('the TO DO notebook follows the same rule, private ideas included', () => {
  assert.deepEqual(ideasOf('alice'), [I.aliceX, I.bobX, I.aliceNone].sort((a, b) => a - b));
  assert.deepEqual(ideasOf('bob'), [I.aliceX, I.bobX, I.bobY].sort((a, b) => a - b));
  // The project filter of the notebook cannot open Y either.
  assert.deepEqual(dbApi.listProjectTodo({ viewer: viewers.alice, project: 'y' }), []);
});

test('the operator and a superadmin still read every row', () => {
  assert.deepEqual(tasksOf('root'), ALL_TASKS);
  assert.deepEqual(dbApi.listTasks(undefined, null).map((t) => t.id).sort(), ALL_TASKS);
  assert.deepEqual(ideasOf('root'), ALL_IDEAS);
});

test('removed from X, Bob loses X, his own cards included; Y stays; X keeps his contributions', () => {
  memberships[bob.id] = [];
  handle.invalidate(bob.id);
  assert.deepEqual(tasksOf('bob'), [T.bobY, T.bobYByAgent].sort());
  assert.deepEqual(ideasOf('bob'), [I.bobY]);
  assert.deepEqual(tasksOf('alice'), [T.aliceNone, T.aliceX, T.bobX].sort());
  assert.equal(dbApi.getTask(T.bobX)?.owner_user_id, bob.id, 'the card keeps its author');
});

test('a source that goes away leaves the owners of a project, not its former members', () => {
  handle.release();
  assert.deepEqual(tasksOf('alice'), [T.aliceNone]);
  assert.deepEqual(tasksOf('bob'), [T.bobY, T.bobYByAgent].sort());
});
