/**
 * Issue #203: `kanban_plan` returns the account's default plan without opening
 * the dialog when the skip switch is on; otherwise it opens as before.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeHomeOnExit } from '../tests/helpers/test-home.js';
import { createTestAccount } from '../tests/helpers/accounts.js';

const TMP_HOME = mkdtempSync(join(tmpdir(), 'timon-series-plan-default-'));
process.env.TIMON_HOME = TMP_HOME;
removeHomeOnExit(TMP_HOME);
await import('../tests/helpers/paid-license.js');

const { requestPermission, listPending } = await import('./permissions.js');
const { dbApi } = await import('./db.js');
const { DEFAULT_PLAN_NOTE } = await import('./series-plan-default.js');

const formOf = (extra: Record<string, unknown> = {}) => ({
  form: { kind: 'series_plan', chantier: 'Big feature', volets: [{ title: 'Front' }], ...extra },
});
const ask = (mission_id: string, extra: Record<string, unknown> = {}) =>
  ({ mission_id, agent: 'acme.main', tool_name: 'ask_user', input: formOf(extra), tool_use_id: `tu-${mission_id}` });

const account = createTestAccount(dbApi, { email: 'ada@example.com', name: 'Ada', passwordHash: 'x', isSuperadmin: false });
const NIGHT = {
  id: 'p-night', name: 'Night',
  roles: { code: { backend: 'claude', model: 'opus' }, review: { backend: 'codex', model: 'gpt-5.5' } },
};
const SAFE = { id: 'p-safe', name: 'Safe', roles: { code: { backend: 'claude', model: 'sonnet' } } };

function mission(id: string, owner: string | null): void {
  dbApi.createMission(id, 'acme.main', 'big chantier');
  dbApi.setMissionOwner(id, owner);
}
const setDefault = (skipDialog: boolean) => dbApi.userSeriesPlanDefaultSet(account.id, {
  mode: 'kanban-full', primaryPresetId: 'p-night', fallbackPresetId: 'p-safe', skipDialog,
});
dbApi.userPlanPresetsSet(account.id, [NIGHT, SAFE]);

test('skip on: the default plan comes back at once, with the commands and a note', async () => {
  setDefault(true);
  mission('m-skip', account.id);
  const decision = await requestPermission(ask('m-skip'));
  assert.equal(decision.behavior, 'allow');
  assert.equal(listPending('m-skip').length, 0, 'no card opened');
  const out = (decision as { updatedInput: { plan: { mode: string; roles: Record<string, unknown>; note: string }; commands: string[] } }).updatedInput;
  assert.equal(out.plan.mode, 'kanban-full');
  assert.deepEqual(out.plan.roles.code, { backend: 'claude', model: 'opus', fallbackBackend: 'claude', fallbackModel: 'sonnet' });
  assert.deepEqual(out.plan.roles.review, { backend: 'codex', model: 'gpt-5.5' });
  assert.equal(out.plan.note, DEFAULT_PLAN_NOTE);
  assert.match(out.plan.note, /without asking/);
  assert.ok(out.commands.length > 0, 'same shape: the commands are there');
});

test('skip off: the dialog opens as before', async () => {
  setDefault(false);
  mission('m-off', account.id);
  void requestPermission(ask('m-off'));
  assert.equal(listPending('m-off').length, 1);
});

test('ask: true opens the dialog for one launch although skip is on', async () => {
  setDefault(true);
  mission('m-ask', account.id);
  void requestPermission(ask('m-ask', { ask: true }));
  assert.equal(listPending('m-ask').length, 1);
});

test('no default configured: the dialog opens even if skip was on, and without an account', async () => {
  dbApi.userSeriesPlanDefaultSet(account.id, null);
  mission('m-none', account.id);
  void requestPermission(ask('m-none'));
  assert.equal(listPending('m-none').length, 1);

  setDefault(true);
  mission('m-anon', null);
  void requestPermission(ask('m-anon'));
  assert.equal(listPending('m-anon').length, 1, 'a mission with no owner has no default');
});

test('a preset deleted since is left out; a role outside the mode is dropped', async () => {
  dbApi.userSeriesPlanDefaultSet(account.id, { mode: 'sequential-here', primaryPresetId: 'p-night', fallbackPresetId: 'gone', skipDialog: true });
  mission('m-seq', account.id);
  const decision = await requestPermission(ask('m-seq'));
  assert.equal(decision.behavior, 'allow');
  const plan = (decision as { updatedInput: { plan: { roles: Record<string, unknown> } } }).updatedInput.plan;
  assert.deepEqual(plan.roles, {}, 'sequential-here only has the orchestrator role, which the preset does not set');
});
