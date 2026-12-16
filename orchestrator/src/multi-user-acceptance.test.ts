/**
 * The Multi-user acceptance scenario, run once on the daemon's own stack
 * (TODO #1368, audit of 13/12/2026 § 4, delivery criterion):
 *
 *   Alice and Bob work together on X, Bob alone on Y, Chloe is outside.
 *   Bob edits a shared card of X without reading Alice's private chat. Alice
 *   learns neither the name nor the activity of Y. Chloe receives no event of
 *   X. Once Bob is removed from X, what he had open or queued on X ends, Y
 *   goes on, and the history keeps what he did on X.
 *
 * Unlike the per-surface suites, every request here goes through what a real
 * browser or agent meets, in the order `kernel-boot.ts` mounts it: the real
 * authentication middleware (session cookies, mission tokens), the project
 * sharing gate, then the real route modules of projects, agents, Kanban, TO DO,
 * missions, notifications, memory and the event stream. The members are named
 * through the plugin facade (`ctx.projectMembership`), the seam the private
 * Multi-user plugin uses: this file needs none of its code.
 *
 * The three accounts hold the SAME permissions: what separates them is the
 * project sharing alone. The installation's superadmin, alone before the
 * plugin and kept through a Free downgrade, checks the single-account path.
 */
import './test-home.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import express from 'express';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
process.env.TIMON_LOAD_THRESHOLD = '1000';

const { paidTestLicense } = await import('../tests/helpers/paid-license.js');
await import('../tests/helpers/claude-provider.js');
const { createTestAccount, grantTestPermissions, serveTestAccounts, stopServingTestAccounts } = await import('../tests/helpers/accounts.js');
const { waitUntil, quietWindow } = await import('../tests/helpers/wait-until.js');
const { SETUP_ROLE_PRESETS } = await import('../tests/helpers/presets.js');
const { dbApi, setMissionProjectResolver, setTaskProjectResolver } = await import('./db.js');
const { AGENTS_DIR } = await import('./paths.js');
const { bus } = await import('./bus.js');
const { createProject } = await import('./projects.js');
const { setLicenseState } = await import('./license/runtime.js');
const { unlicensed } = await import('./license/license.js');
const { createDaemonAuthMiddleware } = await import('./plugins-bundled/http/auth.js');
const { createProjectSharingGate } = await import('./users/sharing-gate.js');
const { projectSharingEnforced, onProjectMembershipChange } = await import('./users/project-access.js');
const { createProjectMembershipFacade } = await import('./plugins/project-membership-facade.js');
const { hashSessionToken, issueSessionToken, SESSION_COOKIE } = await import('./users/session.js');
const { issueMissionApiToken } = await import('./users/api-tokens.js');
const { sseHandler } = await import('./sse.js');
const { ownerHold } = await import('./dispatcher.js');
const { assertRoutineOwnerMayRun } = await import('./routines.js');
const { stopMissionsOutOfProject } = await import('./account-revocation.js');
const { registerRoutes: registerProjectRoutes } = await import('./plugins-bundled/projects/routes.js');
const { registerRoutes: registerAgentRoutes } = await import('./plugins-bundled/agents/routes.js');
const { registerRoutes: registerKanbanRoutes } = await import('./plugins-bundled/kanban/routes.js');
const { registerRoutes: registerTodoRoutes } = await import('./plugins-bundled/kanban/project-todo-routes.js');
const { registerRoutes: registerMissionRoutes } = await import('./plugins-bundled/missions/routes.js');
const { registerMissionShareRoutes } = await import('./plugins-bundled/missions/share-routes.js');
const { registerRoutes: registerNotificationRoutes } = await import('./plugins-bundled/notifications/routes.js');
const { registerRoutes: registerMemoryRoutes } = await import('./plugins-bundled/memory/routes.js');
import type { ProjectRole } from './users/project-access.js';

// ── The installation ───────────────────────────────────────────────────────

