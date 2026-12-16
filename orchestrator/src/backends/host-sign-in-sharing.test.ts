/**
 * Shared computer and subscriptions (audit of 13/12/2026, P1): a member's
 * mission is never billed to the computer's own sign-in unless an
 * administrator decided it — at the first turn, at a later one, for a deferred
 * task and for a routine alike. The administrator alone (mono-account) keeps
 * what it had.
 */
import { createTestAccount, grantTestPermissions } from '../../tests/helpers/accounts.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { removeHomeOnExit } from '../../tests/helpers/test-home.js';

const HOME = mkdtempSync(join(tmpdir(), 'timon-host-signin-sharing-'));
process.env.TIMON_HOME = HOME;
removeHomeOnExit(HOME);
await import('../../tests/helpers/paid-license.js');

const { db, dbApi } = await import('../db.js');
const accounts = await import('./accounts.js');
const { BackendAccountError, launchForMission, ownConnections, resolveLaunchBackend } = await import('./account-launch.js');
const { HOST_SIGNIN_STAMP_KEY, MEMBERS_USE_HOST_SIGNIN_SETTING, hostSignInKeptFromMembers, stampHostSignInSharing } =
  await import('./host-sign-in-sharing.js');
const { activeProfiles, backendTakesAccounts, registerTrustedProfile } = await import('./registry.js');
const { resolve, setSetting } = await import('../settings.js');
const { createRoutine, tickRoutines } = await import('../routines.js');
const { config, setConfig } = await import('../config/load.js');
const { forgetPluginSpawnApprover, recordPluginSpawnApprover } = await import('../plugins/spawn-approver.js');
const { mountOfficialProviders } = await import('../../tests/helpers/official-providers.js');
await mountOfficialProviders();

const user = (email: string, isSuperadmin = false) =>
  createTestAccount(dbApi, { email, name: email.split('@')[0]!, passwordHash: 'x', isSuperadmin });
const admin = user('admin@example.com', true);
const ada = user('ada@example.com');
const bob = user('bob@example.com');
// A routine opens its task only for an account that may write the board
// (`assertRoutineOwnerMayRun`): Ada's routine must reach the launch to be refused there.
grantTestPermissions(dbApi, ada.id, ['kanban:write']);

const refused = (fn: () => unknown, pattern: RegExp) => {
  assert.throws(fn, (err: unknown) => err instanceof BackendAccountError && err.code === 'unassigned' && pattern.test(err.message));
};
const share = (on: boolean | null) => {
  assert.deepEqual(setSetting(MEMBERS_USE_HOST_SIGNIN_SETTING, on === null ? null : String(on)), { ok: true });
};
const HOST = { backend: 'claude', account: null, foreign: false };

test('the premise: Claude takes subscription accounts and has none yet', () => {
  assert.equal(backendTakesAccounts('claude'), true);
  assert.equal(accounts.listBackendAccounts('claude').length, 0);
  assert.equal(resolve(MEMBERS_USE_HOST_SIGNIN_SETTING)?.value, false, 'off by default');
});

test('the administrator alone keeps the computer\'s sign-in, as a single-account install always did', () => {
  assert.deepEqual(resolveLaunchBackend('claude', admin.id), HOST);
  assert.equal(launchForMission('m-admin', 'claude', admin.id).backend, 'claude');
  assert.equal(launchForMission('m-admin', 'claude', admin.id).backend, 'claude', 'and at the next turn');
});

