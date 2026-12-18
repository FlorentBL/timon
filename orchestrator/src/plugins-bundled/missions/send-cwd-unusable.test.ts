/**
 * `POST /api/agents/:id/send` on a mission whose working directory is gone
 * (#567): refused with 409, never a silent "ok" and never the files the
 * turn carried left orphaned on disk.
 *
 * Two shapes of the same refusal, both already covered at the `sendToAgent`
 * level by `mission-reopen-567.test.ts`:
 *  - the task that owned this mission is `DONE` — the only status
 *    `worktree-gc` reclaims a task's worktree for — and its worktree was
 *    disposed on purpose — `mission_task_closed`, which tells the caller to
 *    open new work rather than "restore the folder";
 *  - any other gone folder (a user's own, moved or deleted, or a `BLOCKED`
 *    task's) — the existing generic `cwd_unusable`.
 */
import { mkdtempSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Dialect, NormalizedEvent } from '../../backends/types.js';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-send-cwd-unusable-'));
await import('../../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { registerRoutes: registerMissionRoutes } = await import('./routes.js');
const { dbApi } = await import('../../db.js');
const { SESSION_COOKIE } = await import('../../users/session.js');
const { upsertAgent, killAgent } = await import('../../agent.js');
const { chatAttachmentsRoot } = await import('../../chat-attachments.js');
const { registerDialect, registerProfile } = await import('../../backends/registry.js');
const { witnessCli } = await import('../../../tests/helpers/witness-cli.js');
const { postTestAccount } = await import('../../../tests/helpers/accounts.js');

const WITNESS_CLI = witnessCli(tmpdir());
const SCRIPT = `
const out = (e) => console.log(JSON.stringify(e));
out({ type: 'system', payload: { subtype: 'init', session_id: 'send-cwd-unusable-session' } });
out({ type: 'result', payload: { subtype: 'success', is_error: false, result: 'ok' } });
setInterval(() => {}, 1000);
`;
const ONE_SHOT: Dialect = {
  defaultCmd: WITNESS_CLI, persistentProcess: false, finishMissionOnExit: false,
  sessionResumable: true, sessionStore: 'global', permissionModel: 'mcp-bridge', rateLimitReporting: 'none', hostedConnectors: false,
  async buildSpawn(opts) {
    return { cmd: WITNESS_CLI, args: ['-e', SCRIPT], cwd: opts.cfg.cwd, initialStdin: null, env: {} };
  },
  writeUserInput(proc, text) { proc.stdin.write(`${text.replace(/\n/g, ' ')}\n`); },
  parseLine(line) { return [JSON.parse(line) as NormalizedEvent]; },
  extractSessionId(event) { const payload = event.payload as { session_id?: string }; return payload.session_id ?? null; },
};
const OWNER = 'send-cwd-unusable-test';
const disposers = [
  registerDialect(OWNER, 'send-cwd-unusable-oneshot', ONE_SHOT),
  registerProfile(OWNER, {
    id: 'send-cwd-unusable-oneshot', dialect: 'send-cwd-unusable-oneshot', label: 'SendCwdUnusable', vendor: 'Test', custom: true,
    defaultModel: 'witness', models: [{ slug: 'witness', label: 'Witness' }],
  }),
];

const TOKEN = 'send-cwd-unusable-daemon-token';
const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json({ limit: '5mb' }));
registerUserRoutes(app, { setupPolicy: 'free' });
registerMissionRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const missions: string[] = [];
after(() => {
  server.close();
  for (const id of missions) killAgent(id, { source: 'test' });
  for (const dispose of disposers.reverse()) dispose();
});

async function call(path: string, opts: { body?: unknown; cookie?: string } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.cookie) headers.cookie = `${SESSION_COOKIE}=${encodeURIComponent(opts.cookie)}`;
  const res = await fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(opts.body ?? {}) });
  return { status: res.status, json: await res.json() as Record<string, unknown>, res };
}

