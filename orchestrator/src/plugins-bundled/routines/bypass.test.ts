/**
 * A routine an agent sets up in a no-safeguard mission (maintainers' decision,
 * 30/11/2026), as for a trigger: saved as asked (on by default), switched on
 * by the agent, left on when the agent reshapes it, traced in the mission
 * thread and audited. Every other mode keeps it off until the user switches it
 * on (`needs_activation`, `routine_enable_by_agent`).
 */
import { createTestAccount, grantTestPermissions } from '../../../tests/helpers/accounts.js';
import '../../test-home.js';
import '../../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { RequestAuth } from '../../users/identity.js';

const { dbApi } = await import('../../db.js');
const { AGENTS_DIR } = await import('../../paths.js');
const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes } = await import('./routes.js');
const { registerRoutes: registerTriggerRoutes } = await import('../triggers/routes.js');
const { createRoutine } = await import('../../routines.js');
const { createBodyParser } = await import('../../kernel/body-parser.js');
const { TRIGGER_CREATED_UNATTENDED_EVENT } = await import('../../triggers/unattended.js');
const { switchOffUnapprovedAgentTriggers } = await import('../triggers/index.js');

const owner = createTestAccount(dbApi, { email: 'routine-bypass@example.com', name: 'Owner', passwordHash: 'x', isSuperadmin: false });
mkdirSync(join(AGENTS_DIR, 'helper'), { recursive: true });

function mission(mode: string | null): string {
  const id = randomUUID();
  dbApi.createMission(id, 'helper', 'test', undefined, owner.id);
  dbApi.setMissionPermissionModeOverride(id, mode);
  // The test home has no backend installed: name one, as a running mission has.
  dbApi.setMissionLlmOverrides(id, 'claude', null);
  return id;
}
const bypass = mission('bypassPermissions');
const auto = mission('auto');

const TOKEN = ['triggers:manage', 'kanban:write'];
const IDENTITIES: Record<string, RequestAuth> = {
  bypass: { kind: 'api-token', user: owner, isSuperadmin: false, permissions: TOKEN, missionId: bypass },
  auto: { kind: 'api-token', user: owner, isSuperadmin: false, permissions: TOKEN, missionId: auto },
};

const app = express();
app.use((req, res, next) => {
  const as = req.header('x-test-as');
  if (as && IDENTITIES[as]) { req.auth = IDENTITIES[as]; next(); return; }
  createDaemonAuthMiddleware({ token: 'daemon-test-token', required: true })(req, res, next);
});
app.use(createBodyParser());
registerRoutes(app);
registerTriggerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.closeAllConnections(); server.close(); });

type Json = Record<string, unknown>;
async function api(method: string, path: string, body: unknown, as: string | null) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (as) headers['x-test-as'] = as;
  const res = await fetch(`${base}${path}`, { method, headers, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() as Json };
}

const create = (as: string | null, extra: Json = {}) => api('POST', '/api/routines', {
  name: `routine ${randomUUID().slice(0, 8)}`, agent_name: 'helper', prompt: 'nightly digest', cron_expr: '0 3 * * *', ...extra,
}, as);
const threadEvents = (missionId: string, routineId: string) => dbApi.listEvents(missionId)
  .filter((e) => e.type === TRIGGER_CREATED_UNATTENDED_EVENT && (JSON.parse(e.payload) as { trigger_id: string }).trigger_id === routineId);
const audited = (action: string, target: string) => dbApi.listAuditLog().some((row) => row.action === action && row.target === target);

test('no-safeguard mission: saved on, told in the thread, audited, and kept on by the boot sweep', async () => {
  const created = await create('bypass');
  assert.equal(created.status, 201);
  assert.equal(created.body.needs_activation, undefined);
  assert.equal(created.body.created_unattended, true);
  assert.match(String(created.body.message), /^Created and switched on without asking the user/);
  const routine = created.body.routine as Json;
  const id = String(routine.id);
  assert.equal(routine.enabled, 1);
  assert.ok(typeof routine.next_run_at === 'number');
  assert.equal(routine.owner_user_id, owner.id);

  const events = threadEvents(bypass, id);
  assert.equal(events.length, 1);
  const payload = JSON.parse(events[0]!.payload) as { name: string; source: string; enabled: boolean; scripts: unknown[] };
  assert.equal(payload.name, routine.name);
  assert.equal(payload.source, 'schedule');
  assert.equal(payload.enabled, true);
  assert.deepEqual(payload.scripts, []);
  assert.ok(audited('routine.create.unattended', id));

  // The sweep looks for agents' triggers nobody switched on: a routine is not one.
  assert.ok(!switchOffUnapprovedAgentTriggers().some((t) => t.id === id));
  assert.equal(dbApi.getRoutine(id)!.enabled, 1);
});

