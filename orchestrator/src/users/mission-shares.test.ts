/**
 * Read-only conversation shares, on the scenario of the Pro audit: Alice and
 * Bob work on X, Bob alone on Y, Chloe outside the team. Reading a shared
 * conversation never gives its control, and a share ends with the reader's
 * access to the project, with its withdrawal, or with a change of owner.
 *
 * The tests run in order: the install starts open, then a membership source
 * switches it to members-only.
 */
import '../test-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DbViewer } from '../db.js';

await import('../../tests/helpers/paid-license.js');
const { createTestAccount, grantTestPermissions } = await import('../../tests/helpers/accounts.js');
const { dbApi } = await import('../db.js');
const { registerProjectMembershipSource } = await import('./project-access.js');
const {
  missionAccess, readMission, shareRefusal, sharedMissionsFor, withdrawMissionShare, onMissionShareWithdrawn, missionProjectOf,
} = await import('./mission-shares.js');
const { purgeMissionRows } = await import('../mission-purge.js');

const root = createTestAccount(dbApi, { email: 'ms-root@test.local', name: 'Root', passwordHash: 'unused', isSuperadmin: true });
const alice = createTestAccount(dbApi, { email: 'ms-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'ms-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const chloe = createTestAccount(dbApi, { email: 'ms-chloe@test.local', name: 'Chloe', passwordHash: 'unused' });
const auditor = createTestAccount(dbApi, { email: 'ms-auditor@test.local', name: 'Auditor', passwordHash: 'unused' });
grantTestPermissions(dbApi, auditor.id, ['missions:read:all']);

dbApi.upsertProject('x', {});
dbApi.upsertProject('y', {});
dbApi.setProjectOwner('y', bob.id);

const session = (account: { id: string }): DbViewer => ({ id: account.id, isSuperadmin: false, permissions: dbApi.listPermissionsForUser(account.id) });

/** A mission of `owner` running a task of `project`. */
function missionOn(id: string, owner: { id: string }, project: string | null): string {
  dbApi.createMission(id, 'ms-agent', `brief ${id}`, undefined, owner.id);
  if (project) {
    dbApi.createTask(`task-${id}`, `card ${id}`, 'ms-agent', { project, ownerUserId: owner.id });
    dbApi.setMissionLineage(id, { taskId: `task-${id}` });
  }
  return id;
}

const aliceOnX = missionOn('alice-x', alice, 'x');
const bobOnY = missionOn('bob-y', bob, 'y');
const aliceFree = missionOn('alice-free', alice, null);

test('a mission is its owner\'s: nobody else reads it without a share', () => {
  assert.equal(missionAccess(aliceOnX, session(alice))?.access, 'control');
  assert.equal(readMission(aliceOnX, session(bob)), undefined);
  assert.equal(readMission(aliceOnX, session(chloe)), undefined);
  assert.equal(missionProjectOf(dbApi.getMission(aliceOnX)!), 'x');
  assert.equal(missionProjectOf(dbApi.getMission(aliceFree)!), null);
});

test(':read:all and a superadmin keep reading every mission, as control', () => {
  assert.equal(missionAccess(aliceOnX, session(auditor))?.access, 'control');
  assert.equal(missionAccess(aliceOnX, { id: root.id, isSuperadmin: true })?.access, 'control');
  assert.equal(missionAccess(aliceOnX, null)?.access, 'control');
});

test('a share gives the reading of that mission alone, never its control', () => {
  assert.equal(shareRefusal(dbApi.getMission(aliceOnX)!, bob.id), null);
  assert.equal(dbApi.addMissionShare(aliceOnX, bob.id, alice.id), true);
  assert.equal(dbApi.addMissionShare(aliceOnX, bob.id, alice.id), false, 'sharing again keeps the first grant');
  assert.equal(missionAccess(aliceOnX, session(bob))?.access, 'read');
  // The control gate of every mutation is untouched.
  assert.equal(dbApi.getMission(aliceOnX, session(bob)), undefined);
  // Her other conversation stays closed, so does Chloe.
  assert.equal(readMission(aliceFree, session(bob)), undefined);
  assert.equal(readMission(aliceOnX, session(chloe)), undefined);
  assert.deepEqual(sharedMissionsFor(bob.id).map((s) => s.mission.id), [aliceOnX]);
  assert.deepEqual(sharedMissionsFor(chloe.id), []);
});

test('a share is refused to the owner, an unknown or inactive account, and one that already reads everything', () => {
  const m = dbApi.getMission(aliceOnX)!;
  assert.equal(shareRefusal(m, alice.id), 'share_self');
  assert.equal(shareRefusal(m, 'nobody'), 'share_account_unknown');
  assert.equal(shareRefusal(m, root.id), 'share_reader_sees_all');
  assert.equal(shareRefusal(m, auditor.id), 'share_reader_sees_all');
  const gone = createTestAccount(dbApi, { email: 'ms-gone@test.local', name: 'Gone', passwordHash: 'unused' });
  dbApi.setUserStatus(gone.id, 'disabled');
  assert.equal(shareRefusal(m, gone.id), 'share_account_inactive');
});

test('a disabled reader loses the share, and gets it back with the account', () => {
  dbApi.setUserStatus(bob.id, 'disabled');
  assert.equal(readMission(aliceOnX, session(bob)), undefined);
  dbApi.setUserStatus(bob.id, 'active');
  assert.equal(missionAccess(aliceOnX, session(bob))?.access, 'read');
});

test('a share lapses when the mission changes hands', () => {
  dbApi.addMissionShare(aliceFree, bob.id, alice.id);
  assert.equal(missionAccess(aliceFree, session(bob))?.access, 'read');
  dbApi.setMissionOwner(aliceFree, chloe.id);
  assert.equal(readMission(aliceFree, session(bob)), undefined);
  dbApi.setMissionOwner(aliceFree, alice.id);
  assert.equal(missionAccess(aliceFree, session(bob))?.access, 'read');
  assert.equal(withdrawMissionShare(aliceFree, bob.id), true);
});

let memberships: Record<string, { project: string; role: 'reader' | 'contributor' | 'manager' }[]> = {
  [alice.id]: [{ project: 'x', role: 'contributor' }],
  [bob.id]: [{ project: 'x', role: 'contributor' }],
};
let handle: ReturnType<typeof registerProjectMembershipSource>;

test('members-only: a share never opens a project to someone outside it', () => {
  handle = registerProjectMembershipSource('acme-team', (userId) => memberships[userId] ?? []);
  // Chloe sees no project: Alice cannot hand her a conversation of X.
  assert.equal(shareRefusal(dbApi.getMission(aliceOnX)!, chloe.id), 'share_outside_project');
  // Bob may share Y's conversation with nobody outside Y either.
  assert.equal(shareRefusal(dbApi.getMission(bobOnY)!, alice.id), 'share_outside_project');
  // A share written anyway (an older row, a direct insert) does not hold.
  dbApi.addMissionShare(aliceOnX, chloe.id, alice.id);
  assert.equal(readMission(aliceOnX, session(chloe)), undefined);
  // Bob still reads X's conversation he was given.
  assert.equal(missionAccess(aliceOnX, session(bob))?.access, 'read');
});

test('removing Bob from X ends his reading of X, and leaves Y as it was', () => {
  memberships = { ...memberships, [bob.id]: [] };
  handle.invalidate(bob.id);
  assert.equal(readMission(aliceOnX, session(bob)), undefined);
  assert.deepEqual(sharedMissionsFor(bob.id), []);
  assert.equal(missionAccess(bobOnY, session(bob))?.access, 'control', 'his own project and missions stay');
  // Back in X, the share Alice gave still stands: the row was never deleted.
  memberships = { ...memberships, [bob.id]: [{ project: 'x', role: 'reader' }] };
  handle.invalidate(bob.id);
  assert.equal(missionAccess(aliceOnX, session(bob))?.access, 'read');
});

test('withdrawing a share ends the reading at once and tells the live readers', () => {
  const heard: string[] = [];
  const off = onMissionShareWithdrawn((missionId, userId) => heard.push(`${missionId}:${userId}`));
  assert.equal(withdrawMissionShare(aliceOnX, bob.id), true);
  assert.equal(withdrawMissionShare(aliceOnX, bob.id), false, 'nothing to withdraw twice');
  off();
  assert.deepEqual(heard, [`${aliceOnX}:${bob.id}`]);
  assert.equal(readMission(aliceOnX, session(bob)), undefined);
});

test('purging a mission deletes its shares', () => {
  dbApi.addMissionShare(aliceOnX, bob.id, alice.id);
  const counts = purgeMissionRows(aliceOnX);
  assert.equal(counts?.['mission_shares.mission_id'], 2, 'Bob and the stale row of Chloe');
  assert.deepEqual(dbApi.listMissionShares(aliceOnX), []);
  handle.release();
});
