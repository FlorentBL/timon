/**
 * The backends a Kanban pipeline's steps select take the grid of a task's own
 * overrides (`pipelineLlmRefusal`): a step runs unattended on what it names,
 * so `kanban-pipelines:manage`, delegable apart from
 * `agents:privileged-config`, must not select a backend the task routes would
 * refuse the same account. Judged three times, each against the account that
 * acts then:
 *  - the writer, when the pipeline is created, changed or duplicated;
 *  - the creator, when a task chooses the pipeline;
 *  - the task's owner, when the dispatcher freezes the pipeline for a chain
 *    (`blockIfPipelineDenied`), since it may have changed since the task was
 *    created and its writer may be someone else.
 * And the dispatcher reads the root's definition once, for its owner, and
 * freezes that very copy (`pendingRootDefinitionOf`, `assignTaskMission`).
 * A root whose user pipeline no longer resolves for its owner is blocked
 * before its spawn (`pendingRootOf`, `blockIfPipelineUnresolved`); only an old
 * row falls back to `full`.
 *
 * `npm test -- src/plugins-bundled/kanban/pipeline-llm-authority.test.ts`
 */
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-pipeline-llm-authority-'));
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
await import('../../../tests/helpers/paid-license.js');
const { mountOfficialProviders } = await import('../../../tests/helpers/official-providers.js');
await mountOfficialProviders();
const { createTestAccount, grantTestPermissions } = await import('../../../tests/helpers/accounts.js');
const { dbApi } = await import('../../db.js');
const { decodeDaemonMessage } = await import('../../daemon-message.js');
const { agentDir } = await import('../../paths.js');
const { createDaemonAuthMiddleware, ensureDaemonToken } = await import('../http/auth.js');
const { hashSessionToken, SESSION_COOKIE } = await import('../../users/session.js');
const { registerRoutes } = await import('./routes.js');
const { registerKanbanPipelineRoutes, KANBAN_PIPELINES_MANAGE } = await import('./kanban-pipeline-routes.js');
const { createKanbanPipeline, updateKanbanPipeline } = await import('../../kanban-pipelines.js');
const { blockIfPipelineDenied, blockIfPipelineUnresolved } = await import('../../dispatcher.js');
const { pendingRootDefinitionOf, pendingRootOf, userPipelineStepOf } = await import('../../user-pipeline-step.js');

for (const name of ['_main', 'worker']) {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'system-prompt.md'), 'test');
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify({ cwd: process.env.TIMON_HOME, ...(name === '_main' ? { role: 'orchestrator' } : {}) }));
}

const BASE = ['kanban:read', 'kanban:write', KANBAN_PIPELINES_MANAGE];
const boss = createTestAccount(dbApi, { email: 'boss@example.test', name: 'Boss', passwordHash: 'x', isSuperadmin: true });
// Writes pipelines, may not select a backend that cannot arbitrate tool uses.
const editor = createTestAccount(dbApi, { email: 'editor@example.test', name: 'Editor', passwordHash: 'x' });
// Same, and sees every task, so every pipeline: the selection is what refuses.
const lead = createTestAccount(dbApi, { email: 'lead@example.test', name: 'Lead', passwordHash: 'x' });
// Holds `agents:privileged-config`: may select any known backend.
const trusted = createTestAccount(dbApi, { email: 'trusted@example.test', name: 'Trusted', passwordHash: 'x' });
grantTestPermissions(dbApi, editor.id, BASE);
grantTestPermissions(dbApi, lead.id, [...BASE, 'tasks:read:all']);
grantTestPermissions(dbApi, trusted.id, [...BASE, 'tasks:read:all', 'agents:privileged-config']);

