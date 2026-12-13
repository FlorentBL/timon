/**
 * The decision of project sharing, on the acceptance scenario of the Pro audit:
 * Alice and Bob work on X, Bob alone owns Y, Chloé is outside the team.
 *
 * The tests run in order: the install starts open, the first registered source
 * switches it to members-only for good.
 */
import '../test-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DbViewer } from '../db.js';

await import('../../tests/helpers/paid-license.js');
const { createTestAccount, grantTestPermissions } = await import('../../tests/helpers/accounts.js');
const { dbApi } = await import('../db.js');
const {
  PROJECT_ROLE_ACTIONS, PROJECT_SHARING_SETTING, projectAccess, projectAllows, projectMembershipSourceHolder,
  projectSharingEnforced, registerProjectMembershipSource, resetProjectSharingCacheForTests, visibleProjectSlugs,
  ProjectMembershipSourceHeldError,
} = await import('./project-access.js');
const { permissionCatalog } = await import('./permission-catalog.js');

const root = createTestAccount(dbApi, { email: 'share-root@test.local', name: 'Root', passwordHash: 'unused', isSuperadmin: true });
const alice = createTestAccount(dbApi, { email: 'share-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'share-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const chloe = createTestAccount(dbApi, { email: 'share-chloe@test.local', name: 'Chloé', passwordHash: 'unused' });
const auditor = createTestAccount(dbApi, { email: 'share-auditor@test.local', name: 'Auditor', passwordHash: 'unused' });
for (const account of [alice, bob, chloe]) grantTestPermissions(dbApi, account.id, ['kanban:read', 'kanban:write']);
grantTestPermissions(dbApi, auditor.id, ['projects:access:all']);

dbApi.upsertProject('x', {});
dbApi.upsertProject('y', {});
dbApi.setProjectOwner('y', bob.id);

const session = (account: { id: string }): DbViewer => ({ id: account.id, isSuperadmin: false, permissions: dbApi.listPermissionsForUser(account.id) });
/** A mission token: the launcher's account, a capped snapshot of its rights. */
const mission = (account: { id: string }): DbViewer => ({ id: account.id, isSuperadmin: false, permissions: ['kanban:read'] });

// What the plugin serving the accounts would answer, groups already resolved.
let memberships: Record<string, { project: string; role: string }[]> = {
  [alice.id]: [{ project: 'x', role: 'contributor' }],
  [bob.id]: [{ project: 'x', role: 'reader' }, { project: 'x', role: 'contributor' }],
};
let sourceFails = false;
let calls = 0;
const source = (userId: string) => {
  calls++;
  if (sourceFails) throw new Error('directory unavailable');
  return (memberships[userId] ?? []) as { project: string; role: 'reader' | 'contributor' | 'manager' }[];
};

test('before any source, the install is open: every account keeps its rights alone', () => {
  assert.equal(projectSharingEnforced(), false);
  assert.equal(visibleProjectSlugs(session(chloe)), null);
  assert.deepEqual(projectAccess(session(chloe), 'y'), { role: 'manager', via: 'open', actions: PROJECT_ROLE_ACTIONS.manager });
  assert.equal(projectAllows(session(chloe), 'x', 'share'), true);
});

let handle: ReturnType<typeof registerProjectMembershipSource>;

test('the first source switches the install to members-only and records it', () => {
  handle = registerProjectMembershipSource('acme-team', source);
  assert.equal(projectMembershipSourceHolder(), 'acme-team');
  assert.equal(projectSharingEnforced(), true);
  assert.equal(dbApi.getAllSettings()[PROJECT_SHARING_SETTING], '1');
});

test('a second plugin cannot take the source over', () => {
  assert.throws(() => registerProjectMembershipSource('other', () => []), ProjectMembershipSourceHeldError);
  assert.equal(projectMembershipSourceHolder(), 'acme-team');
});

test('Alice works on X and never reaches Y', () => {
  assert.deepEqual(projectAccess(session(alice), 'x'), { role: 'contributor', via: 'member', actions: ['view', 'edit', 'launch'] });
  assert.equal(projectAllows(session(alice), 'x', 'launch'), true);
  assert.equal(projectAllows(session(alice), 'x', 'approve'), false);
  assert.equal(projectAllows(session(alice), 'x', 'share'), false);
  assert.deepEqual(projectAccess(session(alice), 'y'), { role: null, via: null, actions: [] });
  assert.deepEqual([...visibleProjectSlugs(session(alice))!], ['x']);
});

test('Bob keeps his highest role on X and manages Y, which he registered', () => {
  assert.equal(projectAccess(session(bob), 'x').role, 'contributor');
  assert.deepEqual(projectAccess(session(bob), 'y'), { role: 'manager', via: 'owner', actions: PROJECT_ROLE_ACTIONS.manager });
  assert.deepEqual([...visibleProjectSlugs(session(bob))!].sort(), ['x', 'y']);
});

test('Chloé, outside the team, reaches no project', () => {
  for (const slug of ['x', 'y', 'missing']) {
    assert.equal(projectAccess(session(chloe), slug).role, null);
    assert.equal(projectAllows(session(chloe), slug, 'view'), false);
  }
  assert.equal(visibleProjectSlugs(session(chloe))!.size, 0);
});

test('a mission reaches the projects of its launcher, no more', () => {
  assert.equal(projectAccess(mission(alice), 'x').role, 'contributor');
  assert.equal(projectAccess(mission(alice), 'y').role, null);
  // A superadmin's mission is not flagged superadmin on its token: the account decides.
  assert.equal(projectAccess(mission(root), 'y').via, 'operator');
});

test('the operator, a superadmin, a plugin job and an internal read reach every project', () => {
  assert.equal(projectAccess({ id: root.id, isSuperadmin: true, permissions: [] }, 'y').via, 'operator');
  assert.equal(projectAccess({ id: 'daemon-token', isSuperadmin: true, permissions: [] }, 'y').via, 'operator');
  assert.equal(projectAccess({ id: 'plugin:acme', isSuperadmin: false, permissions: [] }, 'y').via, 'operator');
  assert.equal(projectAccess(null, 'y').via, 'operator');
  assert.equal(visibleProjectSlugs(session(root)), null);
});

test('projects:access:all reaches every project as a manager', () => {
  assert.deepEqual(projectAccess(session(auditor), 'y'), { role: 'manager', via: 'all', actions: PROJECT_ROLE_ACTIONS.manager });
  assert.equal(visibleProjectSlugs(session(auditor)), null);
});

test('answers are cached until the plugin says a membership changed', () => {
  projectAccess(session(alice), 'x');
  const before = calls;
  projectAccess(session(alice), 'x');
  assert.equal(calls, before);
  // Bob leaves X: his access to X ends, Y stays his.
  memberships = { ...memberships, [bob.id]: [] };
  assert.equal(projectAccess(session(bob), 'x').role, 'contributor', 'still cached');
  handle.invalidate(bob.id);
  assert.equal(projectAccess(session(bob), 'x').role, null);
  assert.equal(projectAccess(session(bob), 'y').role, 'manager');
  assert.equal(projectAccess(session(alice), 'x').role, 'contributor');
});

test('malformed answers grant nothing', () => {
  memberships = {
    ...memberships,
    [chloe.id]: [
      { project: 'x', role: 'owner' },
      { project: '', role: 'manager' },
      null as unknown as { project: string; role: string },
      { project: 'y', role: 'superadmin' },
    ],
  };
  handle.invalidate(chloe.id);
  assert.equal(projectAccess(session(chloe), 'x').role, null);
  assert.equal(projectAccess(session(chloe), 'y').role, null);
});

test('a source that throws grants no membership, the owner keeps his project', () => {
  sourceFails = true;
  handle.invalidate();
  assert.equal(projectAccess(session(alice), 'x').role, null);
  assert.equal(projectAccess(session(bob), 'y').role, 'manager');
  sourceFails = false;
  handle.invalidate();
  assert.equal(projectAccess(session(alice), 'x').role, 'contributor');
});

test('once the source goes away, the install stays members-only', () => {
  handle.release();
  assert.equal(projectMembershipSourceHolder(), null);
  resetProjectSharingCacheForTests();
  assert.equal(projectSharingEnforced(), true, 'read back from the settings');
  assert.equal(projectAccess(session(alice), 'x').role, null);
  assert.equal(projectAccess(session(bob), 'y').role, 'manager');
  assert.equal(projectAccess(session(root), 'x').via, 'operator');
});

test('a role editor is offered projects:access:all', () => {
  const catalog = permissionCatalog([]);
  assert.ok(catalog.actions.some((a) => a.permission === 'projects:access:all'));
});
