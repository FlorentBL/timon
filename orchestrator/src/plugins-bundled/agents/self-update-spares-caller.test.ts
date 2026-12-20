/**
 * A mission that changes its own agent's launch-time settings (`skill_attach`,
 * `skill_detach`, `agent_update`, the editor's save) gets its answer and ends
 * its turn: the daemon used to stop every process of the agent, the caller's
 * included, while its tool call was still waiting. The caller is spared and
 * relaunched on its session before its next message; the agent's other live
 * processes are still stopped.
 *
 * The witness CLI makes the HTTP call itself, mid-turn, with the mission's own
 * token, and only reports the turn's result once the answer is back.
 * Isolated TIMON_HOME, routes on 127.0.0.1:0, real auth middleware.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Dialect, NormalizedEvent } from '../../backends/types.js';
import { grantTestPermissions, postTestAccount } from '../../../tests/helpers/accounts.js';

const SANDBOX = mkdtempSync(join(tmpdir(), 'timon-self-update-'));
process.env.TIMON_HOME = join(SANDBOX, 'home');
mkdirSync(process.env.TIMON_HOME, { recursive: true });
await import('../../../tests/helpers/paid-license.js');
await import('../../../tests/helpers/trusted-members.js');
await import('../../../tests/helpers/claude-provider.js');

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const TOKEN = 'witness-daemon-token';
writeFileSync(join(process.env.TIMON_HOME, 'daemon-token'), TOKEN, { encoding: 'utf8', mode: 0o600 });

const { witnessCli } = await import('../../../tests/helpers/witness-cli.js');
const WITNESS_CLI = witnessCli(SANDBOX);

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { registerRoutes: registerAgents } = await import('./routes.js');
const { dbApi } = await import('../../db.js');
const { bus } = await import('../../bus.js');
const { isRunning, killAgent, loadConfig, sendToAgent, spawnAgent, upsertAgent } = await import('../../agent.js');
const { upsertSkill } = await import('../../skills.js');
const { listSkillAttachments } = await import('../../skill-attachments.js');
const { issueMissionApiToken } = await import('../../users/api-tokens.js');
const { registerDialect, registerProfile } = await import('../../backends/registry.js');

const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerAgents(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const setup = await fetch(`${base}/api/auth/setup`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'admin@example.com', name: 'Admin', password: 'admin-secret' }),
});
assert.equal(setup.status, 201);
const created = await postTestAccount(dbApi, { email: 'owner@example.com', name: 'Owner', password: 'owner-secret' });
assert.equal(created.status, 201);
const OWNER = (created.json.user as { id: string }).id;
grantTestPermissions(dbApi, OWNER, ['agents:manage', 'agents:read', 'missions:read']);

/** Every launch of the witness, with the session it resumed. */
const launches: Array<{ resume: string | null; permissionMode: string | undefined }> = [];

// Answers the first message at once. A line holding `CALL {…}` is a tool call:
// the request goes out and the turn's result waits for its answer.
const SCRIPT = `
const out = (e) => console.log(JSON.stringify(e));
const result = (text) => out({ type: 'result', payload: { subtype: 'success', is_error: false, result: text } });
out({ type: 'system', payload: { subtype: 'init', session_id: 'self-update-session' } });
result('ready');
async function handle(line) {
  const at = line.indexOf('CALL ');
  if (at < 0) { result('ok'); return; }
  const call = JSON.parse(line.slice(at + 5));
  const res = await fetch(call.url, {
    method: call.method,
    headers: { authorization: 'Bearer ' + call.token, 'content-type': 'application/json' },
    ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
  });
  result(JSON.stringify({ status: res.status, body: await res.json() }));
}
let buf = '';
process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); void handle(line); } });
`;

const dialect: Dialect = {
  defaultCmd: WITNESS_CLI, persistentProcess: true, finishMissionOnExit: true,
  sessionResumable: true, sessionStore: 'global', permissionModel: 'mcp-bridge', rateLimitReporting: 'none', hostedConnectors: false,
  async buildSpawn(opts) {
    launches.push({ resume: opts.resumeSession, permissionMode: opts.cfg.permission_mode });
    return { cmd: WITNESS_CLI, args: ['-e', SCRIPT], cwd: opts.cfg.cwd, initialStdin: null };
  },
  writeUserInput(proc, text) { proc.stdin.write(`${text.replace(/\n/g, ' ')}\n`); },
  parseLine(line) { return [JSON.parse(line) as NormalizedEvent]; },
  extractSessionId(event) { const payload = event.payload as { session_id?: string }; return payload.session_id ?? null; },
};
const removeDialect = registerDialect('self-update-test', 'self-update', dialect);
const removeProfile = registerProfile('self-update-test', {
  id: 'self-update', dialect: 'self-update', label: 'Self update', vendor: 'Test', custom: true,
  defaultModel: 'witness', models: [{ slug: 'witness', label: 'Witness' }],
});

