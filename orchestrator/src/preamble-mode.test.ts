/**
 * The preamble a launch asks for (`preamble-mode.ts`): `full` is today's text,
 * `minimal` a short safety core, `none` leaves Timon's preamble and backend
 * block out. The value is zod-checked on every door (HTTP spawn, delegation,
 * Kanban task), stored on the mission row and read at every turn, and `none`
 * is only for a caller that may already set the agent's system prompt.
 */
import { createTestAccount } from '../tests/helpers/accounts.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-preamble-'));
await import('../tests/helpers/paid-license.js');
await import('../tests/helpers/claude-provider.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { dbApi } = await import('./db.js');
const { agentDir } = await import('./paths.js');
const { buildPromptSegments, loadConfig, upsertAgent } = await import('./agent.js');
const { getBackend } = await import('./backends/index.js');
const { issueMissionApiToken } = await import('./users/api-tokens.js');
const { createDaemonAuthMiddleware } = await import('./plugins-bundled/http/auth.js');
const { registerRoutes: missions } = await import('./plugins-bundled/missions/routes.js');
const { createDelegationHandler } = await import('./mission-delegation.js');
const { PreambleModeSchema, parsePreambleMode, preambleRefusal, preambleToStore, storedPreambleMode } = await import('./preamble-mode.js');
const { parseTaskCreateBody } = await import('./plugins-bundled/kanban/task-create-body.js');
const { parseTaskUpdateBody } = await import('./plugins-bundled/kanban/task-update-body.js');
const kanbanRoutes = await import('./plugins-bundled/kanban/routes.js');

/* ── the prompt ─────────────────────────────────────────────────────────── */

function segmentsFor(preamble: 'full' | 'minimal' | 'none' | undefined, mode = 'default') {
  const name = `preamble-witness-${mode}`;
  upsertAgent({
    name,
    system_prompt: 'Witness prompt.',
    // A role of its own: an agent saved without one is seeded as an orchestrator, whose prompt differs.
    config: { backend: 'claude', role: 'coder', permission_mode: mode, skills: [], mcp_servers: [], memory_scope: 'NONE' },
  });
  return buildPromptSegments(name, loadConfig(name), getBackend('claude'), '', [], {}, preamble ? { preamble } : {});
}
const bodyOf = (segments: ReturnType<typeof segmentsFor>, id: string) => segments.find((s) => s.id === id)?.body;

test('an absent mode is today\'s preamble, byte for byte the same as `full`', () => {
  const absent = segmentsFor(undefined).map((s) => s.text).join('');
  const full = segmentsFor('full').map((s) => s.text).join('');
  assert.equal(absent, full);
  const preamble = bodyOf(segmentsFor('full'), 'preamble')!;
  assert.match(preamble, /Official Timon tools/);
  assert.match(preamble, /Agent communication — current runtime contract/);
  assert.ok(bodyOf(segmentsFor('full'), 'backend'));
});

test('minimal: a short core that keeps the permission, process, temp and edit rules and the backend block', () => {
  const full = segmentsFor('full');
  const minimal = segmentsFor('minimal');
  const preamble = bodyOf(minimal, 'preamble')!;
  assert.ok(preamble.length < bodyOf(full, 'preamble')!.length / 3, 'the core is a fraction of the full text');
  assert.match(preamble, /NEVER start a process that does not end/);
  assert.match(preamble, /\$TMPDIR/);
  assert.match(preamble, /Edit files with your CLI's edit tool/);
  assert.match(preamble, /\*\*Commands\*\*/);
  assert.match(preamble, /Act by default/);
  assert.match(preamble, /Unattended = never ask the user/);
  assert.doesNotMatch(preamble, /Official Timon tools/);
  assert.doesNotMatch(preamble, /Agent communication — current runtime contract/);
  assert.doesNotMatch(preamble, /## Timon memory/);
  // Permissions stay in the prompt: the backend block is untouched.
  assert.equal(bodyOf(minimal, 'backend'), bodyOf(full, 'backend'));
  assert.match(bodyOf(minimal, 'backend')!, /\*\*Permissions\*\*/);
  // What is not Timon's preamble is untouched: the agent's own prompt reaches the model.
  assert.equal(bodyOf(minimal, 'system-prompt'), bodyOf(full, 'system-prompt'));
});

test('minimal follows the permission level: no guard says so', () => {
  const preamble = bodyOf(segmentsFor('minimal', 'bypassPermissions'), 'preamble')!;
  assert.match(preamble, /This mission runs with no guard/);
  assert.match(preamble, /nothing guards this mission: run every command yourself/);
});

test('none: neither the preamble nor the backend block, the rest of the prompt stays', () => {
  const none = segmentsFor('none');
  assert.equal(bodyOf(none, 'preamble'), undefined);
  assert.equal(bodyOf(none, 'backend'), undefined);
  assert.match(bodyOf(none, 'system-prompt')!, /Witness prompt\./);
  const text = none.map((s) => s.text).join('');
  assert.doesNotMatch(text, /Runtime context — Timon/);
});

/* ── the value: zod, storage ────────────────────────────────────────────── */

test('an unknown value is refused by the schema, never read as `full`', () => {
  assert.equal(PreambleModeSchema.safeParse('full').success, true);
  assert.equal(PreambleModeSchema.safeParse('minimal').success, true);
  assert.equal(PreambleModeSchema.safeParse('none').success, true);
  for (const bad of ['', 'FULL', 'short', 'off', 0, true, {}, []]) {
    assert.equal(PreambleModeSchema.safeParse(bad).success, false, `${JSON.stringify(bad)} is refused`);
  }
  const refused = parsePreambleMode('verbose');
  assert.equal(refused.ok, false);
  assert.match((refused as { error: string }).error, /preamble must be one of "full", "minimal", "none"/);
  assert.deepEqual(parsePreambleMode(undefined), { ok: true, value: undefined });
  assert.deepEqual(parsePreambleMode(null), { ok: true, value: undefined });
});

test('the default is stored as nothing, a stored unknown reads as the default', () => {
  assert.equal(preambleToStore('full'), null);
  assert.equal(preambleToStore(undefined), null);
  assert.equal(preambleToStore('minimal'), 'minimal');
  assert.equal(storedPreambleMode(null), 'full');
  assert.equal(storedPreambleMode('garbage'), 'full');
  assert.equal(storedPreambleMode('none'), 'none');
});

test('the mission row keeps the mode every turn reads', () => {
  const id = randomUUID();
  dbApi.createMission(id, 'preamble-witness-default', 'brief');
  assert.equal(dbApi.getMission(id)!.preamble, null);
  dbApi.setMissionPreamble(id, 'minimal');
  assert.equal(storedPreambleMode(dbApi.getMission(id)!.preamble), 'minimal');
});

/* ── the Kanban task ─────────────────────────────────────────────────────── */

test('a task body takes the three modes and refuses an unknown one, on creation and on update', () => {
  for (const preamble of ['full', 'minimal', 'none']) {
    assert.equal(parseTaskCreateBody({ title: 't', agent_name: 'a', preamble }).ok, true);
    assert.equal(parseTaskUpdateBody({ preamble }).ok, true);
  }
  const created = parseTaskCreateBody({ title: 't', agent_name: 'a', preamble: 'verbose' });
  assert.equal(created.ok, false);
  assert.match((created as { error: string }).error, /invalid preamble/);
  const updated = parseTaskUpdateBody({ preamble: 'verbose' });
  assert.equal(updated.ok, false);
  assert.match((updated as { error: string }).error, /invalid preamble/);
  // `null` is "the default" on update, and "not given" on creation.
  assert.equal(parseTaskUpdateBody({ preamble: null }).ok, true);
  assert.equal(parseTaskCreateBody({ title: 't', agent_name: 'a', preamble: null }).ok, true);
});

async function taskCall(
  method: string, path: string, caller: { superadmin: boolean; permissions: string[] }, body: Record<string, unknown>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    // A token with a snapshot of grants: what it holds is what `requestHasPermission` reads.
    req.auth = {
      kind: 'api-token', user: null, isSuperadmin: caller.superadmin,
      actorId: 'preamble-user', permissions: ['kanban:write', ...caller.permissions],
    } as never;
    next();
  });
  kanbanRoutes.registerRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  } finally { server.close(); }
}

