/**
 * Private conversations and their explicit share, over HTTP. Alice owns a
 * mission that runs a task of X; Bob works with her; Chloe is outside; an
 * auditor reads every mission; the operator holds the daemon token.
 *
 * Each object keeps its own visibility: reading Alice's task card, its trace
 * or its waiting approval never opens her conversation. A share opens that one
 * conversation to Bob, for reading: never sending, steering, approving, the
 * provider session nor the children. Withdrawing it, or Bob leaving it, closes
 * it again, open event streams included.
 */
import '../../test-home.js';
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { Request, Response } from 'express';
import type { RequestAuth } from '../../users/identity.js';

await import('../../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
const { createTestAccount, grantTestPermissions } = await import('../../../tests/helpers/accounts.js');
const { dbApi } = await import('../../db.js');
const { registerRoutes } = await import('./routes.js');
const { registerMissionShareRoutes } = await import('./share-routes.js');
const { registerRoutes: registerKanbanRoutes } = await import('../kanban/routes.js');
const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { sseHandler } = await import('../../sse.js');
const { bus } = await import('../../bus.js');
const { hashSessionToken, SESSION_COOKIE } = await import('../../users/session.js');
const { sweepLiveConnections } = await import('../../users/live-connections.js');
const { requestPermission, resolvePermission, listPending } = await import('../../permissions.js');
const { upsertAgent, resolveSpawnResume } = await import('../../agent.js');
const { registerDialect, registerProfile } = await import('../../backends/registry.js');
const { memoryDialect } = await import('../../../tests/helpers/example-dialects.js') as {
  memoryDialect: import('../../backends/types.js').RemoteDialect;
};

const root = createTestAccount(dbApi, { email: 'share-root@test.local', name: 'Root', passwordHash: 'unused', isSuperadmin: true });
const alice = createTestAccount(dbApi, { email: 'share-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'share-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const chloe = createTestAccount(dbApi, { email: 'share-chloe@test.local', name: 'Chloe', passwordHash: 'unused' });
const auditor = createTestAccount(dbApi, { email: 'share-auditor@test.local', name: 'Auditor', passwordHash: 'unused' });
for (const account of [alice, bob, chloe]) grantTestPermissions(dbApi, account.id, ['missions:spawn', 'kanban:read', 'kanban:write']);
// Bob reads every card, as a shared board will let him: the card, not the conversation.
grantTestPermissions(dbApi, bob.id, ['missions:spawn', 'kanban:read', 'kanban:write', 'tasks:read:all']);
grantTestPermissions(dbApi, auditor.id, ['missions:read:all']);

// An agent on a backend whose sessions live in one CLI-wide store: the case
// where a session id alone could resume someone else's thread.
const DIALECTS = 'share-routes-test';
const disposers = [
  registerDialect(DIALECTS, 'memory-global', { ...memoryDialect, id: 'memory-global', sessionStore: 'global' }),
  registerProfile(DIALECTS, { id: 'memory-global', dialect: 'memory-global', label: 'memory-global', defaultModel: null, models: [], env: {} }),
];
after(() => { for (const dispose of disposers.reverse()) dispose(); });
const AGENT = 'share-agent';
upsertAgent({
  name: AGENT,
  system_prompt: 'You are a witness.',
  config: { backend: 'memory-global', cwd: tmpdir(), skills: [], mcp_servers: [], memory_scope: 'NONE' },
});

dbApi.upsertProject('x', {});
const aliceMission = randomUUID();
const aliceChild = randomUUID();
const TASK = `task-${aliceMission}`;
const SESSION = `sess-${randomUUID()}`;
dbApi.createMission(aliceMission, AGENT, 'alice private brief', undefined, alice.id);
dbApi.setMissionSession(aliceMission, SESSION);
dbApi.createTask(TASK, 'shared card of X', AGENT, { project: 'x', ownerUserId: alice.id });
dbApi.setMissionLineage(aliceMission, { taskId: TASK });
dbApi.assignTaskMission(TASK, aliceMission);
dbApi.insertEvent(aliceMission, 'assistant', { text: 'alice-private-transcript' });
dbApi.createMission(aliceChild, AGENT, 'delegated work', undefined, alice.id);
dbApi.setMissionLineage(aliceChild, { parentMissionId: aliceMission, parentAgent: AGENT });

const auths: Record<string, () => RequestAuth> = {
  root: () => ({ kind: 'session', user: root, isSuperadmin: true }),
  operator: () => ({ kind: 'daemon-token', user: null, isSuperadmin: true }),
  alice: () => ({ kind: 'session', user: alice, isSuperadmin: false }),
  bob: () => ({ kind: 'session', user: bob, isSuperadmin: false }),
  chloe: () => ({ kind: 'session', user: chloe, isSuperadmin: false }),
  auditor: () => ({ kind: 'session', user: auditor, isSuperadmin: false }),
  // Alice's own agent: her account, a mission token.
  'alice-mission': () => ({ kind: 'api-token', user: alice, isSuperadmin: false, permissions: ['missions:spawn'], missionId: aliceMission }),
};

type Reply = { status: number; json: Record<string, unknown> };
type Call = (method: string, path: string, who: string, body?: unknown) => Promise<Reply>;

const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.auth = auths[req.header('x-test-who') ?? '']?.(); next(); });
registerMissionShareRoutes(app);
registerRoutes(app);
registerKanbanRoutes(app);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const port = (server.address() as AddressInfo).port;
after(() => { server.close(); });

const call: Call = async (method, path, who, body) => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-test-who': who },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> };
};