/**
 * What a member holds on this installation, the same for all three: the
 * Employee preset, plus the board and the agents of the projects they work on.
 * `agents:manage` is what a mission token keeps of an agent right
 * (`MISSION_TOKEN_PERMISSIONS`): without it, Alice's agent could read no agent
 * at all and the checks on its tools would prove nothing.
 */
const EMPLOYEE = SETUP_ROLE_PRESETS.find((preset) => preset.key === 'employee')!.permissions;
const MEMBER_PERMISSIONS = [...EMPLOYEE, 'projects:read', 'agents:read', 'agents:manage', 'kanban:read', 'kanban:write', 'notify'];

const root = createTestAccount(dbApi, { email: 'acceptance-root@test.local', name: 'Root', passwordHash: 'unused', isSuperadmin: true, createdAt: 1_000 });
const alice = createTestAccount(dbApi, { email: 'acceptance-alice@test.local', name: 'Alice', passwordHash: 'unused', createdAt: 2_000 });
const bob = createTestAccount(dbApi, { email: 'acceptance-bob@test.local', name: 'Bob', passwordHash: 'unused', createdAt: 3_000 });
const chloe = createTestAccount(dbApi, { email: 'acceptance-chloe@test.local', name: 'Chloe', passwordHash: 'unused', createdAt: 4_000 });
for (const account of [alice, bob, chloe]) grantTestPermissions(dbApi, account.id, MEMBER_PERMISSIONS);

const folder = (name: string) => realpathSync.native(mkdtempSync(join(tmpdir(), `timon-acceptance-${name}-`)));
createProject('x', { name: 'Project X', cwd: folder('x') });
createProject('y', { name: 'Codename Y', cwd: folder('y') });
dbApi.setProjectOwner('y', bob.id);
for (const [name, project] of [['x.coder', 'x'], ['y.coder', 'y']] as const) {
  mkdirSync(join(AGENTS_DIR, name), { recursive: true });
  writeFileSync(join(AGENTS_DIR, name, 'config.json'), JSON.stringify({ project, cwd: process.env.TIMON_HOME }));
}
// How the daemon resolves a mission's or a task's project: its own column,
// else its agent's project (`agents-projects`, read here without the module).
const projectOfAgent = (agent: string | null | undefined) => (agent === 'x.coder' ? 'x' : agent === 'y.coder' ? 'y' : null);
setTaskProjectResolver((project, agent) => project || projectOfAgent(agent));
setMissionProjectResolver((taskProject, _cwd, agent) => taskProject?.trim() || projectOfAgent(agent));

// Alice's card of X, run by her mission: the card is shared, the chat is hers.
const aliceCardX = 'task-acceptance-alice-x';
const aliceMissionX = 'm-acceptance-alice-x';
dbApi.createTask(aliceCardX, 'Ship the login page', 'x.coder', { project: 'x', ownerUserId: alice.id, type: 'research' });
dbApi.createMission(aliceMissionX, 'x.coder', 'alice private brief', undefined, alice.id);
dbApi.setMissionLineage(aliceMissionX, { taskId: aliceCardX });
dbApi.assignTaskMission(aliceCardX, aliceMissionX);
dbApi.insertEvent(aliceMissionX, 'assistant', { text: 'alice-private-transcript' });

// Bob's work: a queued card and a running mission on each project.
const bobCardX = 'task-acceptance-bob-x';
const bobCardY = 'task-acceptance-bob-y';
const bobMissionX = 'm-acceptance-bob-x';
const bobMissionY = 'm-acceptance-bob-y';
dbApi.createTask(bobCardX, 'Review the login page', 'x.coder', { project: 'x', ownerUserId: bob.id, type: 'chore' });
dbApi.createTask(bobCardY, 'Draft the Y acquisition memo', 'y.coder', { project: 'y', ownerUserId: bob.id, type: 'chore' });
dbApi.createMission(bobMissionX, 'x.coder', 'bob on x', undefined, bob.id);
dbApi.createMission(bobMissionY, 'y.coder', 'bob on y', undefined, bob.id);
dbApi.insertEvent(bobMissionY, 'assistant', { text: 'bob-y-transcript' });

