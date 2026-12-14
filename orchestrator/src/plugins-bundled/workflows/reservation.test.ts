import '../../test-home.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { mock, test } from 'node:test';
import express from 'express';

const { dbApi } = await import('../../db.js');
const { registerRoutes } = await import('./routes.js');
const { advance } = await import('../../workflows/engine.js');
const insertRun = dbApi.insertWorkflowRun.bind(dbApi);
// Route runs are supervised. Give the fixture an already-started coordinator
// so the real engine can advance without starting a model.
mock.method(dbApi, 'insertWorkflowRun', (row: Parameters<typeof insertRun>[0]) => insertRun({
  ...row,
  context: JSON.stringify({ ...JSON.parse(row.context), coordinatorMissionId: row.id }),
}));
async function settle(runId: string) {
  const deadline = performance.now() + 10_000;
  for (;;) {
    const row = dbApi.getWorkflowRun(runId)!;
    if (!['pending', 'running', 'waiting'].includes(row.status)) return row;
    assert.ok(performance.now() < deadline, `run did not settle: ${row.status}`);
    await advance(runId);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
const slug = 'reservation-test';
const wid = randomUUID();
const now = Date.now();
const definition = JSON.stringify({ schemaVersion: 1, nodes: [
  { id: 'start', type: 'trigger.manual', config: {} },
  { id: 'final', type: 'output', config: { template: 'livre' } },
], edges: [{ id: 'e', from: 'start', fromPort: 'out', to: 'final', toPort: 'in' }],
variables: [], settings: { maxParallel: 1, onError: 'fail' } });
dbApi.insertWorkflow({ id: wid, slug, name: 'Reservation witness', description: null, project: null,
  owner_user_id: null, draft: definition, published_version: null, enabled: 1, created_at: now,
  updated_at: now, agent_name: 'reservation-test' });
dbApi.insertWorkflowVersion({ workflow_id: wid, version: 1, definition, published_at: now, published_by: null });

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  if (req.header('x-test-operator') === 'yes') req.auth = { kind: 'daemon-token', isSuperadmin: true };
  next();
});
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/workflows`;
test.after(() => { server.closeAllConnections(); server.close(); });

async function send(run: string, version: number, input: object, operator = true) {
  const res = await fetch(`${base}/${wid}/run/${run}`, {
    method: 'PUT', headers: { 'content-type': 'application/json', 'x-test-operator': operator ? 'yes' : 'no' },
    body: JSON.stringify({ version, input }),
  });
  return { status: res.status, data: await res.json() };
}

test('lost acknowledgement and concurrent replays adopt the same run and one delivery', async () => {
  const run = randomUUID();
  const input = { file: 'LAB', details: { lot: 4, priorite: 'normale' } };
  const responses = await Promise.all([send(run, 1, input), send(run, 1, {
    details: { priorite: 'normale', lot: 4 }, file: 'LAB',
  })]);
  assert.deepEqual(responses.map(x => x.status).sort(), [200, 201]);
  assert.ok(responses.every(x => x.data.run.id === run));
  assert.deepEqual(JSON.parse(dbApi.getWorkflowRun(run)!.trigger), { kind: 'api', request_id: run });
  assert.equal((await send(run, 1, { file: 'different' })).status, 409);
  assert.equal((await send(run, 2, input)).status, 409);
  assert.equal((await send(run, 1, input, false)).status, 404);
  assert.deepEqual(dbApi.listWorkflowRuns(wid).map(r => r.id), [run]);
  const finished = await settle(run);
  assert.equal(finished.status, 'completed', finished.error ?? undefined);
  assert.equal(dbApi.listWorkflowRunNodes(run).filter(n => n.node_id === 'final' && n.status === 'ok').length, 1);
});

test('changed publication and incomplete database write leave no run', async (t) => {
  const run = randomUUID();
  assert.equal((await send(run, 2, {})).status, 409);
  assert.equal((await send('invalid', 1, {})).status, 400);
  const fail = t.mock.method(dbApi, 'insertWorkflowRunNode', () => { throw new Error('test interruption'); });
  assert.equal((await send(run, 1, {})).status, 400);
  assert.equal(dbApi.getWorkflowRun(run), undefined);
  assert.equal(dbApi.listWorkflowRunNodes(run).length, 0);
  fail.mock.restore();
  assert.equal((await send(run, 1, {})).status, 201);
  const finished = await settle(run);
  assert.equal(finished.status, 'completed', finished.error ?? undefined);
});

test('the existing POST endpoint still launches and completes a workflow', async () => {
  const res = await fetch(`${base}/${wid}/run`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-test-operator': 'yes' },
    body: JSON.stringify({ input: { file: 'LAB-POST' } }),
  });
  assert.equal(res.status, 201);
  const { run } = await res.json();
  assert.deepEqual(JSON.parse(run.trigger), { kind: 'api' });
  const finished = await settle(run.id);
  assert.equal(finished.status, 'completed', finished.error ?? undefined);
});