const AGENT = 'self-update.agent';
const OTHER = 'self-update.other';
const CONFIG = { backend: 'self-update', cwd: SANDBOX, skills: [], mcp_servers: [], memory_scope: 'NONE' as const, permission_mode: 'default' };
upsertAgent({ name: AGENT, system_prompt: '# self\n', config: CONFIG });
upsertSkill('self-skill', '---\nname: self-skill\ndescription: Attached by the agent itself.\n---\n\n# self\n');

const completed: string[] = [];
const onEvent = (ev: { kind: string; missionId?: string }): void => {
  if (ev.kind === 'mission_complete' && ev.missionId) completed.push(ev.missionId);
};
bus.on('event', onEvent);
const missions: string[] = [];
after(() => {
  bus.off('event', onEvent);
  for (const id of missions) killAgent(id, { source: 'test' });
  removeProfile();
  removeDialect();
  server.close();
});

const results = (missionId: string): string[] => dbApi.listEvents(missionId)
  .filter((e) => e.type === 'result')
  .map((e) => {
    const payload = JSON.parse(e.payload) as { result?: string; payload?: { result?: string } };
    return payload.result ?? payload.payload?.result ?? '';
  });

async function until(check: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

// The counts below are per test: missions left alive by the previous one would be counted too.
beforeEach(async () => {
  for (const id of missions) killAgent(id, { source: 'test' });
  await until(() => missions.every((id) => !isRunning(id)), 'the previous test\'s missions to stop');
});

async function liveMission(agent = AGENT): Promise<string> {
  const missionId = await spawnAgent(agent, 'hello', undefined, { ownerUserId: OWNER });
  missions.push(missionId);
  await until(() => results(missionId).length === 1, 'the first result');
  await until(() => dbApi.getMission(missionId)?.session_id === 'self-update-session', 'the session id');
  return missionId;
}

/**
 * The mission's turn makes `method path` with its own token. Returns the
 * answer its tool call got, once the turn has ended.
 */
async function callFromOwnTurn(missionId: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const token = issueMissionApiToken(missionId);
  const before = results(missionId).length;
  const line = `CALL ${JSON.stringify({ method, url: `${base}${path}`, token, ...(body === undefined ? {} : { body }) })}`;
  assert.equal(await sendToAgent(missionId, line), 'delivered');
  await until(() => results(missionId).length === before + 1 || !isRunning(missionId), 'the end of the tool call');
  assert.ok(isRunning(missionId), `${method} ${path}: the calling mission was stopped mid tool call`);
  return JSON.parse(results(missionId).at(-1)!) as { status: number; body: Record<string, unknown> };
}

/** The next message relaunches the spared process on its session, once, and the mission goes on. */
async function relaunchedOnNextMessage(missionId: string): Promise<void> {
  const launched = launches.length;
  const before = results(missionId).length;
  assert.equal(await sendToAgent(missionId, 'next turn'), 'delivered');
  await until(() => results(missionId).length === before + 1, 'the next turn');
  assert.equal(launches.length, launched + 1, 'relaunched before the next message');
  assert.equal(launches.at(-1)?.resume, 'self-update-session', 'on its own session');
  assert.equal(dbApi.getMission(missionId)?.status, 'running');
  assert.ok(!completed.includes(missionId), 'the relaunch is not the end of the mission');
}

test('skill_attach on its own agent: the call answers, the turn ends, the other processes restart', async () => {
  const caller = await liveMission();
  const sibling = await liveMission();

  const answer = await callFromOwnTurn(caller, 'POST', '/api/skill-attachments', { skill: 'self-skill', scope: 'agent', target: AGENT, mode: 'import' });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal(answer.body._killed, 1, 'the sibling mission is stopped');
  assert.equal(answer.body._restart_pending, 1, 'the caller is relaunched later');
  assert.equal(listSkillAttachments({ scope: 'agent', target: AGENT }).length, 1);
  await until(() => !isRunning(sibling), 'the sibling stopped');
  assert.ok(!completed.includes(caller));
  await relaunchedOnNextMessage(caller);

  const id = listSkillAttachments({ scope: 'agent', target: AGENT })[0]!.id;
  const detached = await callFromOwnTurn(caller, 'DELETE', `/api/skill-attachments/${id}`);
  assert.equal(detached.status, 200, JSON.stringify(detached.body));
  assert.equal(detached.body._restart_pending, 1);
  assert.equal(listSkillAttachments({ scope: 'agent', target: AGENT }).length, 0);
  await relaunchedOnNextMessage(caller);
});

test('agent_update on its own agent: the call answers and the change applies from the next turn', async () => {
  const caller = await liveMission();
  const answer = await callFromOwnTurn(caller, 'PATCH', `/api/agents/${AGENT}/config`, { model: 'witness' });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal(answer.body._killed, 0);
  assert.equal(answer.body._deferred, 1);
  assert.equal(loadConfig(AGENT).model, 'witness');
  await relaunchedOnNextMessage(caller);
});

test('the same with restart_missions: the caller is spared and relaunched, as before', async () => {
  const caller = await liveMission();
  const answer = await callFromOwnTurn(caller, 'PATCH', `/api/agents/${AGENT}/config`, { model: 'witness', restart_missions: true });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal(answer.body._restart_pending, 1);
  assert.equal(answer.body._deferred, 0);
  await relaunchedOnNextMessage(caller);
});

test('the editor save on its own agent: the call answers and the turn ends', async () => {
  const caller = await liveMission();
  const answer = await callFromOwnTurn(caller, 'POST', '/api/agents', { name: AGENT, system_prompt: '# self, saved\n', config: { ...CONFIG, model: 'witness' } });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal(answer.body._deferred, 1);
  await relaunchedOnNextMessage(caller);
});

test('a mission changing another agent leaves its running missions be, and they pick the change at their next message', async () => {
  const caller = await liveMission();
  upsertAgent({ name: OTHER, system_prompt: '# other\n', config: CONFIG });
  const other = await liveMission(OTHER);
  const answer = await callFromOwnTurn(caller, 'PATCH', `/api/agents/${OTHER}/config`, { permission_mode: 'acceptEdits' });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal(answer.body._killed, 0);
  assert.equal(answer.body._deferred, 1);
  assert.equal(answer.body._restart_pending, 0);
  assert.ok(isRunning(other), 'the other agent\'s mission is still running');
  assert.ok(!completed.includes(other));
  assert.equal(loadConfig(OTHER).permission_mode, 'acceptEdits');
  await relaunchedOnNextMessage(other);
  assert.equal(launches.at(-1)?.permissionMode, 'acceptEdits', 'the next start carries the new level');
  // The caller's own process was not touched: no relaunch before its next message.
  const launched = launches.length;
  const before = results(caller).length;
  assert.equal(await sendToAgent(caller, 'next turn'), 'delivered');
  await until(() => results(caller).length === before + 1, 'the next turn');
  assert.equal(launches.length, launched);
});

test('restart_missions stops the other agent\'s running missions; a new mission gets the change either way', async () => {
  upsertAgent({ name: OTHER, system_prompt: '# other\n', config: CONFIG });
  const running = await liveMission(OTHER);
  const answer = await fetch(`${base}/api/agents/${OTHER}/config`, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ permission_mode: 'plan', restart_missions: true }),
  });
  const body = await answer.json() as Record<string, unknown>;
  assert.equal(answer.status, 200, JSON.stringify(body));
  assert.equal(body._killed, 1);
  assert.equal(body._deferred, 0);
  await until(() => !isRunning(running), 'the mission restarted');
  const fresh = await liveMission(OTHER);
  assert.equal(launches.at(-1)?.permissionMode, 'plan');
  assert.ok(isRunning(fresh));
});

test('restart_missions must be a boolean', async () => {
  for (const [method, path, payload] of [
    ['PATCH', `/api/agents/${AGENT}/config`, { model: 'witness', restart_missions: 'yes' }],
    ['POST', '/api/agents', { name: AGENT, system_prompt: '# x\n', config: CONFIG, restart_missions: 1 }],
  ] as const) {
    const res = await fetch(`${base}${path}`, {
      method, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(payload),
    });
    assert.equal(res.status, 400, `${method} ${path}`);
  }
});