test('a task stores its preamble, `full` is stored as nothing, an update changes or clears it', async () => {
  const operator = { superadmin: true, permissions: [] as string[] };
  const created = await taskCall('POST', '/api/tasks', operator, { title: 'small job', agent_name: 'preamble-witness-default', preamble: 'minimal' });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const id = (created.json.task as { id: string }).id;
  assert.equal(dbApi.getTask(id)?.preamble, 'minimal');
  const none = await taskCall('PUT', `/api/tasks/${id}`, operator, { preamble: 'none' });
  assert.equal(none.status, 200, JSON.stringify(none.json));
  assert.equal(dbApi.getTask(id)?.preamble, 'none');
  const back = await taskCall('PUT', `/api/tasks/${id}`, operator, { preamble: 'full' });
  assert.equal(back.status, 200);
  assert.equal(dbApi.getTask(id)?.preamble, null);
  const plain = await taskCall('POST', '/api/tasks', operator, { title: 'default job', agent_name: 'preamble-witness-default' });
  assert.equal(dbApi.getTask((plain.json.task as { id: string }).id)?.preamble, null, 'no field, today\'s behaviour');
});

test('a task with an unknown preamble is a 400 and creates nothing', async () => {
  const before = dbApi.listTasks().length;
  const r = await taskCall('POST', '/api/tasks', { superadmin: true, permissions: [] }, { title: 't', agent_name: 'preamble-witness-default', preamble: 'verbose' });
  assert.equal(r.status, 400);
  assert.match(JSON.stringify(r.json), /invalid preamble/);
  assert.equal(dbApi.listTasks().length, before);
});

