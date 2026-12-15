/**
 * A running mission does not outlive its account's access: a disabled
 * account's missions stop at once, a suspended one's once the suspension
 * lasted the grace, and nothing else is touched — the first superadmin's
 * missions, a plugin's, another account's.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestAccount } from '../tests/helpers/accounts.js';

const { paidTestLicense } = await import('../tests/helpers/paid-license.js');
const { setLicenseState } = await import('./license/runtime.js');
const { unlicensed } = await import('./license/license.js');
const { LicenseCapabilityError } = await import('./license/capabilities.js');
const { dbApi } = await import('./db.js');
const { killAgent } = await import('./agent.js');
const { stopMissionsOfAccount, stopMissionsOfBlockedAccounts, SUSPENSION_GRACE_MS } = await import('./account-revocation.js');
const { accountBlock, assertAccountMayAct, AccountInactiveError } = await import('./users/account-access.js');

const owner = createTestAccount(dbApi, { email: 'owner@example.com', name: 'Owner', passwordHash: 'x', isSuperadmin: true });

function member(email: string) {
  return createTestAccount(dbApi, { email, name: email, passwordHash: 'x' });
}

function running(ownerId: string | null, opts: { parent?: string } = {}): string {
  const id = randomUUID();
  dbApi.createMission(id, 'some.agent', 'work', undefined, ownerId ?? undefined);
  if (opts.parent) dbApi.setMissionLineage(id, { parentMissionId: opts.parent, parentAgent: 'some.agent', taskId: null });
  return id;
}

function recorder() {
  const killed: string[] = [];
  const kill = (missionId: string) => { killed.push(missionId); return 'killed' as const; };
  return { killed, kill };
}

test('who may act: disabled, suspended, served, and what is not an account', () => {
  const ada = member('ada-block@example.com');
  assert.equal(accountBlock(ada.id), null);
  assert.equal(accountBlock(owner.id), null);
  assert.equal(accountBlock('plugin:acme'), null, 'a plugin is not an account');
  assert.equal(accountBlock(null), null);
  assert.doesNotThrow(() => assertAccountMayAct(ada.id));

  setLicenseState(unlicensed('missing'));
  try {
    assert.equal(accountBlock(ada.id), 'suspended');
    assert.equal(accountBlock(owner.id), null, 'the first superadmin is never suspended');
    assert.throws(() => assertAccountMayAct(ada.id), (err) => err instanceof LicenseCapabilityError && err.code === 'free_account_restricted');
    assert.doesNotThrow(() => assertAccountMayAct(owner.id));
  } finally {
    setLicenseState(paidTestLicense());
  }

  dbApi.setUserStatus(ada.id, 'disabled');
  assert.equal(accountBlock(ada.id), 'inactive');
  assert.throws(() => assertAccountMayAct(ada.id), AccountInactiveError);
});

test('disabling an account stops its running missions and its lineage\'s, and nobody else\'s', () => {
  const ada = member('ada-stop@example.com');
  const bob = member('bob-stop@example.com');
  const own = running(ada.id);
  const child = running(null, { parent: own });
  const other = running(bob.id);
  const plugin = running('plugin:acme');
  const { killed, kill } = recorder();
  assert.equal(stopMissionsOfBlockedAccounts(Date.now(), kill), 0, 'nothing is blocked yet');

  dbApi.setUserStatus(ada.id, 'disabled');
  assert.equal(stopMissionsOfAccount(ada.id, 'inactive', kill), 2);
  assert.deepEqual(new Set(killed), new Set([own, child]));
  assert.ok(!killed.includes(other) && !killed.includes(plugin));
  for (const id of [own, child, other, plugin]) dbApi.finishMission(id, 'completed', 0);
});

test('the sweep stops a disabled account\'s mission for real: the row ends, the conversation stays', () => {
  const ada = member('ada-real@example.com');
  const mission = running(ada.id);
  dbApi.insertEvent(mission, 'assistant', { text: 'kept' });
  dbApi.setUserStatus(ada.id, 'disabled');
  assert.equal(stopMissionsOfBlockedAccounts(Date.now(), killAgent), 1);
  assert.equal(dbApi.getMission(mission)?.status, 'terminated');
  assert.ok(dbApi.listEventsTail(mission, 10).some((row) => row.payload.includes('kept')), 'the thread is not deleted');
});

test('a licence lost suspends: missions stop after the grace, the owner\'s never', () => {
  const ada = member('ada-grace@example.com');
  const mine = running(ada.id);
  const theirs = running(owner.id);
  const { killed, kill } = recorder();
  const start = Date.now();
  setLicenseState(unlicensed('missing'));
  try {
    assert.equal(stopMissionsOfBlockedAccounts(start, kill), 0, 'a moment of suspension (a plugin reload) stops nothing');
    assert.equal(stopMissionsOfBlockedAccounts(start + SUSPENSION_GRACE_MS - 1, kill), 0);
    assert.equal(stopMissionsOfBlockedAccounts(start + SUSPENSION_GRACE_MS, kill), 1);
    assert.deepEqual(killed, [mine]);
    assert.ok(!killed.includes(theirs), 'a single-account owner never loses a mission here');
  } finally {
    setLicenseState(paidTestLicense());
  }
  killed.length = 0;
  assert.equal(stopMissionsOfBlockedAccounts(start + 10 * SUSPENSION_GRACE_MS, kill), 0, 'served again: nothing stops');
  setLicenseState(unlicensed('missing'));
  try {
    assert.equal(stopMissionsOfBlockedAccounts(start + 11 * SUSPENSION_GRACE_MS, kill), 0, 'a new suspension starts a new grace');
  } finally {
    setLicenseState(paidTestLicense());
  }
  for (const id of [mine, theirs]) dbApi.finishMission(id, 'completed', 0);
});