// Chloe's own conversation, on no project: her stream's witness.
const chloeMission = 'm-acceptance-chloe';
dbApi.createMission(chloeMission, 'helper', 'chloe alone', undefined, chloe.id);

// What Y would leak through its side doors: an idea, a memory rule, a notification.
const bobIdeaY = dbApi.insertProjectTodo({ text: 'Codename Y: buy Acme', project: 'y', ownerUserId: bob.id }).id;
const aliceIdeaX = dbApi.insertProjectTodo({ text: 'Dark mode for X', project: 'x', ownerUserId: alice.id }).id;
const ruleY = dbApi.insertRule({ scope: 'project', project: 'y', kind: 'pitfall', text: 'Y: the Acme deal is confidential' });
const ruleX = dbApi.insertRule({ scope: 'project', project: 'x', kind: 'pitfall', text: 'X: release through staging' });
dbApi.createNotification({ id: 'n-acceptance-bob-x', type: 'report', title: 'bob-x-report', taskId: bobCardX, ownerUserId: bob.id });
dbApi.createNotification({ id: 'n-acceptance-bob-y', type: 'report', title: 'bob-y-report', taskId: bobCardY, ownerUserId: bob.id });

// ── The daemon's stack, in kernel-boot order ─────────────────────────────

const OPERATOR_TOKEN = 'acceptance-operator-token';
const app = express();
app.use(createDaemonAuthMiddleware({ token: OPERATOR_TOKEN, required: true }));
app.use(createProjectSharingGate());
app.use(express.json());
registerProjectRoutes(app);
registerAgentRoutes(app);
registerKanbanRoutes(app);
registerTodoRoutes(app);
registerMissionRoutes(app);
registerMissionShareRoutes(app);
registerNotificationRoutes(app);
registerMemoryRoutes(app);
app.get('/api/stream', sseHandler);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

// What `@timon/missions` does on a membership change: the account's missions
// on a project it left stop now (`plugins-bundled/missions/index.ts`).
const killed: string[] = [];
const offMembership = onProjectMembershipChange((userId) => {
  stopMissionsOutOfProject(Date.now(), (id) => { killed.push(id); dbApi.finishMission(id, 'terminated', null); return 'killed'; }, userId);
});

const streams: Array<() => Promise<void>> = [];
after(async () => {
  for (const close of streams.splice(0)) await close();
  offMembership();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function sessionCookie(userId: string): string {
  const raw = issueSessionToken();
  dbApi.createSession({ tokenHash: hashSessionToken(raw), userId, expiresAt: Date.now() + 3_600_000 });
  return `${SESSION_COOKIE}=${raw}`;
}
const credentials: Record<string, Record<string, string>> = {
  root: { cookie: sessionCookie(root.id) },
  alice: { cookie: sessionCookie(alice.id) },
  bob: { cookie: sessionCookie(bob.id) },
  chloe: { cookie: sessionCookie(chloe.id) },
  // Alice's agent, through the token its mission is given: what the MCP tools send.
  aliceAgent: { authorization: `Bearer ${issueMissionApiToken(aliceMissionX)}` },
  anonymous: {},
};
type Who = keyof typeof credentials;
type Reply = { status: number; json: Record<string, unknown> };

async function call(method: string, path: string, who: Who, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = { 'content-type': 'application/json', ...credentials[who] };
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> };
}
async function read(path: string, who: Who): Promise<Record<string, unknown>> {
  const res = await call('GET', path, who);
  assert.equal(res.status, 200, `${who} GET ${path}: ${JSON.stringify(res.json)}`);
  return res.json;
}

const projectsOf = async (who: Who) => ((await read('/api/projects', who)).projects as { slug: string }[]).map((p) => p.slug).sort();
const boardOf = async (who: Who) => ((await read('/api/tasks?full=1', who)).tasks as { id: string }[]).map((t) => t.id).sort();
const notebookOf = async (who: Who) => ((await read('/api/project-todo?limit=100', who)).items as { id: number }[]).map((i) => i.id).sort((a, b) => a - b);
const missionsOf = async (who: Who) => ((await read('/api/missions?limit=200', who)).missions as { id: string }[]).map((m) => m.id).sort();
const agentsOf = async (who: Who) => ((await read('/api/agents', who)).agents as { name: string }[]).map((a) => a.name);
const rulesOf = async (who: Who) => ((await read('/api/memory/rules', who)).rules as { id: number }[]).map((r) => r.id);
const notificationsOf = async (who: Who) => ((await read('/api/notifications?limit=200', who)).notifications as { id: string }[]).map((n) => n.id).sort();

/** The global event stream of `who`, read over HTTP as a browser tab reads it. */
async function openStream(who: Who): Promise<{ text: () => string; close: () => Promise<void> }> {
  const abort = new AbortController();
  const res = await fetch(`${base}/api/stream`, { headers: credentials[who], signal: abort.signal });
  assert.equal(res.status, 200, `${who} opens the stream`);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const pump = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
      }
    } catch { /* aborted at close */ }
  })();
  const close = async () => { abort.abort(); await pump; };
  streams.push(close);
  return { text: () => buffer, close };
}
function say(missionId: string, text: string): void {
  bus.publish({ kind: 'event', missionId, type: 'assistant', timestamp: Date.now(), payload: { text } });
}

