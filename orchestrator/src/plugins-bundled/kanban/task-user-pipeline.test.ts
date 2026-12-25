/**
 * Creating a task with a Kanban pipeline a person wrote (`POST /api/tasks`,
 * the route behind `timon task create` and `kanban_add`, and the promotion of
 * an idea): accepted when the creator sees the pipeline, refused when it is
 * unknown or someone else's, the two refusals worded alike so an id cannot be
 * probed, and without repeating the id that was sent. The built-ins are
 * accepted as before.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-task-user-pipeline-'));
await import('../../../tests/helpers/paid-license.js');
await import('../../../tests/helpers/claude-provider.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const { createTestAccount, grantTestPermissions } = await import('../../../tests/helpers/accounts.js');
const { dbApi } = await import('../../db.js');
const { agentDir } = await import('../../paths.js');
const { issueMissionApiToken } = await import('../../users/api-tokens.js');
const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes } = await import('./routes.js');
const { createKanbanPipeline } = await import('../../kanban-pipelines.js');

const OPERATOR = 'user-pipeline-operator';
for (const [name, config] of Object.entries({ _main: { role: 'orchestrator' }, worker: {} })) {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'system-prompt.md'), 'test');
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify({ cwd: process.env.TIMON_HOME, ...config }));
}

const alice = createTestAccount(dbApi, { email: 'alice@example.test', name: 'Alice', passwordHash: 'x' });
const bob = createTestAccount(dbApi, { email: 'bob@example.test', name: 'Bob', passwordHash: 'x' });
for (const user of [alice, bob]) grantTestPermissions(dbApi, user.id, ['kanban:read', 'kanban:write']);

const viewerOf = (id: string) => ({ id, isSuperadmin: false, permissions: dbApi.listPermissionsForUser(id) });
const steps = [
  { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' } },
  {
    id: 'review', kind: 'review', role: 'review', maxIterations: 2,
    output: { verdict: { type: 'enum', values: ['pass', 'changes_requested'] } },
    proof: [{ id: 'review_verdict', field: 'verdict', equals: 'pass' }],
    on: { pass: 'merge', fail: 'code' },
  },
  {
    id: 'merge', kind: 'merge', role: 'merge', terminal: true,
    output: { merged_sha: { type: 'git_sha' } }, proof: [{ id: 'merged_sha', field: 'merged_sha' }],
  },
];
const ALICE_FLOW = createKanbanPipeline({ id: 'alice-flow', name: 'Alice flow', steps }, viewerOf(alice.id), { checkModels: () => [] }).definition.id;

function missionOf(userId: string): string {
  const id = randomUUID();
  dbApi.createMission(id, '_main', 'pilot', undefined, userId);
  return issueMissionApiToken(id);
}
const CALLERS = {
  anonymous: null,
  operator: OPERATOR,
  alice: missionOf(alice.id),
  bob: missionOf(bob.id),
} as const;
type Caller = keyof typeof CALLERS;

const app = express();
app.use(createDaemonAuthMiddleware({ token: OPERATOR, required: true }));
app.use(express.json());
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
after(() => { server.closeAllConnections(); server.close(); });
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

async function create(as: Caller, pipeline: string | undefined): Promise<{ status: number; body: Record<string, unknown>; text: string }> {
  const bearer = CALLERS[as];
  const r = await fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify({ title: 'Part', agent_name: 'worker', type: 'research', ...(pipeline ? { pipeline } : {}) }),
  });
  const text = await r.text();
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* not JSON */ }
  return { status: r.status, body, text };
}

const pipelineOf = (body: Record<string, unknown>): unknown => (body.task as { pipeline?: unknown } | undefined)?.pipeline;

test('an anonymous request is refused before the pipeline is looked at', async () => {
  const r = await create('anonymous', ALICE_FLOW);
  assert.equal(r.status, 401);
});

test('the owner of a Kanban pipeline creates a task that names it', async () => {
  const r = await create('alice', ALICE_FLOW);
  assert.equal(r.status, 201, r.text);
  assert.equal(pipelineOf(r.body), ALICE_FLOW);
});

test('the operator, who sees every task, may name any Kanban pipeline', async () => {
  const r = await create('operator', ALICE_FLOW);
  assert.equal(r.status, 201, r.text);
  assert.equal(pipelineOf(r.body), ALICE_FLOW);
});

test('someone else\'s pipeline and an unknown one are refused alike, without the id', async () => {
  const hidden = await create('bob', ALICE_FLOW);
  const unknown = await create('bob', 'no-such-flow');
  for (const [r, id] of [[hidden, ALICE_FLOW], [unknown, 'no-such-flow']] as const) {
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'task_field_invalid');
    assert.match(String(r.body.error), /unknown pipeline/);
    assert.ok(!r.text.includes(id), 'the refused id is not repeated');
  }
  assert.equal(hidden.body.error, unknown.body.error, 'nothing tells a hidden pipeline from a missing one');
});

test('the built-ins are accepted as before', async () => {
  for (const pipeline of ['full', 'code-self', 'code-group']) {
    const r = await create('bob', pipeline);
    assert.equal(r.status, 201, r.text);
    assert.equal(pipelineOf(r.body), pipeline);
  }
});

test('a deleted pipeline can no longer be named', async () => {
  const flow = createKanbanPipeline({ id: 'short-lived', name: 'Short lived', steps }, viewerOf(alice.id), { checkModels: () => [] });
  assert.equal((await create('alice', flow.definition.id)).status, 201);
  dbApi.deleteKanbanPipeline(flow.definition.id);
  assert.equal((await create('alice', flow.definition.id)).status, 400);
});

// ── A step run by a named agent ─────────────────────────────────────────────

