/**
 * Missions bounded by project sharing (TODO #1368, audit of 13/12/2026 § 4):
 * Alice and Bob on X, Bob alone on Y, Chloe outside, Dave a reader of X who
 * holds `missions:read:all`, Erin holding `missions:read:all` and
 * `projects:access:all`.
 *
 * A conversation stays private to its owner even in a shared project: sharing
 * only BOUNDS what ownership and `:read:all` reach, never widens it. Read at
 * the database layer every route, search, statistic, stream and plugin façade
 * takes its missions from.
 */
import '../test-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

await import('../../tests/helpers/paid-license.js');
const { createTestAccount, grantTestPermissions } = await import('../../tests/helpers/accounts.js');
const { dbApi, missionsUnbounded, setMissionProjectResolver } = await import('../db.js');
const { createProject } = await import('../projects.js');
const { registerProjectMembershipSource } = await import('./project-access.js');
const { skillReadStats } = await import('../skill-reads.js');
type DbViewer = import('../db.js').DbViewer;

const root = createTestAccount(dbApi, { email: 'ms-root@test.local', name: 'Root', passwordHash: 'unused', isSuperadmin: true });
const alice = createTestAccount(dbApi, { email: 'ms-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'ms-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const chloe = createTestAccount(dbApi, { email: 'ms-chloe@test.local', name: 'Chloe', passwordHash: 'unused' });
const dave = createTestAccount(dbApi, { email: 'ms-dave@test.local', name: 'Dave', passwordHash: 'unused' });
const erin = createTestAccount(dbApi, { email: 'ms-erin@test.local', name: 'Erin', passwordHash: 'unused' });
grantTestPermissions(dbApi, dave.id, ['missions:read:all']);
grantTestPermissions(dbApi, erin.id, ['missions:read:all', 'projects:access:all']);

createProject('x', { name: 'X' });
createProject('y', { name: 'Y' });
dbApi.setProjectOwner('y', bob.id);

// The agent decides the project of a mission with no task: `x.dev` works on X, `y.dev` on Y.
setMissionProjectResolver((taskProject, _cwd, agent) =>
  taskProject?.trim() || (agent === 'x.dev' ? 'x' : agent === 'y.dev' ? 'y' : null));

function mission(id: string, owner: string, agent: string, prompt: string): string {
  dbApi.createMission(id, agent, prompt, undefined, owner);
  return id;
}
const M = {
  aliceX: mission('m-alice-x', alice.id, 'x.dev', 'alice works on x'),
  bobX: mission('m-bob-x', bob.id, 'x.dev', 'bob works on x'),
  bobY: mission('m-bob-y', bob.id, 'y.dev', 'bob works on secret yproject'),
  // A generic agent with a task of Y: the task's project wins.
  bobYByTask: mission('m-bob-y-task', bob.id, 'helper', 'bob task on y'),
  chloeNone: mission('m-chloe-none', chloe.id, 'helper', 'chloe alone'),
};
dbApi.createTask('t-y', 'card on y', 'helper', { ownerUserId: bob.id, project: 'y' });
dbApi.setMissionLineage(M.bobYByTask, { taskId: 't-y' });
for (const id of Object.values(M)) dbApi.insertEvent(id, 'assistant', { text: `event of ${id}` });

const viewers: Record<string, DbViewer> = {
  alice: { id: alice.id, isSuperadmin: false },
  bob: { id: bob.id, isSuperadmin: false },
  chloe: { id: chloe.id, isSuperadmin: false },
  dave: { id: dave.id, isSuperadmin: false, permissions: ['missions:read:all'] },
  erin: { id: erin.id, isSuperadmin: false, permissions: ['missions:read:all', 'projects:access:all'] },
  root: { id: root.id, isSuperadmin: true },
};
const ALL = Object.values(M).sort();

/** Every read of missions, one rule: the single read, the batch, the list, the activity strip. */
function missionsOf(who: string): string[] {
  const viewer = viewers[who];
  const listed = dbApi.listMissions(100, undefined, undefined, viewer).map((m) => m.id).sort();
  const single = ALL.filter((id) => dbApi.getMission(id, viewer) !== undefined);
  assert.deepEqual(single, listed, `${who}: getMission and listMissions disagree`);
  assert.deepEqual([...dbApi.readableMissionIds(ALL, viewer)].sort(), listed, `${who}: readableMissionIds disagrees`);
  assert.deepEqual(dbApi.listMissionRowsByIds(ALL, viewer).map((m) => m.id).sort(), listed, `${who}: listMissionRowsByIds disagrees`);
  assert.deepEqual(dbApi.listActiveMissions(0, viewer).map((m) => m.id).sort(), listed, `${who}: the activity strip disagrees`);
  return listed;
}

function searched(who: string, query: string): string[] {
  return [...new Set(dbApi.searchMissions({ q: query, viewer: viewers[who] }).map((h) => h.mission_id))].sort();
}

const memberships: Record<string, { project: string; role: 'reader' | 'contributor' | 'manager' }[]> = {
  [alice.id]: [{ project: 'x', role: 'contributor' }],
  [bob.id]: [{ project: 'x', role: 'contributor' }],
  [dave.id]: [{ project: 'x', role: 'reader' }],
};
let handle: ReturnType<typeof registerProjectMembershipSource>;

test('before the install goes members-only, nothing changes: owners and read-all as before', () => {
  assert.deepEqual(missionsOf('alice'), [M.aliceX]);
  assert.deepEqual(missionsOf('dave'), ALL);
  assert.equal(missionsUnbounded(viewers.dave), true);
});

test('a conversation stays private in a shared project: Alice does not read Bob\'s mission of X', () => {
  handle = registerProjectMembershipSource('acme-team', (userId) => memberships[userId] ?? []);
  assert.deepEqual(missionsOf('alice'), [M.aliceX]);
  assert.deepEqual(missionsOf('bob'), [M.bobX, M.bobY, M.bobYByTask].sort());
  assert.deepEqual(missionsOf('chloe'), [M.chloeNone]);
});

test('missions:read:all is bounded by the projects: Dave reads X and the unattached, never Y', () => {
  assert.deepEqual(missionsOf('dave'), [M.aliceX, M.bobX, M.chloeNone].sort());
  assert.equal(missionsUnbounded(viewers.dave), false, 'Dave is no longer an unfiltered reader');
  assert.equal(dbApi.getMission(M.bobYByTask, viewers.dave), undefined, 'the task\'s project counts');
});

test('projects:access:all, a superadmin and the operator still read every mission', () => {
  assert.deepEqual(missionsOf('erin'), ALL);
  assert.deepEqual(missionsOf('root'), ALL);
  assert.deepEqual(dbApi.listMissions(100, undefined, undefined, null).map((m) => m.id).sort(), ALL);
  assert.equal(missionsUnbounded(viewers.erin), true);
});

test('the search names no mission of Y to Dave, by text or by id prefix', () => {
  assert.deepEqual(searched('dave', 'yproject'), []);
  assert.deepEqual(searched('bob', 'yproject'), [M.bobY]);
  assert.deepEqual(dbApi.findMissionsByIdPrefix({ prefix: 'm-bob-y', viewer: viewers.dave }), []);
});

test('the statistics count Dave\'s visible missions only', () => {
  const daveStats = dbApi.getStats(viewers.dave);
  const agents = daveStats.activeMissions.map((m) => m.id).sort();
  assert.ok(!agents.includes(M.bobY) && !agents.includes(M.bobYByTask), 'no running mission of Y');
  assert.ok(!daveStats.activityByAgent.some((row) => row.agent === 'y.dev'), 'no activity of Y\'s agent');
  const days = Array.from({ length: 7 }, (_, i) => Date.now() - (6 - i) * 86_400_000);
  assert.ok(!dbApi.missionStartsByDay(days, viewers.dave).some((row) => row.agent_name === 'y.dev'));
  assert.equal(skillReadStats('y.dev', viewers.dave).missions, 0);
  assert.equal(skillReadStats('y.dev', viewers.bob).missions, 1);
});

test('removed from X, Bob loses X\'s conversations, his own included; Y stays; the rows stay', () => {
  memberships[bob.id] = [];
  handle.invalidate(bob.id);
  assert.deepEqual(missionsOf('bob'), [M.bobY, M.bobYByTask].sort());
  assert.equal(dbApi.getMission(M.bobX)?.owner_user_id, bob.id, 'the conversation keeps its owner');
  assert.ok(dbApi.getMission(M.bobX, viewers.erin), 'an auditor still reads it');
});
