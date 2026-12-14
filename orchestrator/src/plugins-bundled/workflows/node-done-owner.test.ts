import '../../test-home.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';

const { dbApi } = await import('../../db.js');
const { registerRoutes } = await import('./routes.js');

const wid = randomUUID();
const now = Date.now();
const definition = JSON.stringify({ schemaVersion: 1, nodes: [
  { id: 'a', type: 'agent', config: { ref: 'witness', completion: 'explicit', retries: 1 } },
], edges: [], variables: [], settings: { maxParallel: 1, onError: 'fail' } });
dbApi.insertWorkflow({ id: wid, slug: 'node-done-owner', name: 'Owner witness', description: null, project: null,
  owner_user_id: null, draft: definition, published_version: 1, enabled: 1, created_at: now,
  updated_at: now, agent_name: 'node-done-owner' });
dbApi.insertWorkflowVersion({ workflow_id: wid, version: 1, definition, published_at: now, published_by: null });

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const missionId = req.header('x-test-mission');
  if (missionId) req.auth = { kind: 'mission', missionId } as typeof req.auth;
  next();
});
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/workflows`;
test.after(() => { server.closeAllConnections(); server.close(); });

const done = (runId: string, mission?: string) => fetch(`${base}/runs/${runId}/nodes/a/done`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(mission ? { 'x-test-mission': mission } : {}) },
  body: JSON.stringify({ output: { ok: true }, route: 'done' }),
});

function retriedRun() {
  const runId = randomUUID(); const first = randomUUID(); const second = randomUUID();
  dbApi.insertWorkflowRun({ id: runId, workflow_id: wid, version: 1, status: 'running', trigger: '{}', input: '{}',
    context: JSON.stringify({ input: {}, vars: {}, trigger: {}, nodes: {}, run: { id: runId, started_at: now } }),
    error: null, started_at: now, ended_at: null, owner_user_id: null, tokens_in: null, tokens_out: null, cost_usd: null });
  const base = { run_id: runId, node_id: 'a', input: null, output: null, error: null, taken_port: null, tokens_in: null, tokens_out: null };
  dbApi.insertWorkflowRunNode({ ...base, attempt: 1, status: 'error', mission_id: first, started_at: now, ended_at: now });
  dbApi.insertWorkflowRunNode({ ...base, attempt: 2, status: 'running', mission_id: second, started_at: now, ended_at: null });
  return { runId, first, second };
}

test('the mission of the current attempt owns a retried explicit node, an older one does not', async () => {
  const { runId, first, second } = retriedRun();
  assert.equal((await done(runId)).status, 401);
  assert.equal((await done(runId, first)).status, 403);
  assert.equal((await done(runId, randomUUID())).status, 403);
  assert.equal((await done(runId, second)).status, 200);
  assert.equal(dbApi.listWorkflowRunNodes(runId).find(n => n.attempt === 2)!.status, 'ok');
});