// A named agent runs only in its project's Git repository: both projects share one.
const REPO = join(process.env.TIMON_HOME!, 'repo');
execFileSync('git', ['init', '-q', REPO]);
for (const [name, project] of [['acme.tester', 'acme'], ['acme.builder', 'acme'], ['other.tester', 'other']] as const) {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'system-prompt.md'), 'test');
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify({ cwd: REPO, project }));
}
for (const slug of ['acme', 'other']) dbApi.upsertProject(slug, { cwd: REPO });
// The task's own agent works there too: a chain that names a step's agent
// keeps every task in the project's repository.
writeFileSync(join(agentDir('worker'), 'config.json'), JSON.stringify({ cwd: REPO }));
// One in another repository, for the refusal.
const FAR = join(process.env.TIMON_HOME!, 'far-repo');
execFileSync('git', ['init', '-q', FAR]);
mkdirSync(agentDir('far.worker'), { recursive: true });
writeFileSync(join(agentDir('far.worker'), 'system-prompt.md'), 'test');
writeFileSync(join(agentDir('far.worker'), 'config.json'), JSON.stringify({ cwd: FAR }));

const namedSteps = (review: string, code?: string) => steps.map((s) => (
  s.id === 'review' ? { ...s, agent: review } : s.id === 'code' && code ? { ...s, agent: code } : s));
const ACME_REVIEW = createKanbanPipeline({ id: 'acme-review', name: 'Acme review', steps: namedSteps('acme.tester') }, viewerOf(alice.id), { checkModels: () => [] }).definition.id;
const ACME_ALL = createKanbanPipeline({ id: 'acme-all', name: 'Acme all', steps: namedSteps('acme.tester', 'acme.builder') }, viewerOf(alice.id), { checkModels: () => [] }).definition.id;

async function createIn(pipeline: string, project: string | undefined, agent = 'worker'): Promise<{ status: number; body: Record<string, unknown>; text: string }> {
  const r = await fetch(`${base}/api/tasks`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${CALLERS.alice}` },
    body: JSON.stringify({ title: 'Part', agent_name: agent, type: 'code', pipeline, ...(project ? { project } : {}) }),
  });
  const text = await r.text();
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* not JSON */ }
  return { status: r.status, body, text };
}

test('a pipeline whose step names an agent of the task\'s project is accepted there', async () => {
  const r = await createIn(ACME_REVIEW, 'acme');
  assert.equal(r.status, 201, r.text);
  assert.equal((r.body.task as { project?: unknown }).project, 'acme');
});

test('elsewhere it is refused, naming the step, never the pipeline id that was sent', async () => {
  for (const project of ['other', undefined]) {
    const r = await createIn(ACME_REVIEW, project);
    assert.equal(r.status, 400, r.text);
    assert.equal(r.body.code, 'kanban_pipeline_unavailable');
    assert.match(String(r.body.error), /not available in this project: acme\.tester, who runs the review step, is not in this project/);
    assert.ok(!r.text.includes(ACME_REVIEW), 'the id sent is not repeated');
  }
});

test('with no project named, a named code agent decides the project, which the task records', async () => {
  const r = await createIn(ACME_ALL, undefined);
  assert.equal(r.status, 201, r.text);
  assert.equal((r.body.task as { project?: unknown }).project, 'acme', 'the dispatcher judges the chain against it later');
  // A pipeline with no named agent records nothing it was not asked.
  const plain = await createIn(ALICE_FLOW, undefined);
  assert.equal((plain.body.task as { project?: unknown }).project, null);
});

test('a task whose own agent works in another repository is refused, naming the step, never the agent', async () => {
  // The review and merge posts are vacant: they would fall to the task's agent.
  const r = await createIn(ACME_ALL, 'acme', 'far.worker');
  assert.equal(r.status, 400, r.text);
  assert.equal(r.body.code, 'kanban_pipeline_unavailable');
  assert.match(String(r.body.error), /not available in this project: the agent that would run the merge step works outside this project's Git repository/);
  assert.ok(!r.text.includes('far.worker'), 'the agent sent is not repeated');
  // A pipeline that names no agent keeps the core rule for a code task: an
  // agent with no folder in the project is refused as a workspace mismatch.
  const plain = await createIn(ALICE_FLOW, 'acme', 'far.worker');
  assert.equal(plain.status, 400, plain.text);
  assert.equal(plain.body.code, 'task_field_invalid');
});

test('a scoped mission may not hand a pipeline step to an agent it does not orchestrate', async () => {
  // A pilot whose delegation list holds the task's agent, not the step's.
  mkdirSync(agentDir('scoped.pilot'), { recursive: true });
  writeFileSync(join(agentDir('scoped.pilot'), 'system-prompt.md'), 'test');
  writeFileSync(join(agentDir('scoped.pilot'), 'config.json'), JSON.stringify({ cwd: process.env.TIMON_HOME, orchestrates: ['worker'] }));
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'scoped.pilot', 'pilot', undefined, alice.id);
  const token = issueMissionApiToken(missionId);
  const post = async (pipeline?: string) => {
    const r = await fetch(`${base}/api/tasks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ title: 'Part', agent_name: 'worker', type: 'code', project: 'acme', ...(pipeline ? { pipeline } : {}) }),
    });
    return { status: r.status, body: await r.json() as Record<string, unknown> };
  };
  const denied = await post(ACME_REVIEW);
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, 'orchestration_denied');
  assert.match(String(denied.body.error), /step review: agent "scoped\.pilot" does not orchestrate "acme\.tester"/);
  // The same mission may still create the task with a pipeline that names no agent.
  assert.equal((await post(ALICE_FLOW)).status, 201);
});
