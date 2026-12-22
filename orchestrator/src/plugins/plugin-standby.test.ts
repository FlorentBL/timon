/**
 * A plugin disabled, or no longer covered by the licence, stops acting at once
 * (TODO #1378): its missions are stopped and their tokens answer nothing, its
 * tasks are held, its routines and triggers paused, and no spawn goes through,
 * even one the operator approved by hand. Active again, what was held or paused
 * comes back, except what a person changed meanwhile. A restart with the plugin
 * disabled starts nothing.
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { db, dbApi } = await import('../db.js');
const { agentDir } = await import('../paths.js');
const { decodeDaemonMessage } = await import('../daemon-message.js');
const { TimonConfigSchema } = await import('../config/schema.js');
const { setConfig, resetConfig } = await import('../config/load.js');
const { createRoutine, tickRoutines } = await import('../routines.js');
const { insertTrigger, getTriggerRow } = await import('../triggers/store.js');
const { hashApiToken, issueMissionApiToken } = await import('../users/api-tokens.js');
const { pluginHold } = await import('../dispatcher.js');
const { assertSpawnAllowed, assertSpawnApproved, resetPluginPolicyState } = await import('./policy.js');
const { expectPluginTree, pluginActivity, resetPluginActivity, settlePluginTree } = await import('./plugin-activity.js');
const { resumePluginWork, suspendPluginWork } = await import('./plugin-standby.js');
const { disablePluginAutomations } = await import('./automation-cleanup.js');

mkdirSync(agentDir('worker'), { recursive: true });
test.after(() => { resetPluginActivity(); resetConfig(); resetPluginPolicyState(); });

type Killed = Array<{ id: string; detail: string | null | undefined }>;
function killSpy(): { kill: (id: string, origin: { source: string; detail?: string | null }) => 'killed'; killed: Killed } {
  const killed: Killed = [];
  return { killed, kill: (id, origin) => { killed.push({ id, detail: origin.detail }); return 'killed'; } };
}

function task(owner: string | null, status: 'PENDING' | 'IN_PROGRESS' = 'PENDING'): string {
  const id = randomUUID();
  dbApi.createTask(id, 'queued work', 'worker', { type: 'chore', ownerUserId: owner });
  if (status !== 'PENDING') dbApi.updateTaskStatus(id, status);
  return id;
}

function mission(owner: string | null, channel = 'kanban'): string {
  const id = randomUUID();
  dbApi.createMission(id, 'worker', 'some work', { channel }, owner);
  return id;
}

const routine = (owner: string, enabled = true) =>
  createRoutine({ name: `r-${randomUUID().slice(0, 6)}`, agent_name: 'worker', prompt: 'p', cron_expr: '0 9 * * *', ownerUserId: owner, enabled });

const trigger = (owner: string) => insertTrigger({
  name: `t-${randomUUID().slice(0, 6)}`, slug: null, source: 'schedule', enabled: true, config: { cron: '0 9 * * *' }, filter: null,
  actions: [{ type: 'notify', title: 'x' }], secret: null, ownerUserId: owner, createdBy: 'user',
  creatorAgent: null, actingAgent: null, grants: ['notify'], nextRunAt: Date.now() + 3_600_000,
});

const live = (raw: string) => dbApi.getLiveApiToken(hashApiToken(raw));
const codeOf = (id: string) => decodeDaemonMessage(dbApi.getTask(id)!.blocked_reason_code)?.code;

test('disabled: its missions stop with tokens that answer nothing, its tasks are held, its automations paused', () => {
  resetPluginActivity();
  settlePluginTree(['acme', 'other'], ['acme', 'other']);
  const pending = task('plugin:acme');
  const running = task('plugin:acme', 'IN_PROGRESS');
  const foreign = task('plugin:other');
  const job = mission('plugin:acme');
  const forRequest = mission(null, 'plugin:acme');
  const unrelated = mission(null);
  const jobToken = issueMissionApiToken(job);
  assert.ok(live(jobToken), 'active: the job token answers');
  const r = routine('plugin:acme');
  const t = trigger('plugin:acme');
  const otherRoutine = routine('plugin:other');

  const change = settlePluginTree(['other'], ['acme', 'other']);
  assert.deepEqual(change, { activated: [], deactivated: ['acme'] });
  assert.equal(pluginActivity('acme'), 'inactive');
  assert.equal(live(jobToken), undefined, 'inactive: the token answers nothing, even before it is revoked');

  const spy = killSpy();
  const report = suspendPluginWork('acme', 'disabled', spy.kill);
  assert.deepEqual(new Set(spy.killed.map((k) => k.id)), new Set([job, forRequest]));
  assert.ok(spy.killed.every((k) => /acme: the plugin was disabled/.test(k.detail ?? '')));
  assert.equal(dbApi.getApiTokenByHash(hashApiToken(jobToken)), undefined, 'its token is revoked');
  assert.ok(!spy.killed.some((k) => k.id === unrelated));
  for (const id of [pending, running]) {
    assert.equal(dbApi.getTask(id)!.status, 'BLOCKED');
    assert.equal(codeOf(id), 'plugin_inactive');
  }
  assert.equal(dbApi.getTask(foreign)!.status, 'PENDING', 'another plugin\'s task is untouched');
  assert.equal(getTriggerRow(r.id)!.enabled, 0);
  assert.equal(getTriggerRow(t.id)!.enabled, 0);
  assert.ok(getTriggerRow(t.id)!.next_run_at, 'paused, not reset: the schedule stays');
  assert.equal(getTriggerRow(otherRoutine.id)!.enabled, 1);
  assert.deepEqual(new Set(report.tasks), new Set([pending, running]));
  assert.deepEqual(report.routines, [r.id]);
  assert.deepEqual(report.triggers, [t.id]);

  const again = suspendPluginWork('acme', 'disabled', killSpy().kill);
  assert.deepEqual({ ...again, missions: [] }, { tasks: [], missions: [], routines: [], triggers: [] }, 'run twice, nothing left to do');
});

test('a token minted while the plugin is inactive answers nothing either', () => {
  resetPluginActivity();
  settlePluginTree([], ['gone']);
  const job = mission('plugin:gone');
  assert.equal(live(issueMissionApiToken(job)), undefined);
});

test('active again: what was held or paused comes back, not what a person decided meanwhile', () => {
  resetPluginActivity();
  settlePluginTree(['back'], ['back']);
  const held = task('plugin:back');
  const movedByHand = task('plugin:back');
  const paused = routine('plugin:back');
  const touched = routine('plugin:back');
  const offByHand = routine('plugin:back', false);
  const pausedTrigger = trigger('plugin:back');

  settlePluginTree([], ['back']);
  suspendPluginWork('back', 'unlicensed', killSpy().kill);
  // A person re-blocks one task with a reason of their own, and edits a routine.
  dbApi.updateTaskStatus(movedByHand, 'BLOCKED', { blockedReason: 'wait for the client', byPerson: true });
  db.prepare('UPDATE triggers SET name = ?, updated_at = updated_at + 1000 WHERE id = ?').run('renamed', touched.id);

  const change = settlePluginTree(['back'], ['back']);
  assert.deepEqual(change.activated, ['back']);
  const resumed = resumePluginWork('back');
  assert.deepEqual(resumed.tasks, [held]);
  assert.equal(dbApi.getTask(held)!.status, 'PENDING');
  assert.equal(dbApi.getTask(held)!.blocked_reason, null);
  assert.equal(dbApi.getTask(movedByHand)!.status, 'BLOCKED', 'a task a person re-blocked stays so');
  assert.equal(getTriggerRow(paused.id)!.enabled, 1);
  assert.ok((getTriggerRow(paused.id)!.next_run_at ?? 0) > Date.now(), 'its next run is computed again');
  assert.equal(getTriggerRow(pausedTrigger.id)!.enabled, 1);
  assert.equal(getTriggerRow(touched.id)!.enabled, 0, 'changed by a person during the pause: left as it is');
  assert.equal(getTriggerRow(offByHand.id)!.enabled, 0, 'switched off by a person before: stays off');
  assert.deepEqual(resumePluginWork('back'), { tasks: [], routines: [], triggers: [] }, 'nothing is resumed twice');
});

test('the dispatcher holds a task of an inactive plugin, and lets it wait while the plugins load', () => {
  resetPluginActivity();
  expectPluginTree();
  const waiting = task('plugin:boot');
  assert.equal(pluginHold(dbApi.getTask(waiting)!), true, 'loading: it does not start');
  assert.equal(dbApi.getTask(waiting)!.status, 'PENDING', 'and is not blocked either');

  settlePluginTree([], ['boot']);
  assert.equal(pluginHold(dbApi.getTask(waiting)!), true);
  assert.equal(dbApi.getTask(waiting)!.status, 'BLOCKED');
  assert.equal(codeOf(waiting), 'plugin_inactive');

  settlePluginTree(['boot'], ['boot']);
  assert.equal(pluginHold(dbApi.getTask(task('plugin:boot'))!), false, 'active: it may start');
  assert.equal(pluginHold(dbApi.getTask(task(null))!), false, 'not a plugin\'s task: not its business');
});

test('work a plugin started for an account through a link is held and stopped with the plugin, and comes back with it', () => {
  resetPluginActivity();
  settlePluginTree(['relay', 'other'], ['relay', 'other']);
  const holder = randomUUID();
  // Owned by the account, not by the plugin: only the link in its source ties it to the plugin.
  const linkedTask = (plugin: string, status: 'PENDING' | 'IN_PROGRESS' = 'PENDING') => {
    const id = task(holder, status);
    dbApi.setTaskSourceMeta(id, { account_link: randomUUID(), plugin });
    return id;
  };
  const queued = linkedTask('relay');
  const running = linkedTask('relay', 'IN_PROGRESS');
  const review = randomUUID();
  dbApi.createTask(review, 'review of the linked work', 'worker', { type: 'review', ownerUserId: holder, parentTaskId: queued });
  const foreign = linkedTask('other');
  const own = task(holder);
  // Started directly through the link (the plugin's channel, the account as owner), and the mission of the running task.
  const spawned = randomUUID();
  dbApi.createMission(spawned, 'worker', 'linked work', { channel: 'plugin:relay', meta: { account_link: randomUUID() } }, holder);
  const ofTask = mission(holder);
  db.prepare('UPDATE missions SET task_id = ? WHERE id = ?').run(running, ofTask);
  const unrelated = mission(holder);

  settlePluginTree(['other'], ['relay', 'other']);
  assert.equal(pluginHold(dbApi.getTask(queued)!), true, 'the dispatcher does not start it');
  const spy = killSpy();
  const report = suspendPluginWork('relay', 'disabled', spy.kill);
  assert.deepEqual(new Set(spy.killed.map((k) => k.id)), new Set([spawned, ofTask]));
  for (const id of [queued, running, review]) {
    assert.equal(dbApi.getTask(id)!.status, 'BLOCKED', id);
    assert.equal(codeOf(id), 'plugin_inactive');
    assert.equal(dbApi.getTask(id)!.owner_user_id, holder, 'still the account\'s');
  }
  assert.ok(report.tasks.includes(review), 'the chain after a linked task is the plugin\'s work too');
  assert.equal(dbApi.getTask(foreign)!.status, 'PENDING', 'another plugin\'s link is untouched');
  assert.equal(dbApi.getTask(own)!.status, 'PENDING', 'the account\'s own task is untouched');
  assert.equal(pluginHold(dbApi.getTask(own)!), false);
  assert.ok(!spy.killed.some((k) => k.id === unrelated));

  settlePluginTree(['relay', 'other'], ['relay', 'other']);
  const resumed = resumePluginWork('relay');
  assert.deepEqual(new Set(resumed.tasks), new Set([queued, running, review]));
  assert.equal(dbApi.getTask(queued)!.status, 'PENDING');
  assert.equal(pluginHold(dbApi.getTask(queued)!), false, 'active again: it may start');
});

test('a plugin approved by hand, then disabled, spawns nothing', () => {
  resetPluginActivity();
  resetPluginPolicyState();
  setConfig(TimonConfigSchema.parse({ pluginPolicy: { spawn: { approved: ['manual'] } } }));
  try {
    settlePluginTree(['manual'], ['manual']);
    assertSpawnAllowed('manual', Date.now(), 'ctx.routines');
    settlePluginTree([], ['manual']);
    assert.throws(() => assertSpawnAllowed('manual', Date.now(), 'ctx.routines'), /disabled or no longer covered by the licence/);
    assert.throws(() => assertSpawnApproved('manual', 'ctx.triggers.create'), /disabled or no longer covered by the licence/);
  } finally {
    resetConfig();
    resetPluginPolicyState();
  }
});

test('a restart with the plugin disabled starts nothing: its due routine waits, then pauses', async () => {
  resetPluginActivity();
  resetPluginPolicyState();
  setConfig(TimonConfigSchema.parse({ pluginPolicy: { spawn: { approved: ['sleepy'] } } }));
  try {
    // Left enabled and due by a daemon that stopped before this mechanism ran.
    const due = routine('plugin:sleepy');
    db.prepare('UPDATE triggers SET next_run_at = ? WHERE id = ?').run(Date.now() - 1_000, due.id);
    const queued = task('plugin:sleepy');
    const tasksBefore = dbApi.listTasks().length;

    expectPluginTree();
    await tickRoutines();
    assert.equal(dbApi.listTasks().length, tasksBefore, 'loading: the routine opens nothing');
    assert.ok((getTriggerRow(due.id)!.next_run_at ?? Infinity) <= Date.now(), 'and stays due for the next tick');
    assert.equal(pluginHold(dbApi.getTask(queued)!), true);

    const change = settlePluginTree([], ['sleepy']);
    assert.deepEqual(change.deactivated, ['sleepy'], 'the first pass names every installed plugin that is not active');
    suspendPluginWork('sleepy', 'disabled', killSpy().kill);
    assert.equal(getTriggerRow(due.id)!.enabled, 0);
    await tickRoutines();
    assert.equal(dbApi.listTasks().length, tasksBefore, 'settled: still nothing');
    assert.equal(dbApi.getTask(queued)!.status, 'BLOCKED');
  } finally {
    resetConfig();
    resetPluginPolicyState();
  }
});

test('removing the plugin ends the pause for good: listed, left off, its tasks no longer held', () => {
  resetPluginActivity();
  settlePluginTree(['leaving'], ['leaving']);
  const held = task('plugin:leaving');
  const paused = routine('plugin:leaving');
  settlePluginTree([], ['leaving']);
  suspendPluginWork('leaving', 'disabled', killSpy().kill);

  const removed = disablePluginAutomations('leaving');
  assert.deepEqual(removed.routines, [paused.id], 'what was paused is listed with what was switched off');
  assert.equal(codeOf(held), 'plugin_removed');
  assert.equal(dbApi.getTask(held)!.status, 'BLOCKED');

  settlePluginTree(['leaving'], ['leaving']);
  assert.deepEqual(resumePluginWork('leaving'), { tasks: [], routines: [], triggers: [] }, 'a reinstall resumes nothing');
  assert.equal(getTriggerRow(paused.id)!.enabled, 0);
});
