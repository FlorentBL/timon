/**
 * Notifications bounded by project sharing (TODO #1368): a notification is an
 * event about a task or a mission, delivered to its owner. Once the install is
 * members-only it reaches nobody who may not see that task's or mission's
 * project: not a `notifications:read:all` reader outside it, not its own owner
 * after a removal, in the centre, in the counters or on its devices.
 */
import '../test-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

await import('../../tests/helpers/paid-license.js');
const { createTestAccount, grantTestPermissions } = await import('../../tests/helpers/accounts.js');
const { dbApi, setMissionProjectResolver, setTaskProjectResolver } = await import('../db.js');
const { createProject } = await import('../projects.js');
const { registerProjectMembershipSource } = await import('./project-access.js');
const { createNotification, registerPushSink } = await import('../notifications.js');
type DbViewer = import('../db.js').DbViewer;

const alice = createTestAccount(dbApi, { email: 'nt-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'nt-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const dave = createTestAccount(dbApi, { email: 'nt-dave@test.local', name: 'Dave', passwordHash: 'unused' });
grantTestPermissions(dbApi, dave.id, ['notifications:read:all']);

createProject('x', { name: 'X' });
createProject('y', { name: 'Y' });
dbApi.setProjectOwner('y', bob.id);
const projectOfAgent = (agent: string) => (agent === 'x.dev' ? 'x' : agent === 'y.dev' ? 'y' : null);
setTaskProjectResolver((project, agent) => project || projectOfAgent(agent));
setMissionProjectResolver((taskProject, _cwd, agent) => taskProject?.trim() || projectOfAgent(agent));

dbApi.createTask('nt-task-y', 'card of y', 'y.dev', { ownerUserId: bob.id });
dbApi.createTask('nt-task-x', 'card of x', 'x.dev', { ownerUserId: alice.id });
dbApi.createMission('nt-mission-x', 'x.dev', 'bob on x', undefined, bob.id);

function note(id: string, owner: string, about: { taskId?: string; missionId?: string } = {}): string {
  dbApi.createNotification({ id, type: 'report', title: `note ${id}`, ownerUserId: owner, ...about });
  return id;
}
const N = {
  bobY: note('n-bob-y', bob.id, { taskId: 'nt-task-y' }),
  bobX: note('n-bob-x', bob.id, { missionId: 'nt-mission-x' }),
  aliceX: note('n-alice-x', alice.id, { taskId: 'nt-task-x' }),
  alicePlain: note('n-alice-plain', alice.id),
};
const ALL = Object.values(N).sort();

const viewers: Record<string, DbViewer> = {
  alice: { id: alice.id, isSuperadmin: false },
  bob: { id: bob.id, isSuperadmin: false },
  dave: { id: dave.id, isSuperadmin: false, permissions: ['notifications:read:all'] },
};

function notesOf(who: string): string[] {
  const viewer = viewers[who];
  const listed = dbApi.listNotifications({ viewer, archived: true, limit: 100 }).map((n) => n.id).sort();
  assert.deepEqual(ALL.filter((id) => dbApi.getNotification(id, viewer)), listed, `${who}: the single read differs`);
  assert.deepEqual(dbApi.listActiveNotifications(undefined, viewer).map((n) => n.id).sort(), listed, `${who}: the active list differs`);
  assert.equal(dbApi.countActiveNotifications(viewer), listed.length, `${who}: the counter differs`);
  assert.equal(dbApi.countActiveByType(viewer).report, listed.length, `${who}: the per-type counter differs`);
  assert.deepEqual(
    dbApi.countActiveNotificationsSummary(viewer),
    { counts: dbApi.countActiveByType(viewer), total: dbApi.countActiveNotifications(viewer) },
    `${who}: the summary differs`,
  );
  return listed;
}

const memberships: Record<string, { project: string; role: 'reader' | 'contributor' | 'manager' }[]> = {
  [alice.id]: [{ project: 'x', role: 'contributor' }],
  [bob.id]: [{ project: 'x', role: 'contributor' }],
  [dave.id]: [{ project: 'x', role: 'reader' }],
};
let handle: ReturnType<typeof registerProjectMembershipSource>;

test('before the install goes members-only, each owner and the read-all reader as before', () => {
  assert.deepEqual(notesOf('bob'), [N.bobX, N.bobY].sort());
  assert.deepEqual(notesOf('dave'), ALL);
});

test('notifications:read:all is bounded by the projects: Dave reads X\'s and the plain ones, never Y\'s', () => {
  handle = registerProjectMembershipSource('acme-team', (userId) => memberships[userId] ?? []);
  assert.deepEqual(notesOf('dave'), [N.aliceX, N.alicePlain, N.bobX].sort());
  assert.deepEqual(notesOf('alice'), [N.aliceX, N.alicePlain].sort(), 'an owner still reads only her own');
});

test('removed from X, Bob\'s notification about his mission of X leaves his centre; Y\'s stays', () => {
  memberships[bob.id] = [];
  handle.invalidate(bob.id);
  assert.deepEqual(notesOf('bob'), [N.bobY]);
  assert.equal(dbApi.getNotification(N.bobX)?.owner_user_id, bob.id, 'the row stays');
});

test('a notification its owner may no longer read is not pushed to the owner\'s devices', async () => {
  const pushed: string[] = [];
  const off = registerPushSink({
    notify: async (row) => { pushed.push(row.id); return { configured: true, targeted: 1, delivered: 1, failed: 0, gone: 0, skipped: 0 }; },
    closeFor: async () => {},
    closeForAnchor: async () => {},
  });
  try {
    const outOfReach = createNotification({ type: 'report', title: 'about x', missionId: 'nt-mission-x', ownerUserId: bob.id });
    const onY = createNotification({ type: 'report', title: 'about y', taskId: 'nt-task-y', ownerUserId: bob.id });
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(outOfReach && onY, 'the notifications module creates them');
    assert.deepEqual(pushed, [onY.id], 'only the one about Y went out');
  } finally { off(); }
});