function cookieOf(res: Response): string {
  for (const line of res.headers.getSetCookie()) {
    const match = new RegExp(`(?:^|,\\s*)${SESSION_COOKIE}=([^;]+)`).exec(line);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  assert.fail('no session cookie');
}

const setup = await call('/api/auth/setup', { body: { email: 'owner@example.com', name: 'Owner', password: 'owner-secret' } });
assert.equal(setup.status, 201);
const ownerId = (setup.json as { user: { id: string } }).user.id;
const ownerCookie = cookieOf((await call('/api/auth/login', { body: { email: 'owner@example.com', password: 'owner-secret' } })).res);

function agentIn(name: string, cwd: string): void {
  upsertAgent({
    name,
    system_prompt: 'You are a witness.',
    config: { backend: 'send-cwd-unusable-oneshot', cwd, skills: [], mcp_servers: [], memory_scope: 'NONE', permission_mode: 'default' },
  });
}

const ATTACHMENT = { name: 'notes.txt', mime: 'text/plain', data: Buffer.from('hello').toString('base64') };

function noAttachmentKept(missionId: string): void {
  const dir = join(chatAttachmentsRoot(), missionId);
  // `discardChatAttachments` removes the turn's own folder (two levels under
  // the root); the empty mission folder above it can be left behind, which is
  // not a leaked file — only its emptiness is the thing to assert.
  assert.ok(!existsSync(dir) || readdirSync(dir).length === 0, 'the attached file was never kept on disk');
}

/** A finished one-shot mission whose cwd_override is a folder that does not
 *  exist, optionally behind a closed task (the `worktree-gc` scenario). */
function goneCwdMission(
  agent: string,
  opts: { closedTask: boolean; missionOwnerId?: string; taskOwnerId?: string | null },
): string {
  const usable = mkdtempSync(join(tmpdir(), 'timon-send-cwd-unusable-agent-'));
  agentIn(agent, usable);
  const id = randomUUID();
  missions.push(id);
  dbApi.createMission(id, agent, 'hello', { channel: 'chat' }, opts.missionOwnerId ?? ownerId);
  const gone = join(usable, 'worktrees', 'disposed-task');
  dbApi.setMissionCwdOverride(id, gone);
  dbApi.insertEvent(id, 'user', { type: 'user', message: { role: 'user', content: 'hello' } });
  if (opts.closedTask) {
    const taskId = randomUUID();
    dbApi.createTask(taskId, 'ship it', agent, {
      type: 'chore',
      ...(opts.taskOwnerId !== undefined ? { ownerUserId: opts.taskOwnerId } : {}),
    });
    dbApi.assignTaskMission(taskId, id);
    // `assignTaskMission` only sets the task's own `mission_id`; the reverse
    // link the route reads (`mission.task_id`) is `setMissionLineage`'s, the
    // way the dispatcher links the two when it spawns a task's mission.
    dbApi.setMissionLineage(id, { taskId });
    dbApi.setTaskStatusOnly(taskId, 'DONE');
  }
  dbApi.finishMission(id, 'terminated', 0, 'killed');
  return id;
}

test('a message to a finished mission whose task worktree was reclaimed answers 409 mission_task_closed, no attachment kept', async () => {
  const id = goneCwdMission('send-cwd-unusable-closed', { closedTask: true });
  const before = dbApi.getMission(id)!;
  const eventsBefore = dbApi.listEvents(id).length;

  const res = await call(`/api/agents/${id}/send`, { body: { input: 'are you there?', attachments: [ATTACHMENT] }, cookie: ownerCookie });

  assert.equal(res.status, 409);
  assert.equal(res.json.code, 'mission_task_closed');
  const row = dbApi.getMission(id)!;
  assert.equal(row.status, before.status, 'never reopened');
  assert.equal(row.ended_at, before.ended_at);
  assert.ok(!dbApi.listEvents(id).some((e) => e.type === 'context_recovery'));
  assert.ok(dbApi.listEvents(id).length <= eventsBefore + 1, 'at most the spawn_failed notice, no user message logged');
  noAttachmentKept(id);
});

test('a message to a finished mission whose task is BLOCKED (not DONE) answers 409 cwd_unusable, not mission_task_closed', async () => {
  // worktree-gc only reclaims the worktree of a DONE task (#567 review): a
  // BLOCKED task's folder going missing is not that scenario and must not
  // read as "this task is finished, open new work" — the generic refusal
  // applies, and its spawn_failed notice must carry `taskClosed: false`.
  const agent = 'send-cwd-unusable-blocked';
  const usable = mkdtempSync(join(tmpdir(), 'timon-send-cwd-unusable-agent-'));
  agentIn(agent, usable);
  const id = randomUUID();
  missions.push(id);
  dbApi.createMission(id, agent, 'hello', { channel: 'chat' }, ownerId);
  const gone = join(usable, 'worktrees', 'disposed-task');
  dbApi.setMissionCwdOverride(id, gone);
  dbApi.insertEvent(id, 'user', { type: 'user', message: { role: 'user', content: 'hello' } });
  const taskId = randomUUID();
  dbApi.createTask(taskId, 'ship it', agent, { type: 'chore' });
  dbApi.assignTaskMission(taskId, id);
  dbApi.setMissionLineage(id, { taskId });
  dbApi.setTaskStatusOnly(taskId, 'BLOCKED');
  dbApi.finishMission(id, 'terminated', 0, 'killed');

  const res = await call(`/api/agents/${id}/send`, { body: { input: 'are you there?' }, cookie: ownerCookie });

  assert.equal(res.status, 409);
  assert.equal(res.json.code, 'cwd_unusable');
  const spawnFailed = dbApi.listEvents(id).find((e) => e.type === 'spawn_failed');
  assert.ok(spawnFailed, 'a spawn_failed notice was recorded');
  assert.equal((JSON.parse(spawnFailed!.payload) as { taskClosed?: boolean }).taskClosed, false);
});

test('a message to a finished mission whose user folder is simply gone answers 409 cwd_unusable, no attachment kept', async () => {
  const id = goneCwdMission('send-cwd-unusable-open', { closedTask: false });

  const res = await call(`/api/agents/${id}/send`, { body: { input: 'are you there?', attachments: [ATTACHMENT] }, cookie: ownerCookie });

  assert.equal(res.status, 409);
  assert.equal(res.json.code, 'cwd_unusable');
  noAttachmentKept(id);
});

test('a finished mission whose task is DONE but whose cwd_override still exists is not refused', async () => {
  // A closed task alone is not the trigger — only its worktree actually being
  // gone is (#567 review): a DONE task whose folder Timon never reclaimed
  // must keep accepting messages, same as before this fix.
  const agent = 'send-cwd-unusable-still-there';
  const usable = mkdtempSync(join(tmpdir(), 'timon-send-cwd-unusable-agent-'));
  agentIn(agent, usable);
  const id = randomUUID();
  missions.push(id);
  dbApi.createMission(id, agent, 'hello', { channel: 'chat' }, ownerId);
  const stillThere = mkdtempSync(join(tmpdir(), 'timon-send-cwd-unusable-worktree-'));
  dbApi.setMissionCwdOverride(id, stillThere);
  dbApi.insertEvent(id, 'user', { type: 'user', message: { role: 'user', content: 'hello' } });
  const taskId = randomUUID();
  dbApi.createTask(taskId, 'ship it', agent, { type: 'chore' });
  dbApi.assignTaskMission(taskId, id);
  dbApi.setMissionLineage(id, { taskId });
  dbApi.setTaskStatusOnly(taskId, 'DONE');
  dbApi.finishMission(id, 'terminated', 0, 'killed');

  const res = await call(`/api/agents/${id}/send`, { body: { input: 'are you there?' }, cookie: ownerCookie });

  assert.notEqual(res.status, 409);
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
  const row = dbApi.getMission(id)!;
  assert.equal(row.status, 'running', 'the turn was launched: the row is reopened, not left terminal');
});

test('a closed task with no cwd_override, on an agent whose own folder is gone, answers 409 cwd_unusable (not mission_task_closed)', async () => {
  // The predicate only fires for the mission's OWN `cwd_override`: a closed
  // task next to an unrelated missing agent folder must read as the generic
  // refusal, not "Timon cleaned this up on purpose" (#567 review).
  const agent = 'send-cwd-unusable-no-override';
  const parent = mkdtempSync(join(tmpdir(), 'timon-send-cwd-unusable-agent-'));
  const gone = join(parent, 'already-removed');
  agentIn(agent, gone);
  const id = randomUUID();
  missions.push(id);
  dbApi.createMission(id, agent, 'hello', { channel: 'chat' }, ownerId);
  dbApi.insertEvent(id, 'user', { type: 'user', message: { role: 'user', content: 'hello' } });
  const taskId = randomUUID();
  dbApi.createTask(taskId, 'ship it', agent, { type: 'chore' });
  dbApi.assignTaskMission(taskId, id);
  dbApi.setMissionLineage(id, { taskId });
  dbApi.setTaskStatusOnly(taskId, 'DONE');
  dbApi.finishMission(id, 'terminated', 0, 'killed');

  const res = await call(`/api/agents/${id}/send`, { body: { input: 'are you there?' }, cookie: ownerCookie });

  assert.equal(res.status, 409);
  assert.equal(res.json.code, 'cwd_unusable');
});

test('a viewer who cannot see the closed task receives generic 409 cwd_unusable, not its status', async () => {
  const created = await postTestAccount(dbApi, { email: 'bob@example.com', name: 'Bob', password: 'bob-secret' });
  assert.equal(created.status, 201);
  const bobId = (created.json.user as { id: string }).id;
  const bobCookie = cookieOf((await call('/api/auth/login', { body: { email: 'bob@example.com', password: 'bob-secret' } })).res);

  const foreignTaskMission = goneCwdMission('send-cwd-unusable-foreign-task', {
    closedTask: true,
    missionOwnerId: bobId,
    taskOwnerId: ownerId,
  });
  const hidden = await call(`/api/agents/${foreignTaskMission}/send`, { body: { input: 'are you there?' }, cookie: bobCookie });
  assert.equal(hidden.status, 409);
  assert.equal(hidden.json.code, 'cwd_unusable');
  assert.equal((hidden.json.params as Record<string, unknown> | undefined)?.task_status, undefined);

  const ownTaskMission = goneCwdMission('send-cwd-unusable-own-task', {
    closedTask: true,
    missionOwnerId: bobId,
    taskOwnerId: bobId,
  });
  const visible = await call(`/api/agents/${ownTaskMission}/send`, { body: { input: 'are you there?' }, cookie: bobCookie });
  assert.equal(visible.status, 409);
  assert.equal(visible.json.code, 'mission_task_closed');
  assert.equal((visible.json.params as Record<string, unknown> | undefined)?.task_status, 'DONE');
});

