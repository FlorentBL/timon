/**
 * A strict routine (`strict_agent`) opens tasks that run on the agent it names
 * or not at all: the roles.json pin that sends chore to another agent no longer
 * applies. Its agent is judged as the dispatcher judges a strict task, at the
 * save (a 400 the caller reads) and again at each tick (a failed delivery, no
 * task left BLOCKED at every occurrence). The project orchestrator is accepted.
 *
 * Real auth middleware, isolated TIMON_HOME, witness on :0.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-routine-strict-'));
await import('../../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const TOKEN = 'witness-daemon-token';
writeFileSync(join(process.env.TIMON_HOME, 'daemon-token'), TOKEN, { encoding: 'utf8', mode: 0o600 });

await import('../../../tests/helpers/claude-provider.js');
const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { registerRoutes: registerRoutineRoutes } = await import('./routes.js');
const { registerRoutes: registerTriggerRoutes } = await import('../triggers/routes.js');
const { dbApi } = await import('../../db.js');
const { agentDir } = await import('../../paths.js');
const { writeRoles } = await import('../../projects.js');
const { previewTaskRouting } = await import('../../dispatcher.js');
const { tickRoutines } = await import('../../routines.js');
const { listDeliveries } = await import('../../triggers/store.js');
const { SESSION_COOKIE, hashSessionToken, issueSessionToken } = await import('../../users/session.js');

const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerRoutineRoutes(app);
registerTriggerRoutes(app);

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address() as AddressInfo;
const base = `http://127.0.0.1:${port}`;
test.after(() => { server.closeAllConnections(); server.close(); });

type Caller = { cookie: string } | null;
type Result = { status: number; json: Record<string, unknown> };

async function call(method: string, path: string, caller: Caller, body?: unknown): Promise<Result> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (caller) headers.cookie = caller.cookie;
  const res = await fetch(`${base}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try { json = text ? JSON.parse(text) as Record<string, unknown> : {}; } catch { json = { raw: text }; }
  return { status: res.status, json };
}

const setup = await call('POST', '/api/auth/setup', null, { email: 'admin@example.com', name: 'Admin', password: 'admin-secret' });
assert.equal(setup.status, 201);
const adminId = (setup.json as { user: { id: string } }).user.id;
const sessionToken = issueSessionToken();
dbApi.createSession({
  tokenHash: hashSessionToken(sessionToken),
  userId: adminId,
  expiresAt: Date.now() + 3_600_000,
  userAgent: null,
  createdAt: Date.now(),
});
const person: Caller = { cookie: `${SESSION_COOKIE}=${sessionToken}` };

const PROJECT = 'pilotco';
const projectCwd = mkdtempSync(join(tmpdir(), 'timon-routine-strict-project-'));
dbApi.upsertProject(PROJECT, { cwd: projectCwd });

function agent(name: string, config: Record<string, unknown>): void {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify({ cwd: projectCwd, project: PROJECT, ...config }));
  writeFileSync(join(agentDir(name), 'system-prompt.md'), 'Test agent.');
}

agent('pilotco.main', { role: 'orchestrator' });
agent('pilotco.ops', { role: 'ops' });
agent('pilotco.dev', { role: 'coder' });
agent('pilotco.helper', {});
// Chore is pinned to the ops agent, as on the maintainers' install.
writeRoles(PROJECT, { chore: { agent: 'pilotco.ops' } });

const routine = (agentName: string, extra: Record<string, unknown> = {}) => ({
  name: 'Nightly', agent_name: agentName, prompt: 'Plan the night.', cron_expr: '0 1 * * *', task_type: 'chore', ...extra,
});

type Saved = { id: string; strict_agent: number };

test('anonymous is refused before anything is read', async () => {
  const before = dbApi.listRoutines().length;
  assert.equal((await call('POST', '/api/routines', null, routine('pilotco.main', { strict_agent: true }))).status, 401);
  assert.equal((await call('PUT', '/api/routines/whatever', null, { strict_agent: true })).status, 401);
  assert.equal(dbApi.listRoutines().length, before);
});

test('a strict routine on the project orchestrator is saved strict', async () => {
  const r = await call('POST', '/api/routines', person, routine('pilotco.main', { strict_agent: true }));
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const row = r.json.routine as Saved;
  assert.equal(row.strict_agent, 1);
  assert.equal(dbApi.getRoutine(row.id)?.strict_agent, 1);
});

test('a routine is not strict by default', async () => {
  const r = await call('POST', '/api/routines', person, routine('pilotco.main'));
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal((r.json.routine as Saved).strict_agent, 0);
});

test('a strict_agent that is not a boolean is a 400 naming the field', async () => {
  const r = await call('POST', '/api/routines', person, routine('pilotco.main', { strict_agent: 'yes' }));
  assert.equal(r.status, 400, JSON.stringify(r.json));
  assert.match(String(r.json.error), /strict_agent/);
});

test('a strict routine on an agent that holds another role is refused at the save', async () => {
  const before = dbApi.listRoutines().length;
  const r = await call('POST', '/api/routines', person, routine('pilotco.dev', { strict_agent: true }));
  assert.equal(r.status, 400, JSON.stringify(r.json));
  assert.equal(r.json.code, 'routine_strict_agent_refused');
  assert.match(String(r.json.error), /holds the coder role/);
  assert.equal(dbApi.listRoutines().length, before, 'nothing was saved');
});

test('making a routine strict, or moving a strict one, judges its agent again', async () => {
  const created = await call('POST', '/api/routines', person, routine('pilotco.dev'));
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const id = (created.json.routine as Saved).id;
  const refused = await call('PUT', `/api/routines/${id}`, person, { strict_agent: true });
  assert.equal(refused.status, 400, JSON.stringify(refused.json));
  assert.equal(dbApi.getRoutine(id)?.strict_agent, 0);
  const moved = await call('PUT', `/api/routines/${id}`, person, { strict_agent: true, agent_name: 'pilotco.main' });
  assert.equal(moved.status, 200, JSON.stringify(moved.json));
  assert.equal(dbApi.getRoutine(id)?.strict_agent, 1);
  const back = await call('PUT', `/api/routines/${id}`, person, { agent_name: 'pilotco.dev' });
  assert.equal(back.status, 400, JSON.stringify(back.json));
  assert.equal(dbApi.getRoutine(id)?.agent_name, 'pilotco.main');
  const lifted = await call('PUT', `/api/routines/${id}`, person, { strict_agent: false });
  assert.equal(lifted.status, 200, JSON.stringify(lifted.json));
  assert.equal(dbApi.getRoutine(id)?.strict_agent, 0);
});

test('the Triggers route sets a routine\'s strict flag on its column, judged the same way', async () => {
  const created = await call('POST', '/api/routines', person, routine('pilotco.dev'));
  const id = (created.json.routine as Saved).id;
  const action = { type: 'task', prompt: 'Plan the night.', task_type: 'chore', raw: true };
  const refused = await call('PATCH', `/api/triggers/${id}`, person, { actions: [{ ...action, agent: 'pilotco.dev', strict_agent: true }] });
  assert.equal(refused.status, 400, JSON.stringify(refused.json));
  assert.equal(refused.json.code, 'routine_strict_agent_refused');
  assert.equal(dbApi.getRoutine(id)?.strict_agent, 0);
  const moved = await call('PATCH', `/api/triggers/${id}`, person, { actions: [{ ...action, agent: 'pilotco.main', strict_agent: true }] });
  assert.equal(moved.status, 200, JSON.stringify(moved.json));
  const row = dbApi.getRoutine(id)!;
  assert.equal(row.strict_agent, 1);
  assert.equal(row.agent_name, 'pilotco.main');
  const stored = (moved.json.trigger as { actions: Array<Record<string, unknown>> }).actions[0]!;
  assert.equal('strict_agent' in stored, false, 'kept out of the stored action');
  const back = await call('PATCH', `/api/triggers/${id}`, person, { actions: [{ ...action, agent: 'pilotco.dev' }] });
  assert.equal(back.status, 400, JSON.stringify(back.json));
});

test('the tick opens a strict task that runs on the orchestrator, pin or not', async () => {
  const r = await call('POST', '/api/routines', person, routine('pilotco.main', { strict_agent: true, name: 'Tick strict' }));
  const id = (r.json.routine as Saved).id;
  dbApi.markRoutineRun(id, 0, Date.now() - 1_000);
  await tickRoutines();
  const tasks = dbApi.listTasksByRoutine(id);
  assert.equal(tasks.length, 1);
  const task = tasks[0]!;
  assert.equal(task.strict_agent, 1);
  const routing = previewTaskRouting(task);
  assert.equal(routing.agent, 'pilotco.main');
  assert.equal(routing.unroutable, undefined);
});

test('a strict routine whose agent took another role fails its delivery instead of opening a task', async () => {
  const r = await call('POST', '/api/routines', person, routine('pilotco.helper', { strict_agent: true, name: 'Helper strict' }));
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const id = (r.json.routine as Saved).id;
  agent('pilotco.helper', { role: 'coder' });
  const due = Date.now() - 1_000;
  dbApi.markRoutineRun(id, 0, due);
  await tickRoutines();
  assert.equal(dbApi.listTasksByRoutine(id).length, 0, 'no task left blocked');
  const delivery = listDeliveries(id)[0];
  assert.equal(delivery?.status, 'error');
  assert.match(String(delivery?.reason), /strict agent/);
  assert.ok((dbApi.getRoutine(id)?.next_run_at ?? 0) > due, 'the next run moved on: no retry loop');
});

test('testing a strict routine for real opens the strict task the tick would', async () => {
  const r = await call('POST', '/api/routines', person, routine('pilotco.main', { strict_agent: true, name: 'Test strict' }));
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const id = (r.json.routine as Saved).id;
  const dry = await call('POST', `/api/triggers/${id}/test`, person, {});
  assert.equal(dry.status, 200, JSON.stringify(dry.json));
  const preview = (dry.json.outcomes as Array<{ preview?: Record<string, unknown> }>)[0]?.preview;
  assert.equal(preview?.strictAgent, true, 'the dry run shows the task strict');
  const run = await call('POST', `/api/triggers/${id}/test`, person, { execute: true });
  assert.equal(run.status, 200, JSON.stringify(run.json));
  const outcome = (run.json.outcomes as Array<{ ok: boolean; id?: string }>)[0]!;
  assert.equal(outcome.ok, true, JSON.stringify(run.json));
  const task = dbApi.getTask(String(outcome.id))!;
  assert.equal(task.strict_agent, 1);
  assert.equal(previewTaskRouting(task).agent, 'pilotco.main', 'the chore pin does not take it');
});

test('testing a strict routine whose agent took another role is refused, no task opened', async () => {
  agent('pilotco.scout', {});
  const r = await call('POST', '/api/routines', person, routine('pilotco.scout', { strict_agent: true, name: 'Scout strict' }));
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const id = (r.json.routine as Saved).id;
  agent('pilotco.scout', { role: 'coder' });
  const before = dbApi.listTasks().length;
  const run = await call('POST', `/api/triggers/${id}/test`, person, { execute: true });
  assert.equal(run.status, 400, JSON.stringify(run.json));
  assert.equal(run.json.code, 'routine_strict_agent_refused');
  assert.equal(dbApi.listTasks().length, before, 'no task left blocked');
});

test('testing a routine that is not strict still opens a plain task', async () => {
  const r = await call('POST', '/api/routines', person, routine('pilotco.main', { name: 'Test loose' }));
  const id = (r.json.routine as Saved).id;
  const run = await call('POST', `/api/triggers/${id}/test`, person, { execute: true });
  assert.equal(run.status, 200, JSON.stringify(run.json));
  const outcome = (run.json.outcomes as Array<{ id?: string }>)[0]!;
  assert.equal(dbApi.getTask(String(outcome.id))?.strict_agent, 0);
});