const M = `/api/missions/${aliceMission}`;
const READS = [M, `${M}/messages/1`, `${M}/spans`, `${M}/spans/none`, `${M}/media/none.png`];

/** The read routes answer 404 to `who` (existence hidden), whatever their own sub-resource. */
async function cannotRead(who: string): Promise<void> {
  for (const path of READS) {
    const reply = await call('GET', path, who);
    assert.equal(reply.status, 404, `${who} ${path}`);
    assert.doesNotMatch(JSON.stringify(reply.json), /alice-private/, `${who} ${path}`);
  }
}

/** Every gesture of control refused to `who`, as for a mission it does not see. */
async function cannotControl(who: string): Promise<void> {
  const gestures: Array<[string, string, unknown]> = [
    ['POST', `${M}/steer`, { text: 'do something else' }],
    ['POST', `${M}/interrupt`, {}],
    ['POST', `${M}/title`, { title: 'renamed by someone else' }],
    ['POST', `${M}/archive`, {}],
    ['POST', `${M}/fork`, {}],
    ['POST', `${M}/model`, { model: 'x' }],
    ['POST', `${M}/permission-mode`, { mode: 'auto' }],
    ['DELETE', M, undefined],
    ['POST', `/api/agents/${aliceMission}/send`, { input: 'hello' }],
  ];
  for (const [method, path, body] of gestures) {
    const reply = await call(method, path, who, body);
    assert.ok(reply.status === 404 || reply.status === 403, `${who} ${method} ${path} → ${reply.status}`);
  }
  assert.equal(dbApi.getMission(aliceMission)?.title ?? null, null, 'nothing renamed');
}