// The memberships the private plugin keeps in its directory, named to the
// core through the facade it is given.
const memberships: Record<string, { project: string; role: ProjectRole }[]> = {
  [alice.id]: [{ project: 'x', role: 'contributor' }],
  [bob.id]: [{ project: 'x', role: 'contributor' }],
};
let unloadPlugin: () => void = () => {};
let membership: { invalidate(userId?: string): void } | null = null;
function loadMultiUserPlugin(): void {
  const disposers: Array<() => void> = [];
  const facade = createProjectMembershipFacade({
    pluginId: 'acceptance-team',
    assertPermission: () => {},
    trusted: true,
    onUnload: (fn) => { disposers.push(fn); },
  });
  membership = facade.register((userId) => memberships[userId] ?? []);
  unloadPlugin = () => { for (const fn of disposers.splice(0)) fn(); membership = null; };
}

// ── The scenario ───────────────────────────────────────────────────────────

test('alone on the installation, the superadmin sees and runs everything: nothing is shared yet', async () => {
  assert.equal(projectSharingEnforced(), false);
  assert.deepEqual(await projectsOf('root'), ['x', 'y']);
  const board = await boardOf('root');
  for (const id of [aliceCardX, bobCardX, bobCardY]) assert.ok(board.includes(id), id);
  assert.equal((await read(`/api/missions/${aliceMissionX}`, 'root')).id, aliceMissionX);
  assert.equal(ownerHold(dbApi.getTask(aliceCardX)!), false);
});

test('an anonymous caller is refused on every surface of the scenario', async () => {
  for (const path of [
    '/api/projects', '/api/projects/x/meta', '/api/agents', '/api/agents/x.coder', '/api/tasks',
    `/api/tasks/${aliceCardX}`, '/api/project-todo', '/api/missions', `/api/missions/${aliceMissionX}`,
    '/api/notifications', '/api/memory/rules', '/api/stream',
  ]) {
    assert.equal((await call('GET', path, 'anonymous')).status, 401, path);
  }
  assert.equal((await call('PUT', `/api/tasks/${aliceCardX}`, 'anonymous', { title: 'taken' })).status, 401);
});

test('Multi-user names the members: Alice and Bob share X, Bob owns Y, Chloe has nothing', async () => {
  loadMultiUserPlugin();
  assert.equal(projectSharingEnforced(), true);
  assert.deepEqual(await projectsOf('alice'), ['x']);
  assert.deepEqual(await projectsOf('bob'), ['x', 'y']);
  assert.deepEqual(await projectsOf('chloe'), []);
  assert.deepEqual(await projectsOf('root'), ['x', 'y'], 'the superadmin keeps the whole installation');
});

