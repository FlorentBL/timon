/**
 * After Bob is removed from project X (TODO #1368, audit of 13/12/2026 § 4),
 * what runs or waits in his name on X ends, what he does on Y goes on:
 * a queued task, a routine's next occurrence, a trigger's task, a turn sent to
 * one of his missions and the missions still running. While no plugin names
 * the members (the Multi-user plugin reloading), nothing is blocked for good:
 * the work waits, running missions get the suspension's grace.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestAccount, grantTestPermissions } from '../tests/helpers/accounts.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
process.env.TIMON_LOAD_THRESHOLD = '1000';

await import('../tests/helpers/paid-license.js');
const { db, dbApi, setMissionProjectResolver, setTaskProjectResolver } = await import('./db.js');
const { decodeDaemonMessage } = await import('./daemon-message.js');
const { blockIfAgentOutsideProject, ownerHold } = await import('./dispatcher.js');
const { assertRoutineOwnerMayRun, createRoutine, tickRoutines } = await import('./routines.js');
const { runActions } = await import('./triggers/actions.js');
const { createProject } = await import('./projects.js');
const { onProjectMembershipChange, registerProjectMembershipSource } = await import('./users/project-access.js');
const { assertMissionProjectOpen, ProjectAccessEndedError } = await import('./users/project-work.js');
const { stopMissionsOutOfProject, SUSPENSION_GRACE_MS } = await import('./account-revocation.js');
import type { Trigger } from './triggers/store.js';

const root = createTestAccount(dbApi, { email: 'prw-root@example.com', name: 'Root', passwordHash: 'x', isSuperadmin: true });
function member(email: string) {
  const user = createTestAccount(dbApi, { email, name: email, passwordHash: 'x' });
  grantTestPermissions(dbApi, user.id, ['kanban:write', 'notify']);
  return user;
}
const alice = member('prw-alice@example.com');
const bob = member('prw-bob@example.com');

createProject('x', { name: 'X' });
createProject('y', { name: 'Y' });
dbApi.setProjectOwner('y', bob.id);

const projectOfAgent = (agent: string) => (agent === 'x.dev' ? 'x' : agent === 'y.dev' ? 'y' : null);
setTaskProjectResolver((project, agent) => project || projectOfAgent(agent));
setMissionProjectResolver((taskProject, _cwd, agent) => taskProject?.trim() || projectOfAgent(agent));

const memberships: Record<string, { project: string; role: 'reader' | 'contributor' | 'manager' }[]> = {
  [alice.id]: [{ project: 'x', role: 'contributor' }],
  [bob.id]: [{ project: 'x', role: 'contributor' }],
};
const changes: Array<string | undefined> = [];
onProjectMembershipChange((userId) => changes.push(userId));
let handle = registerProjectMembershipSource('acme-team', (userId) => memberships[userId] ?? []);

function task(ownerUserId: string, agent: string, project: string | null = null): string {
  const id = randomUUID();
  dbApi.createTask(id, 'queued work', agent, { type: 'chore', ownerUserId, project });
  return id;
}
function mission(ownerUserId: string, agent: string): string {
  const id = `m-${randomUUID()}`;
  dbApi.createMission(id, agent, 'work', undefined, ownerUserId);
  return id;
}
function trigger(ownerUserId: string, agent: string): Trigger {
  return {
    id: `trg-${randomUUID()}`, name: 'removal', enabled: true, filter: null, secret: null,
    actions: [{ type: 'task', agent, prompt: 'go' }],
    ownerUserId, createdBy: ownerUserId, creatorAgent: null, actingAgent: null, grants: ['kanban:write'],
    lastRunAt: null, nextRunAt: null, createdAt: 0, updatedAt: 0, source: 'event', slug: null, config: { event: 'task_done' },
  } as Trigger;
}
const runTrigger = (t: Trigger) => runActions(t, { body: {}, headers: {} }, { dryRun: true })[0]!;

const bobTaskX = task(bob.id, 'x.dev');
const bobTaskXByColumn = task(bob.id, 'helper', 'x');
const bobTaskY = task(bob.id, 'y.dev');
const aliceTaskX = task(alice.id, 'x.dev');
const bobMissionX = mission(bob.id, 'x.dev');
const bobMissionY = mission(bob.id, 'y.dev');
const aliceMissionX = mission(alice.id, 'x.dev');

test('a member of X runs his work on X: nothing is held', () => {
  assert.equal(ownerHold(dbApi.getTask(bobTaskX)!), false);
  assert.doesNotThrow(() => assertRoutineOwnerMayRun(bob.id, 'x.dev'));
  assert.equal(runTrigger(trigger(bob.id, 'x.dev')).ok, true);
  assert.doesNotThrow(() => assertMissionProjectOpen(dbApi.getMission(bobMissionX)));
  assert.equal(stopMissionsOutOfProject(Date.now(), () => 'killed'), 0);
});

test('removed from X: the plugin\'s change is heard by what runs in his name', () => {
  changes.length = 0;
  const killed: string[] = [];
  const stop = onProjectMembershipChange((userId) => {
    stopMissionsOutOfProject(Date.now(), (id) => { killed.push(id); return 'killed'; }, userId);
  });
  memberships[bob.id] = [];
  handle.invalidate(bob.id);
  stop();
  assert.deepEqual(changes, [bob.id]);
  assert.deepEqual(killed, [bobMissionX], 'his running mission of X stops at once, not his mission of Y nor Alice\'s');
});

test('removed from X: his queued tasks of X are blocked with the reason, Y\'s and Alice\'s go on', () => {
  assert.equal(ownerHold(dbApi.getTask(bobTaskX)!), true);
  const row = dbApi.getTask(bobTaskX)!;
  assert.equal(row.status, 'BLOCKED');
  assert.equal(decodeDaemonMessage(row.blocked_reason_code)?.code, 'task_owner_left_project');
  assert.equal(ownerHold(dbApi.getTask(bobTaskXByColumn)!), true, 'a task naming X itself, on a generic agent');
  assert.equal(ownerHold(dbApi.getTask(bobTaskY)!), false, 'his own project Y');
  assert.equal(ownerHold(dbApi.getTask(aliceTaskX)!), false, 'Alice still works on X');
  assert.equal(ownerHold(dbApi.getTask(task(root.id, 'x.dev'))!), false, 'a superadmin is never held');
});

test('removed from X: a task of Y handed to an agent that works in X is blocked right before its spawn', () => {
  // TODO #1383: `ownerHold` reads the task's project; the last guard reads
  // the project of the agent that will really run it.
  const onY = task(bob.id, 'x.dev', 'y');
  assert.equal(ownerHold(dbApi.getTask(onY)!), false, 'Y is his');
  assert.equal(blockIfAgentOutsideProject(dbApi.getTask(onY)!, 'x.dev'), true);
  const row = dbApi.getTask(onY)!;
  assert.equal(row.status, 'BLOCKED');
  assert.equal(decodeDaemonMessage(row.blocked_reason_code)?.code, 'task_owner_left_project');
  assert.equal(blockIfAgentOutsideProject(dbApi.getTask(task(bob.id, 'y.dev', 'y'))!, 'y.dev'), false);
  assert.equal(blockIfAgentOutsideProject(dbApi.getTask(task(alice.id, 'x.dev', 'y'))!, 'x.dev'), false, 'Alice still works on X');
});

test('removed from X: a routine and a trigger of his stop opening work on X', async () => {
  assert.throws(() => assertRoutineOwnerMayRun(bob.id, 'x.dev'), /may no longer launch work/);
  assert.doesNotThrow(() => assertRoutineOwnerMayRun(bob.id, 'y.dev'));
  const routine = createRoutine({ name: `r-${randomUUID().slice(0, 6)}`, agent_name: 'x.dev', prompt: 'Report.', cron_expr: '0 9 * * *', ownerUserId: bob.id });
  db.prepare('UPDATE triggers SET next_run_at = 1 WHERE id = ?').run(routine.id);
  await tickRoutines();
  assert.equal(dbApi.listTasks().filter((t) => t.routine_id === routine.id).length, 0, 'the occurrence is skipped');

  const onX = runTrigger(trigger(bob.id, 'x.dev'));
  assert.equal(onX.ok, false);
  assert.match(onX.error ?? '', /may no longer launch work on the task's project/);
  assert.equal(runTrigger(trigger(bob.id, 'y.dev')).ok, true);
});

test('removed from X: a turn sent to his mission of X is refused, Y\'s is not', () => {
  assert.throws(() => assertMissionProjectOpen(dbApi.getMission(bobMissionX)), ProjectAccessEndedError);
  assert.doesNotThrow(() => assertMissionProjectOpen(dbApi.getMission(bobMissionY)));
  assert.doesNotThrow(() => assertMissionProjectOpen(dbApi.getMission(aliceMissionX)));
});

test('lowered to reader of X: the same as removed for work, reading stays', () => {
  memberships[alice.id] = [{ project: 'x', role: 'reader' }];
  handle.invalidate(alice.id);
  assert.throws(() => assertMissionProjectOpen(dbApi.getMission(aliceMissionX)), ProjectAccessEndedError);
  assert.ok(dbApi.getMission(aliceMissionX, { id: alice.id, isSuperadmin: false }), 'she still reads her conversation');
  memberships[alice.id] = [{ project: 'x', role: 'contributor' }];
  handle.invalidate(alice.id);
});

test('no plugin names the members (a reload): work waits and running missions get the grace', () => {
  handle.release();
  const waiting = task(alice.id, 'x.dev');
  assert.equal(ownerHold(dbApi.getTask(waiting)!), true, 'it does not start');
  assert.equal(dbApi.getTask(waiting)!.status, 'PENDING', 'nothing was withdrawn: it is not blocked');
  assert.doesNotThrow(() => assertMissionProjectOpen(dbApi.getMission(aliceMissionX)), 'a turn is not refused during a reload');
  const start = Date.now();
  const kill = () => 'killed' as const;
  assert.equal(stopMissionsOutOfProject(start, kill), 0, 'a moment without a source stops nothing');
  assert.equal(stopMissionsOutOfProject(start + SUSPENSION_GRACE_MS - 1, kill), 0);
  assert.ok(stopMissionsOutOfProject(start + SUSPENSION_GRACE_MS, kill) >= 1, 'past the grace, the source still missing: it stops');

  handle = registerProjectMembershipSource('acme-team', (userId) => memberships[userId] ?? []);
  assert.equal(ownerHold(dbApi.getTask(waiting)!), false, 'the source back: Alice\'s task may start');
});
