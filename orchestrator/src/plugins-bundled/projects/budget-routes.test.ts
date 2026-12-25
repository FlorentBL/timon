/**
 * The project token budget (issue #87): the route's rights, the two thresholds
 * and their warnings told once per crossing, and the real dispatcher tick
 * holding a project at its ceiling then releasing it. Isolated TIMON_HOME, real
 * auth middleware, witness on :0; no mission is ever launched (the only ready
 * task is for an agent that does not exist, held before its launch).
 */
import '../../../tests/helpers/no-load-gate.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-project-budget-'));
await import('../../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const TOKEN = 'witness-daemon-token';
writeFileSync(join(process.env.TIMON_HOME, 'daemon-token'), TOKEN, { encoding: 'utf8', mode: 0o600 });

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerProjectBudgetRoutes } = await import('./budget-routes.js');
const { createProject, writeMeta, readMetaFile } = await import('../../projects.js');
const { db, dbApi } = await import('../../db.js');
const { projectBudget, setProjectBudget, sweepProjectBudgets } = await import('../../project-budget.js');
const { startDispatcher } = await import('../../dispatcher.js');
const { dispatchWaitOf } = await import('../../dispatch-wait.js');

const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json());
registerProjectBudgetRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.close(); });

const DAY = 86_400_000;
const NOW = Date.now();
const ROUTE = '/api/projects/lib/budget';

createProject('lib', { name: 'Library' });

async function call(method: string, path: string, body?: unknown, bearer?: string) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> };
}

let seq = 0;
/** One turn of `tokens` input tokens, `age` ago, by a task mission of `lib`. */
function spend(tokens: number, age = 1_000): void {
  const id = `m${seq += 1}`;
  dbApi.createTask(`task-${id}`, id, 'worker', { project: 'lib' });
  dbApi.updateTaskStatus(`task-${id}`, 'DONE', { doneComment: 'done' });
  dbApi.createMission(id, 'worker', 'work');
  db.prepare(`UPDATE missions SET task_id = ?, backend_override = 'claude' WHERE id = ?`).run(`task-${id}`, id);
  const row = dbApi.insertEvent(id, 'result', {
    type: 'result',
    // The cache is not counted, as `timon project usage` reports it apart.
    usage: { input_tokens: tokens, output_tokens: 0, cache_read_input_tokens: 1_000_000 },
  });
  db.prepare(`UPDATE events SET timestamp = ? WHERE id = ?`).run(NOW - age, row.id);
}

const alerts = () => db.prepare(`SELECT title, urgent FROM notifications WHERE title LIKE 'Token budget%' ORDER BY rowid`)
  .all() as { title: string; urgent: number }[];
const told = () => dbApi.getProjectRow('lib')?.budget_alert ?? null;

test('an anonymous caller is refused on every verb and nothing is written', async () => {
  const body = { tokens: 10, period: 'day' };
  assert.equal((await call('GET', ROUTE)).status, 401);
  assert.equal((await call('PUT', ROUTE, body)).status, 401);
  assert.equal((await call('DELETE', ROUTE)).status, 401);
  assert.equal((await call('PUT', ROUTE, body, 'wrong')).status, 401);
  assert.equal(projectBudget('lib'), null);
});

test('without a budget nothing is computed, held or told', async () => {
  spend(900);
  assert.equal(sweepProjectBudgets(NOW).size, 0);
  const r = await call('GET', ROUTE, undefined, TOKEN);
  assert.deepEqual(r.json, { project: 'lib', budget: null, used: null, reached: false });
  assert.deepEqual(alerts(), []);
});

test('set, read and refuse a bad value', async () => {
  const r = await call('PUT', ROUTE, { tokens: 2_000, period: 'week' }, TOKEN);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { project: 'lib', budget: { tokens: 2_000, period: 'week' }, used: 900, reached: false });
  for (const bad of [{ tokens: 0, period: 'week' }, { tokens: 1.5, period: 'week' }, { tokens: 5, period: 'month' }, { tokens: 5 }]) {
    assert.equal((await call('PUT', ROUTE, bad, TOKEN)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call('PUT', '/api/projects/nope/budget', { tokens: 5, period: 'day' }, TOKEN)).status, 404);
  assert.deepEqual(projectBudget('lib'), { tokens: 2_000, period: 'week' });
  // A later edit of the project's card keeps it.
  writeMeta('lib', { ...readMetaFile('lib'), name: 'Renamed' });
  assert.deepEqual(projectBudget('lib'), { tokens: 2_000, period: 'week' });
});

test('under 80 % nothing is told; 80 % and the ceiling are told once each', () => {
  assert.equal(sweepProjectBudgets(NOW).size, 0);
  assert.deepEqual(alerts(), []);

  spend(700); // 1600 of 2000 = 80 %
  assert.equal(sweepProjectBudgets(NOW).size, 0);
  sweepProjectBudgets(NOW);
  assert.deepEqual(alerts(), [{ title: 'Token budget at 80%: lib', urgent: 0 }]);
  assert.equal(told(), 80, 'stored, so a restart does not repeat it');

  spend(400); // 2000 of 2000
  assert.deepEqual([...sweepProjectBudgets(NOW).keys()], ['lib']);
  sweepProjectBudgets(NOW);
  assert.deepEqual(alerts().map((a) => a.title), ['Token budget at 80%: lib', 'Token budget reached: lib']);
  assert.equal(told(), 100);
});

test('the window freeing or a raised budget re-arms the warnings', () => {
  // A week later every turn has left the window.
  assert.equal(sweepProjectBudgets(NOW + 8 * DAY).size, 0);
  assert.equal(told(), 0);
  assert.equal(alerts().length, 2);
  // The same turns again in the window: a new crossing, straight to the ceiling.
  sweepProjectBudgets(NOW);
  assert.deepEqual(alerts().map((a) => a.title).slice(2), ['Token budget reached: lib']);
  setProjectBudget('lib', { tokens: 1_000_000, period: 'week' });
  assert.equal(sweepProjectBudgets(NOW).size, 0);
  assert.equal(told(), 0);
});

test('the dispatcher holds a ready task of a project at its ceiling, and lets it go when the budget changes', async () => {
  // A merge refused by its review gate would be BLOCKED: a plain task whose
  // agent does not exist is what shows the hold without launching anything.
  dbApi.createTask('held', 'held task', 'ghost-agent', { type: 'chore', project: 'lib' });
  setProjectBudget('lib', { tokens: 100, period: 'day' });
  const tick = async () => {
    const stop = startDispatcher(3_600_000);
    await new Promise((resolve) => setTimeout(resolve, 400));
    stop();
  };
  await tick();
  const wait = dispatchWaitOf(dbApi.getTask('held')!);
  assert.equal(wait?.code, 'project_budget_reached');
  assert.equal(wait?.max, 100);
  assert.equal(wait?.current, 2_000);
  assert.equal(dbApi.getTask('held')?.status, 'PENDING');

  setProjectBudget('lib', null);
  assert.equal(told(), null, 'a removed budget forgets what it told');
  await tick();
  assert.equal(dispatchWaitOf(dbApi.getTask('held')!), null);
  assert.notEqual(dbApi.getTask('held')?.status, 'PENDING', 'the dispatcher reached the task again');
});