test('a task asking for `none` needs the right to set the agent\'s prompt; `minimal` does not', async () => {
  const employee = { superadmin: false, permissions: [] as string[] };
  const refused = await taskCall('POST', '/api/tasks', employee, { title: 't', agent_name: 'preamble-witness-default', preamble: 'none' });
  assert.equal(refused.status, 403);
  assert.match(String(refused.json.reason), /preamble "none" needs the agents:manage permission/);
  const minimal = await taskCall('POST', '/api/tasks', employee, { title: 't', agent_name: 'preamble-witness-default', preamble: 'minimal' });
  assert.equal(minimal.status, 201);
  const trusted = { superadmin: false, permissions: ['agents:manage'] };
  const allowed = await taskCall('POST', '/api/tasks', trusted, { title: 't', agent_name: 'preamble-witness-default', preamble: 'none' });
  assert.equal(allowed.status, 201, JSON.stringify(allowed.json));
});

/* ── who may ask for `none` ──────────────────────────────────────────────── */

for (const [name, config] of Object.entries({
  _main: { role: 'orchestrator' }, 'TIMON.librarian': { role: 'librarian' },
  'company.ceo': { role: 'orchestrator', reports_to: null }, 'company.marketing': { reports_to: 'company.ceo' },
})) {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify({ cwd: process.env.TIMON_HOME, ...config }));
}
const owner = createTestAccount(dbApi, { email: 'owner@example.test', name: 'Owner', passwordHash: 'x', isSuperadmin: true });
const employee = createTestAccount(dbApi, { email: 'employee@example.test', name: 'Employee', passwordHash: 'x' });
function token(agent: string, userId = owner.id) {
  const id = randomUUID(); dbApi.createMission(id, agent, 'preamble test', undefined, userId);
  return { id, bearer: issueMissionApiToken(id) };
}
let launches = 0;
let lastPreamble: string | null | undefined;
const delegation = createDelegationHandler(async (agent, brief, source, opts) => {
  launches++; lastPreamble = opts?.preamble; const id = randomUUID();
  dbApi.createMission(id, agent, brief, source, opts?.ownerUserId); return id;
});
const app = express();
app.use(createDaemonAuthMiddleware({ token: 'operator-test-token', required: true })); app.use(express.json());
missions(app, delegation);
const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.closeAllConnections(); server.close(); });
function post(path: string, body: unknown, bearer?: string) {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
  });
}

test('delegation: each mode reaches the launcher, an unknown value is a 400 before any launch', async () => {
  const caller = token('_main');
  const brief = { agent_name: 'TIMON.librarian', mission: 'Small question' };
  const count = launches;
  for (const preamble of ['full', 'minimal', 'none']) {
    const r = await post('/api/missions/delegate', { ...brief, preamble }, caller.bearer);
    assert.equal(r.status, 201, `${preamble}: ${JSON.stringify(await r.clone().json())}`);
    assert.equal(lastPreamble, preamble);
  }
  assert.equal(launches, count + 3);
  const silent = await post('/api/missions/delegate', brief, caller.bearer);
  assert.equal(silent.status, 201);
  assert.equal(lastPreamble, null, 'no field, today\'s behaviour');
  const bad = await post('/api/missions/delegate', { ...brief, preamble: 'verbose' }, caller.bearer);
  assert.equal(bad.status, 400);
  assert.equal(launches, count + 4);
});

test('delegation: `none` is refused to a caller that may not set the system prompt, `minimal` is not', async () => {
  const count = launches;
  const leader = token('company.ceo', employee.id);
  const refused = await post('/api/missions/delegate', { agent_name: 'company.marketing', mission: 'Draft', preamble: 'none' }, leader.bearer);
  assert.equal(refused.status, 403);
  assert.match((await refused.json()).reason, /preamble "none" needs the agents:manage permission/);
  assert.equal(launches, count, 'nothing launched');
  const minimal = await post('/api/missions/delegate', { agent_name: 'company.marketing', mission: 'Draft', preamble: 'minimal' }, leader.bearer);
  assert.equal(minimal.status, 201);
  assert.equal(lastPreamble, 'minimal');
});

