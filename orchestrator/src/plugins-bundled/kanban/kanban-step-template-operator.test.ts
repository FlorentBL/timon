/**
 * The operator's step library: an install with no account yet, where the
 * daemon-token (the CLI) carries no user and writes as the synthetic
 * `daemon-token` id. A template and a pipeline it saves are read back as
 * the operator's (a superadmin): the pipeline resolves its template when it
 * is changed, offered, and started, instead of seeing only the built-ins.
 *
 * `npm test -- src/plugins-bundled/kanban/kanban-step-template-operator.test.ts`
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-kanban-step-template-operator-'));
await import('../../../tests/helpers/paid-license.js');
const { dbApi } = await import('../../db.js');
const { createDaemonAuthMiddleware, ensureDaemonToken } = await import('../http/auth.js');
const { registerKanbanPipelineRoutes } = await import('./kanban-pipeline-routes.js');
const { registerKanbanStepTemplateRoutes } = await import('./kanban-step-template-routes.js');
const { getKanbanPipelineForAccount, listKanbanPipelinesForAccount } = await import('../../kanban-pipelines.js');
const { unresolvedTemplateStep } = await import('../../kanban-step-templates.js');
const { pipelineUnavailable } = await import('../../pipeline-step-runner.js');
const { pendingRootOf } = await import('../../user-pipeline-step.js');
const { OPERATOR_VIEWER_ID } = await import('../../users/identity.js');

const daemonToken = ensureDaemonToken();
const app = express();
app.use(createDaemonAuthMiddleware({ token: daemonToken, required: false }));
app.use(express.json());
registerKanbanPipelineRoutes(app);
registerKanbanStepTemplateRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
after(() => { server.closeAllConnections(); server.close(); });
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

type Json = Record<string, unknown> & { template?: Record<string, unknown>; pipeline?: Record<string, unknown>; pipelines?: Record<string, unknown>[] };

async function operator(method: string, path: string, body?: unknown): Promise<{ status: number; json: Json; text: string }> {
  const headers: Record<string, string> = { authorization: `Bearer ${daemonToken}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(`${base}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { /* a non-JSON answer keeps an empty body */ }
  return { status: r.status, json, text };
}

const steps = (audit: Record<string, unknown> = {}) => [
  { id: 'code', template: 'code@1', on: { pass: 'audit' } },
  { id: 'audit', template: 'operator-audit', on: { pass: 'merge', fail: 'code' }, ...audit },
  { id: 'merge', template: 'merge@1', terminal: true },
];

test('with no account, the operator saves a template and a pipeline on it, then changes, offers and starts that pipeline', async () => {
  assert.equal(dbApi.countUsers(), 0, 'no account: the daemon-token carries no user');

  const template = await operator('POST', '/api/kanban/steps', {
    id: 'operator-audit', name: 'Operator audit', executor: 'agent', kind: 'review', instructions: 'Look for secrets.',
    output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
    proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
  });
  assert.equal(template.status, 201, template.text);
  assert.equal(template.json.template?.owner_user_id, OPERATOR_VIEWER_ID);

  const created = await operator('POST', '/api/kanban/pipelines', { id: 'operator-flow', name: 'Operator flow', steps: steps() });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.pipeline?.owner_user_id, OPERATOR_VIEWER_ID);

  // A change resolves the templates its owner sees: the operator's own.
  const changed = await operator('PATCH', '/api/kanban/pipelines/operator-flow', { steps: steps({ instructions: 'Only the API.' }) });
  assert.equal(changed.status, 200, changed.text);
  const audit = (changed.json.pipeline?.steps as Record<string, unknown>[])[1]!;
  assert.equal(audit.template, 'operator-audit@1');
  assert.equal(audit.instructions, 'Only the API.');

  // Offered and available: the series plan reads the pipelines as their owner.
  const read = getKanbanPipelineForAccount('operator-flow', OPERATOR_VIEWER_ID);
  assert.ok(read, 'the operator reads back the pipeline it saved');
  assert.ok(listKanbanPipelinesForAccount(OPERATOR_VIEWER_ID).some((p) => p.definition.id === 'operator-flow'));
  assert.equal(unresolvedTemplateStep(read.definition), null);
  assert.equal(pipelineUnavailable(read.definition, null), null);

  // The first start freezes it, whether the root names the operator or no owner.
  for (const owner of [OPERATOR_VIEWER_ID, null]) {
    const id = randomUUID();
    dbApi.createTask(id, 'part', 'worker', { type: 'code', pipeline: 'operator-flow', ownerUserId: owner });
    const pending = pendingRootOf(dbApi.getTask(id)!);
    assert.ok(pending && 'definition' in pending, `owner ${String(owner)}: ${JSON.stringify(pending)}`);
    assert.equal(pending.definition.steps[1]!.instructions, 'Only the API.');
  }
});