test('a member with no account is refused instead of being billed to the computer\'s sign-in', () => {
  refused(() => resolveLaunchBackend('claude', ada.id), /kept for the administrator/);
  refused(() => launchForMission('m-ada-1', 'claude', ada.id), /add an account on the provider's page/);
  assert.equal(db.prepare('SELECT 1 FROM backend_account_missions WHERE mission_id = ?').get('m-ada-1'), undefined,
    'a refused launch freezes nothing');
  assert.deepEqual(ownConnections('claude', ada.id), [], 'and no fallback of the pilot may move there');
});

test('a provider that takes no account stays everyone\'s', () => {
  // An API key or a local model the administrator configured: no other connection to give a member.
  // Registered here: a shipped provider is active only where its CLI is installed, which a CI runner lacks.
  process.env.KEYED_PROBE_KEY = 'k';
  const off = registerTrustedProfile('test', {
    id: 'keyed-probe', dialect: 'claude', label: 'Keyed probe', models: [], defaultModel: null,
    requiredEnv: ['KEYED_PROBE_KEY'], envFrom: { ANTHROPIC_API_KEY: 'KEYED_PROBE_KEY' },
  });
  try {
    assert.ok(activeProfiles().some((entry) => entry.profile.id === 'keyed-probe'), 'a registered provider');
    assert.equal(backendTakesAccounts('keyed-probe'), false);
    assert.equal(hostSignInKeptFromMembers('keyed-probe'), false);
    assert.deepEqual(resolveLaunchBackend('keyed-probe', ada.id), { backend: 'keyed-probe', account: null, foreign: false });
  } finally {
    off();
    delete process.env.KEYED_PROBE_KEY;
  }
});

test('an administrator\'s decision opens it, and taking it back stops a conversation at its next turn', () => {
  share(true);
  try {
    assert.deepEqual(resolveLaunchBackend('claude', ada.id), HOST);
    assert.equal(launchForMission('m-ada-2', 'claude', ada.id).backend, 'claude');
  } finally {
    share(null);
  }
  refused(() => launchForMission('m-ada-2', 'claude', ada.id), /kept for the administrator/);
});

test('a member\'s own account, or one assigned to them, is what they run on', () => {
  const own = accounts.createBackendAccount({ backend: 'claude', name: 'Ada', ownerUserId: ada.id, createdBy: ada.id });
  try {
    assert.equal(resolveLaunchBackend('claude', ada.id).backend, `claude@${own.id}`);
    refused(() => resolveLaunchBackend('claude', bob.id), /kept for the administrator/);
  } finally {
    accounts.deleteBackendAccount(own.id);
  }
});

test('a deferred task runs on what its owner may use WHEN it starts, never on the computer\'s sign-in', () => {
  const given = accounts.createBackendAccount({ backend: 'claude', name: 'Team', ownerUserId: admin.id, createdBy: admin.id });
  const taskId = randomUUID();
  dbApi.createTask(taskId, 'Tonight', 'helper', { ownerUserId: bob.id, scheduledAt: Date.now() + 3_600_000 });
  const task = dbApi.getTask(taskId)!;
  assert.equal(task.owner_user_id, bob.id);
  try {
    accounts.grantBackendAccount(given.id, bob.id, admin.id);
    // Granted when the task was planned, taken back before it starts.
    accounts.revokeBackendAccountGrant(given.id, bob.id);
    dbApi.createMission('m-bob-task', 'helper', 'Tonight', undefined, task.owner_user_id);
    assert.throws(() => launchForMission('m-bob-task', 'claude', dbApi.missionOwnerId('m-bob-task')),
      (err: unknown) => err instanceof BackendAccountError && err.code === 'unassigned');
    accounts.grantBackendAccount(given.id, bob.id, admin.id);
    const launch = launchForMission('m-bob-task-2', 'claude', task.owner_user_id);
    assert.equal(launch.backend, `claude@${given.id}`);
    assert.equal(launch.foreign, true, 'someone else\'s subscription: audited');
  } finally {
    accounts.deleteBackendAccount(given.id);
  }
});

async function routineTask(ownerUserId?: string) {
  const routine = createRoutine({ name: `R ${randomUUID()}`, agent_name: 'helper', prompt: 'Report.', cron_expr: '0 9 * * *', ownerUserId });
  db.prepare('UPDATE triggers SET next_run_at = 1 WHERE id = ?').run(routine.id);
  await tickRoutines();
  return dbApi.listTasks().find((t) => t.routine_id === routine.id)!;
}

test('a member\'s routine is held to its creator\'s accounts; an ownerless one stays the operator\'s', async () => {
  const task = await routineTask(ada.id);
  assert.equal(task.owner_user_id, ada.id);
  refused(() => resolveLaunchBackend('claude', task.owner_user_id), /kept for the administrator/);

  const daemons = await routineTask();
  assert.equal(daemons.owner_user_id, null);
  assert.deepEqual(resolveLaunchBackend('claude', daemons.owner_user_id), HOST);
  // An instance account, when the administrator sets one up, takes the ownerless jobs; never a member's.
  const instance = accounts.createBackendAccount({ backend: 'claude', name: 'Instance', ownerUserId: null, createdBy: admin.id });
  try {
    assert.equal(resolveLaunchBackend('claude', null).backend, `claude@${instance.id}`);
    refused(() => resolveLaunchBackend('claude', ada.id), /No claude account is assigned/);
  } finally {
    accounts.deleteBackendAccount(instance.id);
  }
});

test('a plugin job approved by a member is held to that member\'s accounts, not to the computer\'s sign-in', () => {
  const live = config();
  setConfig({ ...live, pluginPolicy: { ...live.pluginPolicy, spawn: { ...live.pluginPolicy.spawn, approved: [...live.pluginPolicy.spawn.approved, 'acme'] } } });
  recordPluginSpawnApprover('acme', bob.id);
  try {
    refused(() => resolveLaunchBackend('claude', 'plugin:acme'), /person who allowed this plugin/);
  } finally {
    forgetPluginSpawnApprover('acme');
    setConfig(live);
  }
});

/* ── The upgrade stamp ─────────────────────────────────────────────────── */

test('the stamp keeps sharing on for an installation whose members already ran on the computer\'s sign-in', () => {
  db.prepare('DELETE FROM settings WHERE key IN (?, ?)').run(HOST_SIGNIN_STAMP_KEY, MEMBERS_USE_HOST_SIGNIN_SETTING);
  setSetting(MEMBERS_USE_HOST_SIGNIN_SETTING, null);
  // An administrator's missions on the computer's sign-in do not count.
  dbApi.createMission('m-admin-old', 'helper', 'x', undefined, admin.id);
  db.prepare('INSERT OR REPLACE INTO backend_account_missions (mission_id, backend, account_id, frozen_at) VALUES (?, ?, NULL, ?)')
    .run('m-admin-old', 'claude', Date.now());
  assert.equal(stampHostSignInSharing(), 'default');
  assert.equal(resolve(MEMBERS_USE_HOST_SIGNIN_SETTING)?.value, false);
  assert.equal(stampHostSignInSharing(), 'already', 'once');

  db.prepare('DELETE FROM settings WHERE key = ?').run(HOST_SIGNIN_STAMP_KEY);
  dbApi.createMission('m-bob-old', 'helper', 'x', undefined, bob.id);
  db.prepare('INSERT OR REPLACE INTO backend_account_missions (mission_id, backend, account_id, frozen_at) VALUES (?, ?, NULL, ?)')
    .run('m-bob-old', 'claude', Date.now());
  assert.equal(stampHostSignInSharing(), 'shared');
  assert.equal(resolve(MEMBERS_USE_HOST_SIGNIN_SETTING)?.value, true);
  assert.deepEqual(resolveLaunchBackend('claude', bob.id), HOST, 'nobody is cut off by the update');

  // The administrator turns it off afterwards: the stamp never turns it back on.
  share(false);
  assert.equal(stampHostSignInSharing(), 'already');
  assert.equal(resolve(MEMBERS_USE_HOST_SIGNIN_SETTING)?.value, false);
  share(null);
});

test('the stamp leaves a value someone already set alone', () => {
  db.prepare('DELETE FROM settings WHERE key = ?').run(HOST_SIGNIN_STAMP_KEY);
  share(false);
  assert.equal(stampHostSignInSharing(), 'default');
  assert.equal(resolve(MEMBERS_USE_HOST_SIGNIN_SETTING)?.value, false);
  share(null);
});
