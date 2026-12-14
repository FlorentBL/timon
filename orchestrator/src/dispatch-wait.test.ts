/**
 * A ready task the dispatcher holds says why (#195). Before, the only trace of
 * a deferred dispatch (machine load, live-mission cap, parallel-task cap, disk)
 * was a journal line: the task stayed a plain PENDING, and a held queue read as
 * a stalled one.
 *
 * The real dispatcher tick runs here against a parallel cap of one, already
 * taken; the reason then reaches the task routes and the health route, and
 * leaves the task once it starts or stops being held.
 */
import '../tests/helpers/no-load-gate.js';
import './test-home.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { after, beforeEach, test } from 'node:test';
import express from 'express';

process.env.TIMON_MAX_PARALLEL = '1';
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

// The task routes resolve each task's backend: a home with none answers 500.
await import('../tests/helpers/claude-provider.js');
const { dbApi } = await import('./db.js');
const { startDispatcher } = await import('./dispatcher.js');
const {
  DispatchWaitTick, clearDispatchWait, currentDispatchHold, dispatchWaitOf, resetDispatchWaits, setDispatchWaitInterval,
} = await import('./dispatch-wait.js');
const { registerRoutes } = await import('./plugins-bundled/kanban/routes.js');
const { createDaemonAuthMiddleware } = await import('./plugins-bundled/http/auth.js');

const settle = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));

function seed(status: 'PENDING' | 'IN_PROGRESS', opts: { deps?: string[] } = {}): string {
  const id = randomUUID();
  dbApi.createTask(id, `${status.toLowerCase()} task`, 'ghost-agent', { type: 'chore', deps: opts.deps });
  if (status === 'IN_PROGRESS') dbApi.updateTaskStatus(id, 'IN_PROGRESS');
  return id;
}

const app = express();
app.use(express.json());
app.use(createDaemonAuthMiddleware({ token: 'wait-test', required: true }));
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
after(() => server.close());
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const get = async (path: string): Promise<unknown> => {
  const res = await fetch(`${base}${path}`, { headers: { Authorization: 'Bearer wait-test' } });
  assert.equal(res.status, 200, await res.clone().text());
  return res.json();
};
type Row = { id: string; dispatch_wait?: { code: string; reason: string; since: number; current?: number; max?: number } };

beforeEach(() => resetDispatchWaits());

test('a tick held by the parallel cap puts its reason on the ready task, not on one still waiting on a dependency', async () => {
  const running = seed('IN_PROGRESS');
  const ready = seed('PENDING');
  const blocked = seed('PENDING', { deps: [running] });
  const stop = startDispatcher(3_600_000);
  try {
    await settle();
  } finally {
    stop();
  }

  const wait = dispatchWaitOf(dbApi.getTask(ready)!);
  assert.ok(wait, 'the ready task carries a reason');
  assert.equal(wait.code, 'max_parallel');
  assert.equal(wait.current, 1);
  assert.equal(wait.max, 1);
  assert.match(wait.reason, /parallel task cap reached \(1\/1 tasks running\)/);
  assert.equal(dispatchWaitOf(dbApi.getTask(blocked)!), null, 'a task held by its dependency waits for it, not for the machine');
  assert.equal(dispatchWaitOf(dbApi.getTask(running)!), null);
  assert.equal(dbApi.getTask(ready)?.status, 'PENDING', 'nothing started');
  assert.equal(currentDispatchHold()?.code, 'max_parallel', 'the whole queue is held');

  // Both routes a person or an agent reads: `timon task get` / `kanban_get`
  // and `timon task list` / `kanban_list` / the board.
  const one = (await get(`/api/tasks/${ready}`)) as { task: Row };
  assert.equal(one.task.dispatch_wait?.code, 'max_parallel');
  const list = (await get('/api/tasks')) as { tasks: Row[] };
  assert.equal(list.tasks.find((t) => t.id === ready)?.dispatch_wait?.code, 'max_parallel');
  assert.equal(list.tasks.find((t) => t.id === blocked)?.dispatch_wait, undefined);
  const full = (await get('/api/tasks?full=1')) as { tasks: Row[] };
  assert.equal(full.tasks.find((t) => t.id === ready)?.dispatch_wait?.code, 'max_parallel');

  dbApi.updateTaskStatus(running, 'DONE', { doneComment: 'done' });
  dbApi.updateTaskStatus(ready, 'DONE', { doneComment: 'done' });
  dbApi.updateTaskStatus(blocked, 'DONE', { doneComment: 'done' });
});

test('the reason keeps its start across ticks, restarts on a new reason and goes once nothing holds the task', () => {
  const load = { code: 'load' as const, reason: 'high load (load1=9.92 > threshold 5.40)', load1: 9.92, threshold: 5.4 };
  const first = new DispatchWaitTick();
  first.holdAll(load, ['t1']);
  first.publish(1_000);
  const second = new DispatchWaitTick();
  second.holdAll({ ...load, load1: 14.29 }, ['t1']);
  second.publish(61_000);
  const pending = { id: 't1', status: 'PENDING' as const };
  assert.equal(dispatchWaitOf(pending, 61_000)?.since, 1_000, 'same reason: the wait started at the first tick');
  assert.equal(dispatchWaitOf(pending, 61_000)?.load1, 14.29, 'the figures are the last tick\'s');
  assert.equal(currentDispatchHold(61_000)?.since, 1_000);

  const capped = new DispatchWaitTick();
  capped.holdAll({ code: 'global_cap', reason: 'global cap reached (4/4 live missions)', current: 4, max: 4 }, ['t1']);
  capped.publish(121_000);
  assert.equal(dispatchWaitOf(pending, 121_000)?.since, 121_000, 'another reason starts its own clock');

  assert.equal(dispatchWaitOf({ id: 't1', status: 'IN_PROGRESS' }, 121_000), null, 'a started task has no reason');
  clearDispatchWait('t1');
  assert.equal(dispatchWaitOf(pending, 121_000), null, 'the launch clears it at once');

  const freed = new DispatchWaitTick();
  freed.holdAll(load, ['t2']);
  freed.publish(200_000);
  new DispatchWaitTick().publish(260_000);
  assert.equal(dispatchWaitOf({ id: 't2', status: 'PENDING' }, 260_000), null, 'a tick that holds nothing clears the queue');
  assert.equal(currentDispatchHold(260_000), null);
});

test('a reason no tick confirms any more fades out (a stopped dispatcher)', () => {
  setDispatchWaitInterval(60_000);
  const tick = new DispatchWaitTick();
  tick.holdAll({ code: 'disk', reason: 'disk almost full' }, ['t3']);
  tick.publish(0);
  const pending = { id: 't3', status: 'PENDING' as const };
  assert.ok(dispatchWaitOf(pending, 180_000), 'three ticks of grace');
  assert.equal(dispatchWaitOf(pending, 180_001), null);
  assert.equal(currentDispatchHold(180_001), null);
});
