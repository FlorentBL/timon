/**
 * Work queued in an account's name — a Kanban task waiting for its slot or its
 * hour, a routine's next occurrence, a trigger's next run — is decided when it
 * would start, not when it was queued: a disabled account runs nothing, a right
 * withdrawn stops what it opened, a licence that no longer serves the account
 * holds its tasks until it is back. The first superadmin, a plugin and the
 * daemon's own work are untouched.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { clearTestPermissions, createTestAccount, grantTestPermissions } from '../tests/helpers/accounts.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
process.env.TIMON_LOAD_THRESHOLD = '1000';

const { paidTestLicense } = await import('../tests/helpers/paid-license.js');
const { setLicenseState } = await import('./license/runtime.js');
const { unlicensed } = await import('./license/license.js');
const { db, dbApi } = await import('./db.js');
const { decodeDaemonMessage } = await import('./daemon-message.js');
const { dispatch, ownerHold } = await import('./dispatcher.js');
const { createRoutine, tickRoutines } = await import('./routines.js');
const { runActions } = await import('./triggers/actions.js');
import type { Trigger } from './triggers/store.js';

const owner = createTestAccount(dbApi, { email: 'owner@example.com', name: 'Owner', passwordHash: 'x', isSuperadmin: true });

function member(email: string, permissions: string[] = ['kanban:write', 'notify']) {
  const user = createTestAccount(dbApi, { email, name: email, passwordHash: 'x' });
  grantTestPermissions(dbApi, user.id, permissions);
  return user;
}

function task(ownerUserId: string | null, scheduledAt?: number): string {
  const id = randomUUID();
  dbApi.createTask(id, 'queued work', 'some.agent', { type: 'chore', ownerUserId, ...(scheduledAt ? { scheduledAt } : {}) });
  return id;
}

async function withLicenceLost<T>(fn: () => T | Promise<T>): Promise<T> {
  setLicenseState(unlicensed('missing'));
  try { return await fn(); } finally { setLicenseState(paidTestLicense()); }
}

test('a queued task of a disabled account is blocked with its reason, never started', async () => {
  const ada = member('ada-queued@example.com');
  const id = task(ada.id);
  dbApi.setUserStatus(ada.id, 'disabled');
  await dispatch();
  const row = dbApi.getTask(id)!;
  assert.equal(row.status, 'BLOCKED');
  assert.equal(row.mission_id, null, 'no mission was spawned');
  assert.match(row.blocked_reason ?? '', /account this task runs for is disabled/);
  assert.equal(decodeDaemonMessage(row.blocked_reason_code)?.code, 'task_owner_inactive');
});

test('a task whose account lost the right that queued it is blocked; with the right it passes', () => {
  const bob = member('bob-right@example.com');
  const kept = dbApi.getTask(task(bob.id))!;
  assert.equal(ownerHold(kept), false, 'rights intact: the task may start');
  const narrowed = task(bob.id);
  grantTestPermissions(dbApi, bob.id, ['notify']);
  assert.equal(ownerHold(dbApi.getTask(narrowed)!), true);
  const row = dbApi.getTask(narrowed)!;
  assert.equal(row.status, 'BLOCKED');
  assert.deepEqual(decodeDaemonMessage(row.blocked_reason_code), { code: 'task_owner_lacks_right', params: { permission: 'kanban:write' } });
});

test('no source of rights registered (the plugin reloading): a member\'s task waits untouched, then passes once rights are read again', () => {
  const hal = member('hal-reload@example.com');
  const waiting = task(hal.id);
  clearTestPermissions();
  try {
    assert.equal(ownerHold(dbApi.getTask(waiting)!), true, 'no right can be read: it does not start');
    assert.equal(ownerHold(dbApi.getTask(waiting)!), true, 'and keeps waiting tick after tick');
    const row = dbApi.getTask(waiting)!;
    assert.equal(row.status, 'PENDING', 'nothing was withdrawn: it is not blocked');
    assert.equal(row.blocked_reason, null);
    assert.equal(ownerHold(dbApi.getTask(task(owner.id))!), false, 'a superadmin\'s work goes on');
  } finally {
    grantTestPermissions(dbApi, hal.id, ['kanban:write', 'notify']);
  }
  assert.equal(ownerHold(dbApi.getTask(waiting)!), false, 'the source back with the right: it may start');
  dbApi.updateTaskStatus(waiting, 'DONE', { doneComment: 'cleanup' });
});

test('a licence lost holds a member\'s tasks untouched; the owner\'s, the daemon\'s and a plugin\'s pass', async () => {
  const carol = member('carol-held@example.com');
  const held = task(carol.id, Date.now() - 1000);
  await withLicenceLost(() => {
    assert.equal(ownerHold(dbApi.getTask(held)!), true);
    assert.equal(dbApi.getTask(held)!.status, 'PENDING', 'it waits, nothing is changed');
    assert.equal(ownerHold(dbApi.getTask(task(owner.id))!), false, 'the single-account owner\'s work goes on');
    assert.equal(ownerHold(dbApi.getTask(task(null))!), false);
    assert.equal(ownerHold(dbApi.getTask(task('plugin:acme'))!), false);
  });
  assert.equal(ownerHold(dbApi.getTask(held)!), false, 'the licence back, it may start');
  for (const row of dbApi.listTasks('PENDING')) dbApi.updateTaskStatus(row.id, 'DONE', { doneComment: 'cleanup' });
});

function dueRoutine(ownerUserId: string): string {
  const routine = createRoutine({ name: `r-${randomUUID().slice(0, 6)}`, agent_name: 'helper', prompt: 'Report.', cron_expr: '0 9 * * *', ownerUserId });
  db.prepare(`UPDATE triggers SET next_run_at = 1 WHERE id = ?`).run(routine.id);
  return routine.id;
}
const tasksOf = (routineId: string) => dbApi.listTasks().filter((t) => t.routine_id === routineId);
const nextRun = (routineId: string) => dbApi.getRoutine(routineId)!.next_run_at ?? 0;

test('a routine skips its occurrence while its account may not act, and runs again once it may', async () => {
  const dave = member('dave-routine@example.com');
  const disabled = member('erin-routine@example.com');
  const narrowed = member('fred-routine@example.com');
  const ok = dueRoutine(dave.id);
  const off = dueRoutine(disabled.id);
  const lost = dueRoutine(narrowed.id);
  dbApi.setUserStatus(disabled.id, 'disabled');
  grantTestPermissions(dbApi, narrowed.id, ['notify']);
  await tickRoutines();
  assert.equal(tasksOf(ok).length, 1, 'an account that may act gets its task');
  assert.equal(tasksOf(off).length, 0, 'a disabled account gets none');
  assert.equal(tasksOf(lost).length, 0, 'nor one without kanban:write');
  assert.ok(nextRun(off) > Date.now(), 'the skipped occurrence moves on instead of looping');

  const suspended = dueRoutine(dave.id);
  await withLicenceLost(() => tickRoutines());
  assert.equal(tasksOf(suspended).length, 0, 'suspended by the licence: skipped');
  db.prepare(`UPDATE triggers SET next_run_at = 1 WHERE id = ?`).run(suspended);
  await tickRoutines();
  assert.equal(tasksOf(suspended).length, 1, 'served again: the next occurrence runs');
});

function trigger(ownerUserId: string, grants: string[]): Trigger {
  return {
    id: `trg-${randomUUID()}`, name: 'revocation', enabled: true, filter: null, secret: null,
    actions: [{ type: 'notify', title: 'ping' }, { type: 'todo', text: 'idea' }],
    ownerUserId, createdBy: ownerUserId, creatorAgent: null, actingAgent: null, grants,
    lastRunAt: null, nextRunAt: null, createdAt: 0, updatedAt: 0, source: 'event', slug: null, config: { event: 'task_done' },
  } as Trigger;
}

test('a trigger acts with its owner\'s rights of now, not those saved with it', async () => {
  const gina = member('gina-trigger@example.com');
  const saved = trigger(gina.id, ['notify', 'kanban:write']);
  assert.deepEqual(runActions(saved, { body: {}, headers: {} }, { dryRun: true }).map((o) => o.ok), [true, true]);

  grantTestPermissions(dbApi, gina.id, ['notify']);
  const narrowed = runActions(saved, { body: {}, headers: {} }, { dryRun: true });
  assert.equal(narrowed[0]!.ok, true, 'the right still held still acts');
  assert.equal(narrowed[1]!.ok, false);
  assert.match(narrowed[1]!.error ?? '', /no longer holds kanban:write/);

  await withLicenceLost(() => {
    const out = runActions(saved, { body: {}, headers: {} }, { dryRun: true });
    assert.ok(out.every((o) => !o.ok && /licence no longer serves/.test(o.error ?? '')));
  });
  dbApi.setUserStatus(gina.id, 'disabled');
  const off = runActions(saved, { body: {}, headers: {} }, { dryRun: true });
  assert.ok(off.every((o) => !o.ok && /account is disabled/.test(o.error ?? '')));
  const theirs = trigger(owner.id, ['*']);
  assert.ok(runActions(theirs, { body: {}, headers: {} }, { dryRun: true }).every((o) => o.ok), 'the owner\'s triggers are untouched');
});
