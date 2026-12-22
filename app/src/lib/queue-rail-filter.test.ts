import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_FILTER } from './kanban-filters';
import {
  QUEUE_RAIL_PROJECT_KEY, filterQueueByProject, readQueueRailProject, writeQueueRailProject,
} from './queue-rail-filter';

const projectByAgent = new Map<string, string | null>([
  ['alpha.coder', 'alpha'], ['beta.coder', 'beta'], ['loose', null],
]);
const tasks = [
  { id: 't1', agent_name: 'alpha.coder', status: 'IN_PROGRESS' },
  { id: 't2', agent_name: 'beta.coder', status: 'PENDING' },
  { id: 't3', agent_name: 'beta.coder', project: 'alpha', status: 'PENDING' },
  { id: 't4', agent_name: 'loose', status: 'IN_PROGRESS' },
  { id: 't5', agent_name: 'alpha.coder', status: 'DONE' },
  { id: 't6', agent_name: 'alpha.coder', status: 'BLOCKED' },
  { id: 't7', agent_name: 'missing', status: 'PENDING' },
  { id: 't8', agent_name: 'alpha.coder', project: 'beta', status: 'IN_PROGRESS' },
];

test('no project selected keeps only pending and in-progress Kanban tasks', () => {
  for (const slug of [null, ALL_FILTER]) {
    const out = filterQueueByProject(tasks, slug, projectByAgent);
    assert.deepEqual(out.running.map((task) => task.id), ['t1', 't4', 't8']);
    assert.deepEqual(out.queued.map((task) => task.id), ['t2', 't3', 't7']);
  }
});

test('a project uses the board rule for both task statuses', () => {
  const out = filterQueueByProject(tasks, 'alpha', projectByAgent);
  assert.deepEqual(out.running.map((task) => task.id), ['t1']);
  // t3 is created for alpha on an agent of beta: the task's own project wins.
  assert.deepEqual(out.queued.map((task) => task.id), ['t3']);
});

test('a selected project hides tasks of unassigned or missing agents', () => {
  const out = filterQueueByProject(tasks, 'beta', projectByAgent);
  assert.deepEqual(out.running.map((task) => task.id), ['t8']);
  assert.deepEqual(out.queued.map((task) => task.id), ['t2']);
});

test('SUG-0033: the choice is kept per browser and cleared on "all"', () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); },
  };
  assert.equal(readQueueRailProject(storage), ALL_FILTER);
  writeQueueRailProject(storage, 'alpha');
  assert.equal(data.get(QUEUE_RAIL_PROJECT_KEY), 'alpha');
  assert.equal(readQueueRailProject(storage), 'alpha');
  writeQueueRailProject(storage, ALL_FILTER);
  assert.equal(readQueueRailProject(storage), ALL_FILTER);
  assert.equal(readQueueRailProject(null), ALL_FILTER);
});

test('the rail reads the missions of its in-progress tasks only, once each', async () => {
  const { queueMissionIds } = await import('./queue-rail-filter');
  assert.deepEqual(queueMissionIds([
    { status: 'IN_PROGRESS', mission_id: 'm-sable' },
    { status: 'PENDING', mission_id: 'm-prune' },
    { status: 'IN_PROGRESS', mission_id: null },
    { status: 'IN_PROGRESS', mission_id: 'm-sable' },
    { status: 'DONE', mission_id: 'm-mousse' },
    { status: 'IN_PROGRESS', mission_id: 'm-indigo' },
  ]), ['m-sable', 'm-indigo']);
  assert.deepEqual(queueMissionIds([]), [], 'no task in progress: nothing to read');
});