test('Alice learns neither the name nor the activity of Y', async () => {
  const unknown = await call('GET', '/api/projects/never-created/meta', 'alice');
  const hidden = await call('GET', '/api/projects/y/meta', 'alice');
  assert.equal(hidden.status, 404);
  assert.equal(hidden.status, unknown.status, 'Y answers like a project that does not exist');
  assert.equal(hidden.json.code, unknown.json.code);
  assert.doesNotMatch(JSON.stringify(hidden.json), /Codename/);

  const unknownAgent = await call('GET', '/api/agents/nobody.coder', 'alice');
  const hiddenAgent = await call('GET', '/api/agents/y.coder', 'alice');
  assert.equal(hiddenAgent.status, 404);
  assert.equal(hiddenAgent.status, unknownAgent.status);
  assert.ok(!(await agentsOf('alice')).includes('y.coder'));
  assert.ok((await agentsOf('alice')).includes('x.coder'));

  const activity = JSON.stringify(await read('/api/projects/activity', 'alice'));
  assert.doesNotMatch(activity, /"y"|y\.coder|Codename/);
  assert.ok(!(await boardOf('alice')).includes(bobCardY));
  assert.ok(!(await notebookOf('alice')).includes(bobIdeaY));
  assert.ok(!(await missionsOf('alice')).includes(bobMissionY));
  assert.ok(!(await rulesOf('alice')).includes(ruleY));
  assert.ok((await rulesOf('alice')).includes(ruleX));
  assert.equal((await call('GET', `/api/tasks/${bobCardY}`, 'alice')).status, 404);
  assert.equal((await call('GET', `/api/missions/${bobMissionY}`, 'alice')).status, 404);
});

test('Alice\'s agent reads no further than Alice: Y stays out of its tools (TODO #1330)', async () => {
  assert.ok(!(await agentsOf('aliceAgent')).includes('y.coder'), 'agent_list');
  assert.ok(!(await rulesOf('aliceAgent')).includes(ruleY), 'memory_rule_list');
  assert.ok(!(await boardOf('aliceAgent')).includes(bobCardY), 'kanban_list');
  const hitsOf = async (who: Who) => (await read('/api/memory/search?q=Acme', who)).hits as unknown[];
  assert.ok((await hitsOf('root')).length > 0, 'the superadmin finds the rule of Y');
  assert.deepEqual(await hitsOf('aliceAgent'), [], 'memory_search');
  assert.doesNotMatch(JSON.stringify(await read('/api/memory/overview', 'aliceAgent')), /"y"|y\.coder|Acme/, 'memory_overview');
  // The tools that name an agent or a project: X opens to her agent, Y answers
  // like an agent or a project that does not exist.
  for (const [tool, onX, onY] of [
    ['agent_get', '/api/agents/x.coder', '/api/agents/y.coder'],
    ['agent_doc_list', '/api/agents/x.coder/docs', '/api/agents/y.coder/docs'],
    ['skill_resolve', '/api/agents/x.coder/skills', '/api/agents/y.coder/skills'],
    ['skill_reads', '/api/agents/x.coder/skill-reads', '/api/agents/y.coder/skill-reads'],
    ['memory_show', '/api/projects/x/memory', '/api/projects/y/memory'],
    ['project meta', '/api/projects/x/meta', '/api/projects/y/meta'],
  ] as const) {
    const open = await call('GET', onX, 'aliceAgent');
    assert.equal(open.status, 200, `${tool} on X: ${JSON.stringify(open.json)}`);
    const closed = await call('GET', onY, 'aliceAgent');
    assert.equal(closed.status, 404, `${tool} on Y`);
    assert.doesNotMatch(JSON.stringify(closed.json), /Codename|Acme/, tool);
  }
});