test('an anonymous caller is refused every share route by the real middleware', async () => {
  const guarded = express();
  guarded.use(createDaemonAuthMiddleware({ token: 'daemon-secret-for-test', required: true }));
  guarded.use(express.json());
  registerMissionShareRoutes(guarded);
  const s = guarded.listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  try {
    const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    for (const [method, path] of [
      ['GET', '/api/missions/shared'], ['GET', `${M}/shares`], ['GET', `${M}/share-candidates`],
      ['PUT', `${M}/shares/${bob.id}`], ['DELETE', `${M}/shares/${bob.id}`],
    ] as const) {
      assert.equal((await fetch(`${base}${path}`, { method })).status, 401, `${method} ${path}`);
    }
  } finally {
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  assert.deepEqual(dbApi.listMissionShares(aliceMission), []);
});

test('a conversation is private: Bob and Chloe neither read nor control it', async () => {
  await cannotRead('bob');
  await cannotRead('chloe');
  await cannotControl('bob');
  const own = await call('GET', M, 'alice');
  assert.equal(own.status, 200);
  assert.equal(own.json.access, 'control');
  // The auditor reads every mission, as before.
  assert.equal((await call('GET', M, 'auditor')).json.access, 'control');
});

test('reading the card does not open the conversation, its trace nor its approval', async () => {
  const pending = requestPermission({
    mission_id: aliceMission, agent: AGENT, tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'tu-share',
  });
  try {
    const card = await call('GET', `/api/tasks/${TASK}`, 'bob');
    assert.equal(card.status, 200, 'Bob reads the card');
    const task = card.json.task as { mission_id: string; pending_permission?: unknown };
    assert.equal(task.mission_id, aliceMission);
    assert.equal(task.pending_permission, null, 'the waiting card is not his to see');
    await cannotRead('bob');
    const trace = await call('GET', `/api/trace/${aliceMission}`, 'bob');
    assert.equal(trace.status, 404, 'no mission of the trace is his');
    const cards = await call('GET', `/api/permissions?mission_id=${aliceMission}`, 'bob');
    assert.deepEqual(cards.json.pending, []);
    const cardId = listPending(aliceMission)[0]!.id;
    const answer = await call('POST', `/api/permissions/${cardId}/resolve`, 'bob', { behavior: 'allow' });
    assert.equal(answer.status, 404);
    assert.equal(listPending(aliceMission).length, 1, 'still waiting for Alice');
  } finally {
    resolvePermission(listPending(aliceMission)[0]!.id, { behavior: 'deny', message: 'test over' });
    await pending;
  }
});

test('only Alice, at her screen, shares her conversation', async () => {
  const byAgent = await call('PUT', `${M}/shares/${bob.id}`, 'alice-mission');
  assert.equal(byAgent.status, 403);
  assert.equal(byAgent.json.code, 'mission_share_person_only');
  const byOperator = await call('PUT', `${M}/shares/${bob.id}`, 'operator');
  assert.equal(byOperator.status, 403);
  const byAuditor = await call('PUT', `${M}/shares/${bob.id}`, 'auditor');
  assert.equal(byAuditor.status, 403);
  assert.equal(byAuditor.json.code, 'mission_share_owner_only');
  // Chloe cannot even learn that it exists.
  assert.equal((await call('PUT', `${M}/shares/${chloe.id}`, 'chloe')).status, 404);
  assert.deepEqual(dbApi.listMissionShares(aliceMission), []);
  // Refusals of the target, by name.
  assert.equal((await call('PUT', `${M}/shares/${alice.id}`, 'alice')).json.code, 'mission_share_self');
  assert.equal((await call('PUT', `${M}/shares/${root.id}`, 'alice')).json.code, 'mission_share_reader_sees_all');
  const unknown = await call('PUT', `${M}/shares/nobody`, 'alice');
  assert.equal(unknown.status, 404);
  assert.equal(unknown.json.code, 'mission_share_account_unknown');
});

test('Alice sees whom she may share with: never herself, the superadmin or the auditor', async () => {
  const candidates = await call('GET', `${M}/share-candidates`, 'alice');
  assert.equal(candidates.status, 200);
  const ids = (candidates.json.candidates as { id: string }[]).map((c) => c.id).sort();
  assert.deepEqual(ids, [bob.id, chloe.id].sort());
  assert.equal((await call('GET', `${M}/share-candidates`, 'bob')).status, 404);
});

test('shared with Bob: he reads that conversation, read-only, and nothing around it', async () => {
  const shared = await call('PUT', `${M}/shares/${bob.id}`, 'alice');
  assert.equal(shared.status, 201);
  assert.deepEqual((shared.json.shares as { user_id: string }[]).map((s) => s.user_id), [bob.id]);
  assert.equal((await call('PUT', `${M}/shares/${bob.id}`, 'alice')).status, 200, 'sharing again changes nothing');

  const read = await call('GET', M, 'bob');
  assert.equal(read.status, 200);
  assert.equal(read.json.access, 'read');
  assert.match(JSON.stringify(read.json.events), /alice-private-transcript/);
  assert.equal(read.json.pending_action_id, null);
  assert.deepEqual(read.json.children, [], 'her delegations stay hers');
  assert.equal((await call('GET', `${M}/spans`, 'bob')).status, 200);
  assert.equal((await call('GET', `/api/missions/${aliceChild}`, 'bob')).status, 404);

  // Read-only: every gesture of control is still refused.
  await cannotControl('bob');
  assert.equal((await call('GET', `${M}/shares`, 'bob')).status, 403, 'who else reads it is Alice\'s');

  // His list of conversations shared with him; Chloe's stays empty.
  const mine = await call('GET', '/api/missions/shared', 'bob');
  assert.deepEqual((mine.json.missions as { id: string; owner: { name: string } }[]).map((m) => [m.id, m.owner.name]), [[aliceMission, 'Alice']]);
  assert.deepEqual((await call('GET', '/api/missions/shared', 'chloe')).json.missions, []);
  await cannotRead('chloe');
  assert.deepEqual(((await call('GET', `${M}/shares`, 'alice')).json.shares as { name: string }[]).map((s) => s.name), ['Bob']);
});

test('shared with Bob: the approval card and every other write still answer only to Alice', async () => {
  assert.equal((await call('GET', M, 'bob')).json.access, 'read', 'the share of the previous test holds');
  const pending = requestPermission({
    mission_id: aliceMission, agent: AGENT, tool_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'tu-shared',
  });
  try {
    const cardId = listPending(aliceMission)[0]!.id;
    assert.equal((await call('GET', M, 'bob')).json.pending_action_id, null, 'he sees that it waits, not the card');
    assert.deepEqual((await call('GET', `/api/permissions?mission_id=${aliceMission}`, 'bob')).json.pending, []);
    const answer = await call('POST', `/api/permissions/${cardId}/resolve`, 'bob', { behavior: 'allow' });
    assert.equal(answer.status, 404);
    assert.equal(listPending(aliceMission).length, 1, 'still waiting for Alice');
  } finally {
    resolvePermission(listPending(aliceMission)[0]!.id, { behavior: 'deny', message: 'test over' });
    await pending;
  }
  const writes: Array<[string, string, unknown]> = [
    ['POST', `${M}/media`, { path: '/tmp/none.png' }],
    ['POST', `${M}/messages`, { text: 'words put in the agent\'s mouth' }],
    ['POST', `${M}/rewind`, { event_id: 1 }],
    ['POST', `${M}/compact`, {}],
    ['POST', `${M}/reasoning-effort`, { effort: 'low' }],
    ['POST', `${M}/backend`, { backend: 'memory-global' }],
    ['POST', `${M}/purge`, {}],
    ['POST', `${M}/spans/rebuild`, {}],
  ];
  for (const [method, path, body] of writes) {
    const reply = await call(method, path, 'bob', body);
    assert.ok(reply.status === 404 || reply.status === 403, `bob ${method} ${path} → ${reply.status}`);
  }
  assert.match(JSON.stringify(dbApi.listEvents(aliceMission)), /alice-private-transcript/, 'nothing rewound nor purged');
  assert.doesNotMatch(JSON.stringify(dbApi.listEvents(aliceMission)), /agent's mouth/);
});

test('a share never hands over the provider session: resuming it stays Alice\'s', () => {
  assert.equal(resolveSpawnResume(AGENT, randomUUID(), SESSION, null, alice.id), SESSION);
  assert.equal(resolveSpawnResume(AGENT, randomUUID(), SESSION, null, bob.id), null);
  assert.equal(dbApi.getLatestSessionForAgent(AGENT, bob.id), null);
});

test('the continue-session route never continues Alice\'s open mission for Bob', async () => {
  assert.equal(dbApi.getMission(aliceMission)?.status, 'running', 'her mission is open on that session');
  // Bob gets a refusal or a mission of his own: never a turn delivered into
  // Alice's conversation, and never her session.
  const reply = await call('POST', '/api/missions', 'bob', { agent_name: AGENT, resume_session_id: SESSION, mission: 'continue' });
  assert.notEqual(reply.json.mission_id, aliceMission);
  assert.notEqual(reply.json.continued, true);
  const spawned = typeof reply.json.mission_id === 'string' ? dbApi.getMission(reply.json.mission_id) : undefined;
  if (spawned) {
    assert.equal(spawned.owner_user_id, bob.id);
    assert.notEqual(spawned.session_id, SESSION);
  }
  assert.doesNotMatch(JSON.stringify(dbApi.listEvents(aliceMission)), /"continue"/);
});

/** A per-mission event stream, on the real handler. */
function openStream(missionId: string, auth: RequestAuth, headers: Record<string, string> = {}) {
  const state = { chunks: [] as string[], status: 200, destroyed: false };
  const res = new EventEmitter() as unknown as Response & EventEmitter;
  Object.assign(res, {
    set: () => res,
    flushHeaders: () => {},
    write: (s: string) => { state.chunks.push(s); return true; },
    status(code: number) { state.status = code; return res; },
    json() { return res; },
    destroy() { state.destroyed = true; (res as unknown as EventEmitter).emit('close'); },
  });
  const req = new EventEmitter() as unknown as Request & EventEmitter;
  Object.assign(req, { params: { id: missionId }, query: {}, headers, auth });
  sseHandler(req, res);
  return { state, close: () => (req as unknown as EventEmitter).emit('close') };
}

function publish(text: string): void {
  bus.publish({ kind: 'event', missionId: aliceMission, type: 'assistant', timestamp: Date.now(), payload: { text } });
}

test('Bob\'s live stream of the shared conversation ends the moment Alice withdraws it', async () => {
  const chloeStream = openStream(aliceMission, auths.chloe!());
  assert.equal(chloeStream.state.status, 404, 'Chloe receives no event of it');
  const stream = openStream(aliceMission, auths.bob!());
  assert.equal(stream.state.status, 200);
  publish('live-while-shared');
  assert.match(stream.state.chunks.join(''), /live-while-shared/);

  const withdrawn = await call('DELETE', `${M}/shares/${bob.id}`, 'alice');
  assert.equal(withdrawn.status, 200);
  assert.equal(stream.state.destroyed, true, 'closed at once');
  publish('after-withdrawal');
  assert.doesNotMatch(stream.state.chunks.join(''), /after-withdrawal/);
  await cannotRead('bob');
  assert.equal(openStream(aliceMission, auths.bob!()).state.status, 404, 'a reconnection is refused');
  assert.deepEqual((await call('GET', '/api/missions/shared', 'bob')).json.missions, []);
  assert.equal((await call('DELETE', `${M}/shares/${bob.id}`, 'alice')).status, 404, 'nothing left to withdraw');
});

// The periodic re-check of open streams (`users/live-connections.ts`) reads
// the mission through the owner's gate for an owner's stream: a reader's
// stream must be re-checked through the share instead, or every sweep would
// cut a share that still holds.
test('the sweep of open streams keeps Bob\'s shared reading while the share holds, and ends it after', async () => {
  const raw = `cookie-${randomUUID()}`;
  dbApi.createSession({ tokenHash: hashSessionToken(raw), userId: bob.id, expiresAt: Date.now() + 3_600_000 });
  const headers = { cookie: `${SESSION_COOKIE}=${raw}` };
  assert.equal((await call('PUT', `${M}/shares/${bob.id}`, 'alice')).status, 201);
  const stream = openStream(aliceMission, auths.bob!(), headers);
  assert.equal(stream.state.status, 200);

  sweepLiveConnections();
  assert.equal(stream.state.destroyed, false, 'a share that holds survives the sweep');
  publish('after-sweep');
  assert.match(stream.state.chunks.join(''), /after-sweep/);

  // Removed underneath, with no withdrawal signal: the sweep alone ends it.
  assert.equal(dbApi.removeMissionShare(aliceMission, bob.id), true);
  sweepLiveConnections();
  assert.equal(stream.state.destroyed, true, 'a share that no longer holds is cut by the sweep');
  publish('after-removal');
  assert.doesNotMatch(stream.state.chunks.join(''), /after-removal/);
});

test('Bob may leave a conversation shared with him; Chloe may not touch his share', async () => {
  assert.equal((await call('PUT', `${M}/shares/${bob.id}`, 'alice')).status, 201);
  assert.equal((await call('DELETE', `${M}/shares/${bob.id}`, 'chloe')).status, 404);
  assert.equal((await call('DELETE', `${M}/shares/${chloe.id}`, 'bob')).status, 403, 'a reader withdraws no one else');
  const left = await call('DELETE', `${M}/shares/${bob.id}`, 'bob');
  assert.equal(left.status, 200);
  assert.equal(left.json.shares, undefined, 'he does not learn who else reads it');
  await cannotRead('bob');
  const audit = dbApi.listAuditLog(50).map((row) => row.action);
  for (const action of ['mission.share', 'mission.unshare', 'mission.share.leave']) assert.ok(audit.includes(action), action);
});