test('delegation: an anonymous request is refused, whatever the mode', async () => {
  const count = launches;
  const r = await post('/api/missions/delegate', { agent_name: 'TIMON.librarian', mission: 'No', preamble: 'none' });
  assert.equal(r.status, 401);
  assert.equal(launches, count);
});

test('the HTTP spawn route zod-checks the mode before any side effect, and refuses an anonymous call', async () => {
  const anonymous = await post('/api/missions', { agent: 'TIMON.librarian', input: 'No', preamble: 'none' });
  assert.equal(anonymous.status, 401);
  const bad = await post('/api/missions', { agent: 'TIMON.librarian', input: 'Question', preamble: 'verbose' }, 'operator-test-token');
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, 'preamble_invalid');
});

test('preambleRefusal: `full` and `minimal` never refused; `none` follows agents:manage', () => {
  const session = (permissions: string[], superadmin = false) => ({
    auth: { kind: 'api-token', isSuperadmin: superadmin, permissions },
  }) as never;
  assert.equal(preambleRefusal(session([]), 'full', 'TIMON.librarian'), null);
  assert.equal(preambleRefusal(session([]), 'minimal', 'TIMON.librarian'), null);
  assert.equal(preambleRefusal(session([]), null, 'TIMON.librarian'), null);
  assert.match(preambleRefusal(session([]), 'none', 'TIMON.librarian') ?? '', /agents:manage/);
  assert.equal(preambleRefusal(session(['agents:manage']), 'none', 'TIMON.librarian'), null);
  assert.equal(preambleRefusal(session([], true), 'none', 'TIMON.librarian'), null);
  // The open first-run API has no identity: nothing to bound, as for `rejectIfDenied`.
  assert.equal(preambleRefusal({ auth: undefined } as never, 'none', 'TIMON.librarian'), null);
});

/* ── the launch ──────────────────────────────────────────────────────────── */

test('a launch stores its mode on the mission and the CLI is sent the matching prompt, turn after turn', { timeout: 30000 }, async () => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');
  const { getHost } = await import('./host/index.js');
  const { spawnAgent } = await import('./agent.js');
  const host = getHost();
  const original = host.spawn;
  // The CLI is handed the system prompt as a file, read now: the launch removes it once the child is gone.
  const prompts: string[] = [];
  host.spawn = ((_cmd: string, args: string[]) => {
    const file = args[args.indexOf('--append-system-prompt-file') + 1];
    prompts.push(file ? readFileSync(file, 'utf8') : args.join('\n'));
    const child = new EventEmitter() as import('node:child_process').ChildProcessWithoutNullStreams;
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.pid = 4244; child.exitCode = null; child.signalCode = null;
    child.kill = () => { child.exitCode = 0; child.emit('exit', 0); child.emit('close', 0); return true; };
    return child;
  }) as typeof host.spawn;
  try {
    upsertAgent({
      name: 'preamble-launch', system_prompt: 'Launch witness.',
      config: { backend: 'claude', role: 'coder', cwd: process.env.TIMON_HOME, skills: [], mcp_servers: [], memory_scope: 'NONE', permission_mode: 'acceptEdits' },
    });
    const sent = async (preamble?: 'full' | 'minimal' | 'none') => {
      const before = prompts.length;
      const id = await spawnAgent('preamble-launch', 'Hello.', undefined, preamble ? { preamble } : {});
      return { id, prompt: prompts.slice(before).join('\n') };
    };
    const full = await sent();
    assert.equal(dbApi.getMission(full.id)!.preamble, null);
    assert.match(full.prompt, /Official Timon tools/);
    const minimal = await sent('minimal');
    assert.equal(dbApi.getMission(minimal.id)!.preamble, 'minimal');
    assert.match(minimal.prompt, /Runtime context — Timon \(reduced\)/);
    assert.doesNotMatch(minimal.prompt, /Official Timon tools/);
    assert.match(minimal.prompt, /Your LLM backend/);
    const none = await sent('none');
    assert.equal(dbApi.getMission(none.id)!.preamble, 'none');
    assert.doesNotMatch(none.prompt, /Runtime context — Timon/);
    assert.doesNotMatch(none.prompt, /Your LLM backend/);
    assert.match(none.prompt, /Launch witness\./);
  } finally {
    host.spawn = original;
  }
});