test('Bob edits Alice\'s card of X without reading her conversation', async () => {
  assert.ok((await boardOf('bob')).includes(aliceCardX), 'the card of X is on his board');
  assert.ok((await notebookOf('bob')).includes(aliceIdeaX), 'and her idea of X in his notebook');
  const edit = await call('PUT', `/api/tasks/${aliceCardX}`, 'bob', { title: 'Ship the login page (reviewed)' });
  assert.equal(edit.status, 200, JSON.stringify(edit.json));
  const card = dbApi.getTask(aliceCardX)!;
  assert.equal(card.title, 'Ship the login page (reviewed)');
  assert.equal(card.owner_user_id, alice.id, 'the card keeps its author');

  const chat = await call('GET', `/api/missions/${aliceMissionX}`, 'bob');
  assert.equal(chat.status, 404, 'her chat answers like a missing one');
  assert.doesNotMatch(JSON.stringify(chat.json), /alice-private-transcript/);
  assert.ok(!(await missionsOf('bob')).includes(aliceMissionX));
  assert.match(JSON.stringify(await read(`/api/missions/${aliceMissionX}`, 'alice')), /alice-private-transcript/);
});

test('Chloe, with the same permissions, neither sees nor touches X', async () => {
  assert.deepEqual(await boardOf('chloe'), []);
  assert.deepEqual(await notebookOf('chloe'), []);
  assert.deepEqual(await missionsOf('chloe'), [chloeMission]);
  assert.ok(!(await agentsOf('chloe')).includes('x.coder'));
  assert.equal((await call('GET', '/api/projects/x/meta', 'chloe')).status, 404);
  assert.equal((await call('PUT', `/api/tasks/${aliceCardX}`, 'chloe', { title: 'taken' })).status, 404);
  assert.equal(dbApi.getTask(aliceCardX)!.title, 'Ship the login page (reviewed)');
});

test('the event stream: Chloe hears nothing of X, Alice nothing of Y, Bob both', async () => {
  const chloeStream = await openStream('chloe');
  const aliceStream = await openStream('alice');
  const bobStream = await openStream('bob');
  say(aliceMissionX, 'x-line-from-alice');
  say(bobMissionX, 'x-line-from-bob');
  say(bobMissionY, 'y-line-from-bob');
  bus.publish({ kind: 'task_done', taskId: aliceCardX });
  say(chloeMission, 'chloe-witness');
  say(aliceMissionX, 'alice-witness');
  say(bobMissionY, 'bob-witness');
  await waitUntil(() => chloeStream.text().includes('chloe-witness'), 'Chloe\'s own line');
  await waitUntil(() => aliceStream.text().includes('alice-witness'), 'Alice\'s own line');
  await waitUntil(() => bobStream.text().includes('bob-witness'), 'Bob\'s own line');

  assert.doesNotMatch(chloeStream.text(), /x-line|y-line|task-acceptance/);
  assert.doesNotMatch(aliceStream.text(), /y-line-from-bob/);
  assert.doesNotMatch(aliceStream.text(), /x-line-from-bob/, 'Bob\'s conversation of X is his, even to Alice');
  assert.match(bobStream.text(), /y-line-from-bob/);
  assert.match(bobStream.text(), new RegExp(aliceCardX), 'the shared card\'s closure reaches Bob');
  assert.doesNotMatch(bobStream.text(), /x-line-from-alice/, 'never Alice\'s chat');
  for (const s of [chloeStream, aliceStream, bobStream]) await s.close();
});

