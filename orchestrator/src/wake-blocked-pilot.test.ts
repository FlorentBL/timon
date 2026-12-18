/**
 * A blocked task wakes the pilot of its series, not the instance's main agent.
 *
 * Incident of 29/11/2026: 23 code tasks of a series piloted by a live
 * `timon.main` mission were blocked at dispatch, before any mission ran them.
 * The recap resolved its recipient from the task mission's `parent_agent`,
 * found none, and went to the main agent (`acme.main`, another project's
 * orchestrator), which then requeued the tasks of a series it did not pilot.
 */
import './test-home.js';
import '../tests/helpers/paid-license.js';
import '../tests/helpers/no-load-gate.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
await import('../tests/helpers/claude-provider.js');

const { upsertAgent } = await import('./agent.js');
const { dbApi } = await import('./db.js');
const { handleTaskBlocked, recipientForTask } = await import('./wake.js');
const { MAIN_AGENT_KEY, mainAgentNameOrSeed } = await import('./main-agent.js');

const PILOT = 'series.pilot';
// The instance's main agent is another orchestrator, as `acme.main` was.
for (const name of [PILOT, 'instance.main']) {
  upsertAgent({
    name,
    system_prompt: 'Test agent.',
    config: { cwd: process.env.TIMON_HOME, backend: 'claude', skills: [], mcp_servers: [], memory_scope: 'NONE' },
  });
}
dbApi.setSetting(MAIN_AGENT_KEY, 'instance.main');

/** A pilot mission of `agent`, resumable in place when it has a session. */
function pilotMission(agent: string, resumable: boolean): string {
  const id = randomUUID();
  dbApi.createMission(id, agent, 'pilot of the series');
  if (resumable) dbApi.setMissionSession(id, `session-${id}`);
  return id;
}

/** A code task of the series `pilot` opened, blocked before any mission ran it. */
function blockedBeforeDispatch(pilot: string | null, seriesId: string | null = pilot): string {
  const id = randomUUID();
  dbApi.createTask(id, 'feat of the series', 'worker', { type: 'code', creatorMissionId: pilot, seriesId });
  dbApi.updateTaskStatus(id, 'BLOCKED', { blockedReason: 'Integration branch already exists' });
  return id;
}

type Recap = { id: string; to_mission: string | null; body: string };

/** The recaps about `taskId` in `agent`'s inbox, expired at once so the
 *  debounced flush finds nothing to deliver and never spawns. */
function takeRecaps(agent: string, taskId: string): Recap[] {
  const rows = dbApi.listInbox(agent, { limit: 500 }).flatMap((m) => {
    const p = JSON.parse(m.payload) as { kind?: string; task_id?: string; body?: string };
    return p.kind === 'wake_recap' && p.task_id === taskId ? [{ id: m.id, to_mission: m.to_mission, body: p.body ?? '' }] : [];
  });
  dbApi.expirePendingMessages(rows.map((r) => r.id));
  return rows;
}

test('a task blocked before dispatch wakes the live pilot of its series, in its mission', () => {
  const pilot = pilotMission(PILOT, true);
  const taskId = blockedBeforeDispatch(pilot);
  handleTaskBlocked(taskId, 'Integration branch already exists');

  const recaps = takeRecaps(PILOT, taskId);
  assert.equal(recaps.length, 1, 'the pilot hears of it once');
  assert.equal(recaps[0].to_mission, pilot, 'delivered into the pilot mission, not a fresh wake');
  assert.doesNotMatch(recaps[0].body, /main agent/);
  assert.equal(mainAgentNameOrSeed(), 'instance.main');
  assert.equal(takeRecaps('instance.main', taskId).length, 0, 'the main agent is not woken');
});

test('a remote task blocked before dispatch keeps its restriction on the system recap', () => {
  const taskId = blockedBeforeDispatch(pilotMission(PILOT, true));
  const peer = { machine: 'studio' };
  dbApi.setTaskRemoteOrigin(taskId, peer);
  handleTaskBlocked(taskId, 'Remote execution refused');
  const [recap] = takeRecaps(PILOT, taskId);
  assert.equal(dbApi.getMessage(recap.id)?.remote_origin, JSON.stringify(peer));
});

test('a pilot that cannot be resumed still names its agent', () => {
  const pilot = pilotMission(PILOT, false);
  const taskId = blockedBeforeDispatch(pilot);
  const recipient = recipientForTask(dbApi.getTask(taskId)!);
  assert.deepEqual(recipient, { agent: PILOT, toMission: null, standIn: '' });
});

test('the current pilot of the series wins when the task names none', () => {
  const pilot = pilotMission(PILOT, true);
  // A sibling carries the pilot; this task was created without one.
  dbApi.createTask(randomUUID(), 'sibling', 'worker', { type: 'code', creatorMissionId: pilot, seriesId: pilot });
  const taskId = blockedBeforeDispatch(null, pilot);
  assert.equal(recipientForTask(dbApi.getTask(taskId)!).agent, PILOT);
});

test('with no pilot left, the main agent hears of it and is told who piloted the series', () => {
  const pilot = pilotMission('deleted.pilot', true);
  const taskId = blockedBeforeDispatch(pilot);
  const main = mainAgentNameOrSeed();
  handleTaskBlocked(taskId, 'Integration branch already exists');

  const [recap] = takeRecaps(main, taskId);
  assert.ok(recap, 'the main agent stands in');
  assert.equal(recap.to_mission, null);
  assert.match(recap.body, /not as its pilot/);
  assert.match(recap.body, new RegExp(`series \`${pilot}\` is piloted by \`deleted\\.pilot\``));
  assert.match(recap.body, /no longer exists/);
});

test('a task outside any series says so to the main agent', () => {
  const taskId = blockedBeforeDispatch(null, null);
  const recipient = recipientForTask(dbApi.getTask(taskId)!);
  assert.equal(recipient.agent, mainAgentNameOrSeed());
  assert.match(recipient.standIn, /belongs to no series/);
});