test('no-safeguard mission: saved off when asked, then switched on by the agent', async () => {
  const created = await create('bypass', { enabled: false });
  assert.equal(created.status, 201);
  assert.equal(created.body.needs_activation, undefined);
  assert.match(String(created.body.message), /^Created switched off, as asked/);
  const id = String((created.body.routine as Json).id);
  assert.equal(dbApi.getRoutine(id)!.enabled, 0);
  assert.equal(threadEvents(bypass, id).length, 0, 'nothing runs: nothing to tell');

  const on = await api('PUT', `/api/routines/${id}`, { enabled: true }, 'bypass');
  assert.equal(on.status, 200);
  assert.equal((on.body.routine as Json).enabled, 1);
  assert.ok(typeof (on.body.routine as Json).next_run_at === 'number');
  assert.equal(on.body.needs_activation, undefined);
  assert.ok(audited('routine.update.unattended', id));
});

test('no-safeguard mission: reshaping an enabled routine leaves it on', async () => {
  const id = String(((await create('bypass')).body.routine as Json).id);
  const reshaped = await api('PUT', `/api/routines/${id}`, { prompt: 'something else', cron_expr: '0 4 * * *' }, 'bypass');
  assert.equal(reshaped.status, 200);
  const routine = reshaped.body.routine as Json;
  assert.equal(routine.enabled, 1);
  assert.equal(routine.prompt, 'something else');
  assert.equal(reshaped.body.needs_activation, undefined);
});

test('any other mode: saved off, cannot be switched on by the agent, switched off when reshaped', async () => {
  const created = await create('auto', { enabled: true });
  assert.equal(created.status, 201);
  assert.equal(created.body.needs_activation, true);
  assert.equal(created.body.created_unattended, undefined);
  const id = String((created.body.routine as Json).id);
  assert.equal(dbApi.getRoutine(id)!.enabled, 0);
  assert.equal(threadEvents(auto, id).length, 0);
  assert.equal(audited('routine.create.unattended', id), false);

  const refused = await api('PUT', `/api/routines/${id}`, { enabled: true }, 'auto');
  assert.equal(refused.status, 403);
  assert.equal(refused.body.code, 'routine_enable_by_agent');
  assert.equal(dbApi.getRoutine(id)!.enabled, 0);

  // Switched on by the user (daemon-side), then reshaped by the agent: off again.
  dbApi.updateRoutine(id, { enabled: true });
  const reshaped = await api('PUT', `/api/routines/${id}`, { prompt: 'something else' }, 'auto');
  assert.equal(reshaped.status, 200);
  assert.equal((reshaped.body.routine as Json).enabled, 0);
  assert.equal(reshaped.body.needs_activation, true);
});

test('an agent cannot test a switched-off routine into tools it could not give it', async () => {
  // A real run needs the account itself to hold what the action does.
  grantTestPermissions(dbApi, owner.id, TOKEN);
  // Saved by a person with a tool the agent does not hold.
  const { id } = createRoutine({
    name: 'Granted', agent_name: 'helper', prompt: 'nightly digest', cron_expr: '0 3 * * *',
    extra_allowed_tools: ['Bash'], enabled: false, ownerUserId: owner.id,
  });
  const run = (as: string | null, body: Json = { execute: true }) => api('POST', `/api/triggers/${id}/test`, body, as);
  const tasks = () => dbApi.listTasks().filter((t) => t.routine_id === id);

  assert.equal((await run(null)).status, 401);
  assert.equal((await run('auto', {})).status, 200, 'a dry run changes nothing');
  const refused = await run('auto');
  assert.equal(refused.status, 403, JSON.stringify(refused.body));
  assert.equal(tasks().length, 0);

  // Switched on by the person: the agent's run is what the schedule does anyway.
  dbApi.updateRoutine(id, { enabled: true });
  const allowed = await run('auto');
  assert.equal(allowed.body.status, 'received', JSON.stringify(allowed.body));
  assert.equal(tasks()[0]?.extra_allowed_tools, '["Bash"]');
});

test('an anonymous request is refused', async () => {
  assert.equal((await create(null)).status, 401);
  const id = String(((await create('bypass')).body.routine as Json).id);
  assert.equal((await api('PUT', `/api/routines/${id}`, { enabled: false }, null)).status, 401);
  assert.equal(dbApi.getRoutine(id)!.enabled, 1);
});