function sessionOf(userId: string): string {
  const raw = randomBytes(32).toString('hex');
  dbApi.createSession({ tokenHash: hashSessionToken(raw), userId, expiresAt: Date.now() + 3_600_000 });
  return `${SESSION_COOKIE}=${encodeURIComponent(raw)}`;
}
const daemonToken = ensureDaemonToken();
const CALLERS = {
  anonymous: {} as Record<string, string>,
  daemon: { authorization: `Bearer ${daemonToken}` },
  boss: { cookie: sessionOf(boss.id) },
  editor: { cookie: sessionOf(editor.id) },
  lead: { cookie: sessionOf(lead.id) },
  trusted: { cookie: sessionOf(trusted.id) },
};
type Caller = keyof typeof CALLERS;

const app = express();
app.use(createDaemonAuthMiddleware({ token: daemonToken, required: false }));
app.use(express.json());
registerRoutes(app);
registerKanbanPipelineRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
after(() => { server.closeAllConnections(); server.close(); });
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

type Json = Record<string, unknown> & { pipeline?: { id?: string; version?: number }; task?: { id: string }; reason?: string };
async function call(method: string, path: string, as: Caller, body?: unknown): Promise<{ status: number; json: Json; text: string }> {
  const headers: Record<string, string> = { ...CALLERS[as] };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(`${base}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { /* not JSON */ }
  return { status: r.status, json, text };
}

/** code → review → merge; `code` carries the LLM fields under test. */
function steps(code: Record<string, unknown> = {}): unknown[] {
  return [
    { id: 'code', kind: 'code', role: 'code', on: { pass: 'review' }, ...code },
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
}
const viewerOf = (id: string, isSuperadmin = false) => ({ id, isSuperadmin, permissions: dbApi.listPermissionsForUser(id) });
const noCatalogue = { checkModels: () => [] };

test('an anonymous write is refused before any step is judged', async () => {
  const r = await call('POST', '/api/kanban/pipelines', 'anonymous', { name: 'Anon', steps: steps({ backend: 'codex' }) });
  assert.equal(r.status, 401);
});

test('write: a restricted writer cannot select a sandbox backend, as a step backend or as its fallback', async () => {
  for (const code of [{ backend: 'codex' }, { fallbackBackend: 'codex' }]) {
    const name = `Restricted ${randomUUID().slice(0, 6)}`;
    const r = await call('POST', '/api/kanban/pipelines', 'editor', { name, steps: steps(code) });
    assert.equal(r.status, 403, r.text);
    assert.match(String(r.json.reason), /step code (backend|fallbackBackend): backend codex cannot arbitrate tool uses per call/);
    assert.ok(!dbApi.listKanbanPipelines().some((row) => row.name === name), 'nothing is stored');
  }
  // What the task route lets the same account pick passes.
  const ok = await call('POST', '/api/kanban/pipelines', 'editor', { name: 'Bridge flow', steps: steps({ backend: 'claude', fallbackBackend: 'none' }) });
  assert.equal(ok.status, 201, ok.text);
  // A change that adds one is refused, and the stored version does not move.
  const id = String(ok.json.pipeline?.id);
  const change = await call('PATCH', `/api/kanban/pipelines/${id}`, 'editor', { steps: steps({ fallbackBackend: 'codex' }) });
  assert.equal(change.status, 403, change.text);
  assert.equal(dbApi.getKanbanPipeline(id)?.version, 1);
});

test('write: the privileged permission, a superadmin and the operator may select one', async () => {
  for (const as of ['trusted', 'boss', 'daemon'] as const) {
    const r = await call('POST', '/api/kanban/pipelines', as, { name: `Sandbox ${as}`, steps: steps({ backend: 'codex' }) });
    assert.equal(r.status, 201, `${as}: ${r.text}`);
  }
});

test('write: duplicating a pipeline judges the copy against the duplicating account', async () => {
  const source = createKanbanPipeline({ id: 'boss-sandbox', name: 'Boss sandbox', steps: steps({ backend: 'codex' }) }, viewerOf(boss.id, true), noCatalogue);
  const r = await call('POST', `/api/kanban/pipelines/${source.definition.id}/duplicate`, 'lead', {});
  assert.equal(r.status, 403, r.text);
});

test('selection: a creator the override gate refuses the backend is refused the pipeline that selects it', async () => {
  const flow = createKanbanPipeline({ id: 'shared-sandbox', name: 'Shared sandbox', steps: steps({ fallbackBackend: 'codex' }) }, viewerOf(boss.id, true), noCatalogue);
  const body = { title: 'Part', agent_name: 'worker', type: 'research', pipeline: flow.definition.id };
  const refused = await call('POST', '/api/tasks', 'lead', body);
  assert.equal(refused.status, 403, refused.text);
  assert.match(String(refused.json.reason), /the chosen Kanban pipeline: step code fallbackBackend: backend codex cannot arbitrate/);
  const accepted = await call('POST', '/api/tasks', 'trusted', body);
  assert.equal(accepted.status, 201, accepted.text);
});

/** A root code task owned by `owner`, not started, naming `pipeline`. */
function root(pipeline: string, owner: string | null) {
  const id = randomUUID();
  dbApi.createTask(id, 'part', 'worker', { type: 'code', pipeline, ownerUserId: owner });
  return dbApi.getTask(id)!;
}

test('dispatch: a pipeline changed after the task was created is judged against the task\'s owner', () => {
  const flow = createKanbanPipeline({ id: 'editor-flow', name: 'Editor flow', steps: steps({ backend: 'claude' }) }, viewerOf(editor.id), noCatalogue);
  const task = root(flow.definition.id, editor.id);
  assert.equal(blockIfPipelineDenied(task, pendingRootDefinitionOf(task)!), false, 'as written, the owner may run it');
  // A superadmin edits it afterwards: the editor's task must not run on it.
  updateKanbanPipeline(flow.definition.id, { steps: steps({ backend: 'codex' }) }, viewerOf(boss.id, true), noCatalogue);
  assert.equal(blockIfPipelineDenied(task, pendingRootDefinitionOf(task)!), true);
  const blocked = dbApi.getTask(task.id)!;
  assert.equal(blocked.status, 'BLOCKED');
  assert.match(String(blocked.blocked_reason), /step code backend: backend codex cannot arbitrate/);
});

test('dispatch: an owner holding the permission, and a task with no owning account (the operator), run it', () => {
  const flow = createKanbanPipeline({ id: 'trusted-flow', name: 'Trusted flow', steps: steps({ backend: 'codex' }) }, viewerOf(trusted.id), noCatalogue);
  for (const owner of [trusted.id, null]) {
    const task = root(flow.definition.id, owner);
    assert.equal(blockIfPipelineDenied(task, pendingRootDefinitionOf(task)!), false);
    assert.equal(dbApi.getTask(task.id)!.status, 'PENDING');
  }
});

/** What the dispatcher does with a root about to start: blocks it when its
 *  pipeline no longer resolves, else hands on the definition it read. */
function dispatchRead(task: ReturnType<typeof root>) {
  const pending = pendingRootOf(task);
  if (pending && 'unresolvedPipelineId' in pending) blockIfPipelineUnresolved(task, pending.unresolvedPipelineId);
  return pending;
}

function assertBlockedUnresolved(taskId: string, pipelineId: string): void {
  const blocked = dbApi.getTask(taskId)!;
  assert.equal(blocked.status, 'BLOCKED');
  assert.match(String(blocked.blocked_reason), new RegExp(`Kanban pipeline "${pipelineId}" this task was created with no longer exists`));
  assert.equal(decodeDaemonMessage(blocked.blocked_reason_code)?.code, 'kanban_pipeline_unresolved');
  assert.equal(decodeDaemonMessage(blocked.blocked_reason_code)?.params.pipeline, pipelineId);
  assert.equal(blocked.started_at, null, 'never started');
  assert.equal(dbApi.getChainPipeline(taskId), undefined, 'no copy frozen');
}

test('dispatch: a task whose user pipeline was deleted before its first start is blocked, never run as full', () => {
  const flow = createKanbanPipeline({ id: 'deleted-flow', name: 'Deleted', steps: steps() }, viewerOf(editor.id), noCatalogue);
  const task = root(flow.definition.id, editor.id);
  assert.equal(pendingRootDefinitionOf(task)?.id, 'deleted-flow');
  dbApi.deleteKanbanPipeline(flow.definition.id);
  assert.deepEqual(dispatchRead(task), { unresolvedPipelineId: 'deleted-flow' });
  assert.equal(pendingRootDefinitionOf(task), null, 'nothing to freeze');
  assertBlockedUnresolved(task.id, 'deleted-flow');
});

test('dispatch: a pipeline the owner no longer sees blocks the task, even under the same id', () => {
  // Hidden from its owner: the account loses the permission it saw it through.
  const watcher = createTestAccount(dbApi, { email: 'watcher@example.test', name: 'Watcher', passwordHash: 'x' });
  grantTestPermissions(dbApi, watcher.id, [...BASE, 'tasks:read:all']);
  const shared = createKanbanPipeline({ id: 'hidden-flow', name: 'Hidden', steps: steps() }, viewerOf(editor.id), noCatalogue);
  const hidden = root(shared.definition.id, watcher.id);
  assert.equal(pendingRootDefinitionOf(hidden)?.id, 'hidden-flow');
  grantTestPermissions(dbApi, watcher.id, BASE);
  assert.deepEqual(dispatchRead(hidden), { unresolvedPipelineId: 'hidden-flow' });
  assertBlockedUnresolved(hidden.id, 'hidden-flow');

  // Deleted, then the id taken by another account with other steps.
  const flow = createKanbanPipeline({ id: 'replaced-flow', name: 'Replaced', steps: steps() }, viewerOf(editor.id), noCatalogue);
  const task = root(flow.definition.id, editor.id);
  dbApi.deleteKanbanPipeline(flow.definition.id);
  createKanbanPipeline({ id: 'replaced-flow', name: 'Someone else\'s', steps: steps({ backend: 'codex' }) }, viewerOf(trusted.id), noCatalogue);
  assert.deepEqual(dispatchRead(task), { unresolvedPipelineId: 'replaced-flow' });
  assert.equal(userPipelineStepOf(task), null, 'the other account\'s steps are never read');
  assertBlockedUnresolved(task.id, 'replaced-flow');
});

test('dispatch: an old row with no pipeline or an unknown legacy value still runs as full', () => {
  for (const pipeline of [null, 'FULL', '__proto__', '']) {
    const id = randomUUID();
    dbApi.createTask(id, 'part', 'worker', { type: 'code', pipeline, ownerUserId: editor.id });
    const task = dbApi.getTask(id)!;
    const pending = dispatchRead(task);
    assert.ok(pending && 'definition' in pending, `${String(pipeline)}: a definition`);
    assert.equal(pending.definition.id, 'full', String(pipeline));
    assert.equal(dbApi.getTask(id)!.status, 'PENDING', `${String(pipeline)}: not blocked`);
  }
});

test('dispatch: the copy the launch read is the copy frozen, whatever the live row says by then', () => {
  const flow = createKanbanPipeline({ id: 'frozen-flow', name: 'Frozen', steps: steps({ backend: 'claude' }) }, viewerOf(editor.id), noCatalogue);
  const task = root(flow.definition.id, editor.id);
  const read = pendingRootDefinitionOf(task)!;
  assert.equal(read.version, 1);
  // Edited while the launch prepares its worktree and its mission.
  updateKanbanPipeline(flow.definition.id, { steps: steps({ backend: 'codex' }) }, viewerOf(editor.id), noCatalogue);
  const missionId = randomUUID();
  dbApi.createMission(missionId, 'worker', 'part');
  dbApi.assignTaskMission(task.id, missionId, undefined, read);
  const frozen = dbApi.getChainPipeline(task.id)!;
  assert.equal(frozen.version, 1);
  assert.equal(userPipelineStepOf(dbApi.getTask(task.id)!)?.step.backend, 'claude', 'closing and chaining read the launch\'s copy');
  // Started: nothing is left to freeze.
  assert.equal(pendingRootDefinitionOf(dbApi.getTask(task.id)!), null);
});