test('Bob removed from X: what he had open or queued on X ends, Y goes on, the history stays', async (t) => {
  const bobStream = await openStream('bob');
  say(bobMissionX, 'before-removal');
  await waitUntil(() => bobStream.text().includes('before-removal'), 'Bob hears X before his removal');

  memberships[bob.id] = [];
  membership!.invalidate(bob.id);

  // Running work: his mission of X stops at once, not his mission of Y nor Alice's.
  assert.deepEqual(killed, [bobMissionX]);
  // Deferred work: his queued card of X is blocked, his card of Y and Alice's go on.
  assert.equal(ownerHold(dbApi.getTask(bobCardX)!), true);
  assert.equal(dbApi.getTask(bobCardX)!.status, 'BLOCKED');
  assert.equal(ownerHold(dbApi.getTask(bobCardY)!), false);
  assert.equal(ownerHold(dbApi.getTask(aliceCardX)!), false);
  assert.throws(() => assertRoutineOwnerMayRun(bob.id, 'x.coder'), /may no longer launch work/);
  assert.doesNotThrow(() => assertRoutineOwnerMayRun(bob.id, 'y.coder'));

  // His open stream: X goes quiet within the recheck delay, Y goes on.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(5_000);
  say(bobMissionX, 'x-after-removal');
  bus.publish({ kind: 'task_done', taskId: aliceCardX });
  say(bobMissionY, 'y-after-removal');
  t.mock.timers.reset();
  await waitUntil(() => bobStream.text().includes('y-after-removal'), 'Bob still hears Y');
  await quietWindow();
  const afterRemoval = bobStream.text().slice(bobStream.text().indexOf('before-removal'));
  assert.doesNotMatch(afterRemoval, /x-after-removal/);
  assert.equal(afterRemoval.match(new RegExp(aliceCardX, 'g'))?.length ?? 0, 0, 'the card of X closes out of his sight');
  await bobStream.close();

  // His screens: X is gone, Y is whole.
  assert.deepEqual(await projectsOf('bob'), ['y']);
  const board = await boardOf('bob');
  assert.ok(!board.includes(aliceCardX) && !board.includes(bobCardX), 'no card of X, his own included');
  assert.ok(board.includes(bobCardY));
  assert.equal((await call('PUT', `/api/tasks/${aliceCardX}`, 'bob', { title: 'one more edit' })).status, 404);
  assert.equal((await call('GET', '/api/projects/x/meta', 'bob')).status, 404);
  assert.deepEqual(await missionsOf('bob'), [bobMissionY], 'his conversation of X leaves his list');
  assert.deepEqual(await notificationsOf('bob'), ['n-acceptance-bob-y']);

  // The history of X keeps what he did there.
  const aliceBoard = await boardOf('alice');
  assert.ok(aliceBoard.includes(bobCardX), 'his card of X stays on the board of X');
  assert.equal(dbApi.getTask(bobCardX)!.owner_user_id, bob.id, 'under his name');
  assert.equal(dbApi.getTask(aliceCardX)!.title, 'Ship the login page (reviewed)', 'his edit stays');
  assert.ok(dbApi.getMission(bobMissionX), 'his stopped mission is kept, not deleted');
  assert.ok((await missionsOf('root')).includes(bobMissionX), 'the superadmin still reads it');
});

test('a Free downgrade keeps only the superadmin; Pro back, every access returns as it was', async () => {
  unloadPlugin();
  stopServingTestAccounts();
  setLicenseState(unlicensed('expired'));
  try {
    for (const who of ['alice', 'bob', 'chloe', 'aliceAgent'] as const) {
      const refused = await call('GET', '/api/projects', who);
      assert.equal(refused.status, 403, who);
      assert.equal(refused.json.code, 'free_account_restricted', who);
    }
    assert.deepEqual(await projectsOf('root'), ['x', 'y'], 'the superadmin works on, alone');
    assert.ok((await boardOf('root')).includes(bobCardY));
    assert.equal(projectSharingEnforced(), true, 'a project once shared does not reopen to everyone');
  } finally {
    setLicenseState(paidTestLicense());
    serveTestAccounts();
    loadMultiUserPlugin();
  }
  assert.deepEqual(await projectsOf('alice'), ['x'], 'the same session, the same projects');
  assert.deepEqual(await projectsOf('bob'), ['y'], 'his removal from X held through the downgrade');
  assert.ok((await boardOf('alice')).includes(aliceCardX));
  assert.equal((await read(`/api/missions/${aliceMissionX}`, 'alice')).id, aliceMissionX);
  assert.deepEqual(await projectsOf('chloe'), []);
});
