/**
 * `ctx.projectMembership`: a signed plugin names the members of each project,
 * the core decides. Refused to an unsigned plugin and without the permission;
 * one holder; released at unload without reopening the install.
 */
import '../test-home.js';
import '../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestAccount } from '../../tests/helpers/accounts.js';

const { dbApi } = await import('../db.js');
const { createProjectMembershipFacade, ProjectMembershipError } = await import('./project-membership-facade.js');
const { projectMembershipSourceHolder, projectSharingEnforced } = await import('../users/project-access.js');
const { PluginPermissionError } = await import('./context.js');
const { projectView } = await import('./projects-facade.js');

function facade(pluginId: string, opts: { trusted?: boolean; granted?: boolean } = {}) {
  const disposers: Array<() => void> = [];
  const membership = createProjectMembershipFacade({
    pluginId,
    assertPermission: () => { if (opts.granted === false) throw new PluginPermissionError(pluginId, 'projects:membership-source'); },
    trusted: opts.trusted ?? true,
    onUnload: (fn) => { disposers.push(fn); },
  });
  return { membership, unload: () => { for (const fn of disposers.splice(0)) fn(); } };
}

const root = createTestAccount(dbApi, { email: 'pm-root@example.com', name: 'Root', passwordHash: 'x', isSuperadmin: true });
const alice = createTestAccount(dbApi, { email: 'pm-alice@example.com', name: 'Alice', passwordHash: 'x' });
const chloe = createTestAccount(dbApi, { email: 'pm-chloe@example.com', name: 'Chloe', passwordHash: 'x' });
dbApi.upsertProject('x', {});
dbApi.upsertProject('y', {});
dbApi.setProjectOwner('y', alice.id);

test('an unsigned plugin, or one without the permission, can neither register nor read', () => {
  const unsigned = facade('unsigned-team', { trusted: false });
  const denied = facade('denied-team', { granted: false });
  for (const call of [
    (m: typeof unsigned.membership) => m.register(() => []),
    (m: typeof unsigned.membership) => m.access(alice.id, 'x'),
    (m: typeof unsigned.membership) => m.roles(),
    (m: typeof unsigned.membership) => m.enforced(),
  ]) {
    assert.throws(() => call(unsigned.membership), (err: unknown) => err instanceof ProjectMembershipError && err.code === 'not_trusted');
    assert.throws(() => call(denied.membership), PluginPermissionError);
  }
  assert.equal(projectMembershipSourceHolder(), null);
  assert.equal(projectSharingEnforced(), false, 'a refused registration switches nothing');
});

test('the roles and their actions are read from the core', () => {
  const { membership } = facade('team-roles');
  assert.deepEqual(membership.roles(), {
    reader: ['view'],
    contributor: ['view', 'edit', 'launch'],
    manager: ['view', 'edit', 'launch', 'approve', 'administer', 'share'],
  });
});

test('before registering, the install is open: access reads "open"', () => {
  const { membership } = facade('team-open');
  assert.equal(membership.enforced(), false);
  assert.equal(membership.access(chloe.id, 'y').via, 'open');
});

test('a registered source names the members; the core decides and refuses the rest', () => {
  const { membership, unload } = facade('team-directory');
  let grants: Record<string, { project: string; role: 'reader' | 'contributor' | 'manager' }[]> = {
    [chloe.id]: [{ project: 'x', role: 'reader' }],
  };
  const handle = membership.register((userId) => grants[userId] ?? []);
  assert.equal(membership.enforced(), true);
  assert.deepEqual(membership.access(chloe.id, 'x'), { role: 'reader', via: 'member', actions: ['view'] });
  assert.deepEqual(membership.access(chloe.id, 'y'), { role: null, via: null, actions: [] });
  assert.equal(membership.access(alice.id, 'y').via, 'owner');
  assert.equal(membership.access(root.id, 'x').via, 'operator');
  // An id that is no account is never read as the operator.
  assert.deepEqual(membership.access('plugin:other', 'x'), { role: null, via: null, actions: [] });
  assert.throws(() => membership.access(42 as unknown as string, 'x'), (err: unknown) => err instanceof ProjectMembershipError && err.code === 'invalid');

  grants = {};
  handle.invalidate(chloe.id);
  assert.equal(membership.access(chloe.id, 'x').role, null);

  const second = facade('team-other');
  assert.throws(() => second.membership.register(() => []), (err: unknown) => err instanceof ProjectMembershipError && err.code === 'held');
  assert.throws(() => membership.register('not a function' as unknown as () => []), (err: unknown) => err instanceof ProjectMembershipError && err.code === 'invalid');

  unload();
  assert.equal(projectMembershipSourceHolder(), null, 'released at unload');
  assert.equal(projectSharingEnforced(), true, 'unloading reopens nothing');
  assert.equal(facade('team-after').membership.access(alice.id, 'x').role, null);
});

test('a plugin sees the owner of a project', () => {
  const row = dbApi.getProjectRow('y')!;
  assert.equal(projectView(row, 'acme', false).ownerUserId, alice.id);
  assert.equal(projectView(dbApi.getProjectRow('x')!, 'acme', false).ownerUserId, null);
});
