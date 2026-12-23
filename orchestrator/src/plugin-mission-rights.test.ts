/**
 * What a mission started by a plugin's job may do: what the same agent does for the person who
 * allowed the plugin, read again at each request, while the mission itself stays the plugin's
 * (`plugin:<id>`). Real auth, routes and approvals; only the launch of the process is replaced.
 */
import { createTestAccount, grantTestPermissions } from '../tests/helpers/accounts.js';
import './test-home.js';
import { paidTestLicense } from '../tests/helpers/paid-license.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import express from 'express';
import type { UserRow } from './db.js';
import type { PluginMissionInput } from './plugins/sdk-contract/missions.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
await import('../tests/helpers/claude-provider.js');

const { dbApi } = await import('./db.js');
const { upsertAgent } = await import('./agent.js');
const { config, setConfig } = await import('./config/load.js');
const { setLicenseState } = await import('./license/runtime.js');
const { createDelegationHandler } = await import('./mission-delegation.js');
const { createPluginContext, daemonHost } = await import('./plugins/context.js');
const { PLUGIN_API_VERSION, readManifest } = await import('./plugins/manifest.js');
const { expectPluginTree, notePluginMounted, resetPluginActivity, settlePluginTree } = await import('./plugins/plugin-activity.js');
const { suspendPluginWork } = await import('./plugins/plugin-standby.js');
const { forgetPluginSpawnApprover, recordPluginSpawnApprover } = await import('./plugins/spawn-approver.js');
const { createDaemonAuthMiddleware, missionRequestAuth, relayedPluginRouteAuth } = await import('./plugins-bundled/http/auth.js');
const { registerRoutes: missionRoutes } = await import('./plugins-bundled/missions/routes.js');
const { registerRoutes: kanbanRoutes } = await import('./plugins-bundled/kanban/routes.js');
const { registerAccountLinkRoutes } = await import('./plugins-bundled/plugins/account-links-routes.js');
const { readOnlySourceMeta } = await import('./read-only-mission.js');
const { capRemoteMissionPermissions, sourceMetaWithRemoteOrigin } = await import('./remote-origin.js');
const { sendAgentMessage } = await import('./agent-messages.js');
const { completeRequestReplies, recordRequestDelivery } = await import('./agent-request-replies.js');
const { hashApiToken, issueMissionApiToken, issueMissionDelegateToken } = await import('./users/api-tokens.js');
const { missionOverrideAuthority } = await import('./users/privileged-overrides.js');
const { hashSessionToken, issueSessionToken, SESSION_COOKIE } = await import('./users/session.js');

const cwd = process.env.TIMON_HOME;
for (const name of ['acme.lead', 'acme.support', 'acme.writer']) {
  upsertAgent({ name, system_prompt: 'Test.', config: { backend: 'claude', cwd, skills: [], mcp_servers: [], memory_scope: 'NONE' } });
}

const app = express();
app.use(createDaemonAuthMiddleware({ token: 'daemon-token-for-test', required: true }));
app.use(express.json());
const launch: Parameters<typeof createDelegationHandler>[0] = async (agent, brief, source, opts) => {
  const id = randomUUID();
  dbApi.createMission(id, agent, brief, source, opts?.ownerUserId ?? undefined);
  return id;
};
missionRoutes(app, createDelegationHandler(launch));
kanbanRoutes(app);
registerAccountLinkRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const holder = new Context();
test.after(async () => { server.closeAllConnections(); server.close(); await holder.fiber.dispose(); });
test.afterEach(() => { resetPluginActivity(); setLicenseState(paidTestLicense()); });

let count = 0;
function account(options: { superadmin?: boolean; rights?: string[] } = {}): UserRow {
  count += 1;
  const user = createTestAccount(dbApi, {
    email: `person-${count}@example.test`, name: `Person ${count}`, passwordHash: 'x', isSuperadmin: options.superadmin === true,
  });
  if (options.rights) grantTestPermissions(dbApi, user.id, options.rights);
  return user;
}
const ROOT = account({ superadmin: true });
/** What an approver holds here: enough for the routes below, and one right no mission may hold. */
const RIGHTS = ['kanban:read', 'kanban:write', 'missions:read', 'missions:spawn', 'agents:manage', 'secrets:manage'];

function setApproved(change: (approved: string[]) => string[]): void {
  const live = config();
  const spawn = live.pluginPolicy.spawn;
  setConfig({ ...live, pluginPolicy: { ...live.pluginPolicy, spawn: { ...spawn, approved: change(spawn.approved) } } });
}
/** A plugin the operator approved, by `approver` when someone is recorded. */
function plugin(approver?: UserRow): string {
  count += 1;
  const id = `acme-plugin-${count}`;
  setApproved((ids) => [...ids, id]);
  if (approver) recordPluginSpawnApprover(id, approver.id);
  return id;
}
function withdraw(id: string): void {
  setApproved((ids) => ids.filter((one) => one !== id));
  forgetPluginSpawnApprover(id);
}
/** The row a plugin's job leaves, and the token its process is given. */
function mission(owner: string, agent = 'acme.lead', meta?: unknown, channel = owner.startsWith('plugin:') ? owner : 'ui') {
  const id = randomUUID();
  dbApi.createMission(id, agent, 'Handle this.', { channel, meta }, owner);
  return { id, token: issueMissionApiToken(id) };
}
const jobOf = (id: string, agent?: string, meta?: unknown) => mission(`plugin:${id}`, agent, meta);
const live = (token: string) => dbApi.getLiveApiToken(hashApiToken(token));

type Reply = { status: number; body: Record<string, unknown> };
async function call(token: string, method: string, path: string, body?: unknown): Promise<Reply> {
  const res = await fetch(base + path, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, unknown> };
}
const say = (from: { id: string; token: string }, extra: Record<string, unknown> = {}, agent = 'acme.lead') =>
  call(from.token, 'POST', '/api/messages', { from_mission: from.id, from_agent: agent, to_agent: 'acme.support', payload: 'A customer cannot sign in.', ...extra });
const createTask = (token: string) =>
  call(token, 'POST', '/api/tasks', { title: 'Look into it', description: 'A customer cannot sign in.', agent_name: 'acme.support' });

/**
 * The mission may do nothing: no grant, no account, and the write routes refuse it. The send route
 * asks no right of an agent, so its message is stored as it always was, under the plugin's own
 * name, where no account's mission reads it.
 */
async function holdsNothing(job: { id: string; token: string }): Promise<void> {
  const token = live(job.token);
  assert.equal(token?.user, null);
  assert.equal(token?.isSuperadmin, false);
  assert.deepEqual(token?.permissions, []);
  assert.equal(dbApi.missionAccount(job.id), undefined);
  assert.deepEqual(missionOverrideAuthority(job.id), missionOverrideAuthority(randomUUID()));
  const sent = String((await say(job)).body.message_id);
  assert.equal(dbApi.getMessage(sent)!.owner_user_id, dbApi.getMission(job.id)!.owner_user_id);
  assert.equal((await createTask(job.token)).status, 403);
  assert.equal((await call(job.token, 'POST', '/api/missions/delegate', { agent_name: 'acme.writer', mission: 'Write.' })).status, 403);
}

test('with a single superadmin and no recorded approver, that superadmin answers; withdrawn, nobody does', async () => {
  const id = plugin();
  const job = jobOf(id);
  assert.equal(live(job.token)?.user?.id, ROOT.id);
  withdraw(id);
  await holdsNothing(job);
});

test('it holds what the same agent holds for the approver, capped like any mission, and the mission stays the plugin\'s', () => {
  const approver = account({ rights: RIGHTS });
  const id = plugin(approver);
  const job = jobOf(id);
  const own = mission(approver.id);
  const [asPlugin, asPerson] = [live(job.token)!, live(own.token)!];
  assert.equal(asPlugin.user?.id, approver.id);
  assert.equal(asPlugin.isSuperadmin, false);
  assert.deepEqual(asPlugin.permissions, asPerson.permissions);
  assert.ok(asPlugin.permissions?.includes('kanban:write'));
  for (const never of ['missions:spawn', 'secrets:manage']) assert.equal(asPlugin.permissions?.includes(never), false, never);
  assert.equal(asPlugin.pluginOwner, `plugin:${id}`);
  assert.equal(asPerson.pluginOwner, undefined);
  assert.equal(dbApi.getMission(job.id)!.owner_user_id, `plugin:${id}`);
  // The other two doors to the same identity: the MCP relay and a remote client's delegate.
  assert.equal(dbApi.getLiveMissionApiToken(job.id)?.user?.id, approver.id);
  assert.equal(relayedPluginRouteAuth(job.id, 'another-plugin')?.user?.id, approver.id);
  const delegate = issueMissionDelegateToken(job.id, 'remote-mcp:test', 60_000, 'acme.lead');
  assert.deepEqual(dbApi.getLiveApiToken(delegate.hash)?.permissions, asPlugin.permissions);
});

test('a developer account\'s rule applies too, and an account\'s rights are read at each request', () => {
  const root = plugin(ROOT);
  const job = jobOf(root);
  assert.equal(live(job.token)?.isSuperadmin, false, 'a superadmin\'s mission keeps the cap');
  setLicenseState({ ...paidTestLicense(), planId: 'internal', expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
  assert.equal(live(job.token)?.isSuperadmin, true);
  assert.deepEqual(live(job.token)?.permissions, ['*']);
  const approver = account({ rights: RIGHTS });
  const ordinary = jobOf(plugin(approver));
  assert.equal(live(ordinary.token)?.isSuperadmin, false);
  grantTestPermissions(dbApi, approver.id, ['kanban:read']);
  assert.deepEqual(live(ordinary.token)?.permissions, ['kanban:read']);
});

test('its message belongs to the approver: the recipient working for them reads it, another account\'s does not', async () => {
  const approver = account({ rights: RIGHTS });
  const stranger = account({ rights: RIGHTS });
  const job = jobOf(plugin(approver));
  const sent = await say(job, { kind: 'request' });
  assert.equal(sent.status, 201, JSON.stringify(sent.body));
  const id = String(sent.body.message_id);
  assert.equal(dbApi.getMessage(id)!.owner_user_id, approver.id);
  const inbox = async (user: UserRow) => {
    const recipient = mission(user.id, 'acme.support');
    const { body } = await call(recipient.token, 'GET', '/api/messages?to=acme.support&status=pending');
    return (body.messages as { id: string }[]).map((message) => message.id);
  };
  assert.ok((await inbox(approver)).includes(id));
  assert.equal((await inbox(stranger)).includes(id), false);
});

test('the answer comes back to the plugin\'s mission, even one that ends after the plugin lost its approval', async () => {
  const approver = account({ rights: RIGHTS });
  for (const lost of [false, true]) {
    const id = plugin(approver);
    const job = jobOf(id);
    const requestId = String((await say(job, { kind: 'request' })).body.message_id);
    const recipient = mission(approver.id, 'acme.support');
    recordRequestDelivery(recipient.id, dbApi.insertEvent(recipient.id, 'user', { message: 'request' }).id, [requestId]);
    if (lost) withdraw(id);
    dbApi.insertEvent(recipient.id, 'assistant', { message: { content: [{ type: 'text', text: 'It is fixed.' }] } });
    dbApi.insertEvent(recipient.id, 'result', { subtype: 'success', is_error: false, result: 'It is fixed.' });
    completeRequestReplies(recipient.id);
    const reply = dbApi.getMessage(`request-reply:${requestId}`);
    assert.equal(reply?.to_mission, job.id);
    assert.equal(reply?.payload, 'It is fixed.');
  }
});

test('an agent a plugin\'s mission asked may answer by hand, from an approver\'s mission', async () => {
  const approver = account({ rights: RIGHTS });
  const job = jobOf(plugin(approver));
  const requestId = String((await say(job, { kind: 'request' })).body.message_id);
  const recipient = mission(approver.id, 'acme.support');
  const answer = sendAgentMessage({
    id: randomUUID(), fromMission: recipient.id, fromAgent: 'acme.support', toAgent: 'acme.lead',
    kind: 'response', payload: 'Done.', inReplyTo: requestId, toMission: null,
  });
  assert.equal(answer.to_mission, job.id);
  const read = await call(job.token, 'GET', `/api/messages/${answer.id}`);
  assert.equal(read.status, 200);
});

test('the missions it starts stay the plugin\'s, it can follow them, and they end with the plugin', async () => {
  const approver = account({ rights: RIGHTS });
  const id = plugin(approver);
  const job = jobOf(id);
  const started = await call(job.token, 'POST', '/api/missions/delegate', { agent_name: 'acme.writer', mission: 'Write.' });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  const child = String(started.body.mission_id);
  assert.equal(dbApi.getMission(child)!.owner_user_id, `plugin:${id}`);
  assert.equal(dbApi.getMission(child)!.parent_mission_id, job.id);
  assert.equal((await call(job.token, 'GET', `/api/missions/${child}`)).status, 200);
  assert.equal(live(issueMissionApiToken(child))?.user?.id, approver.id, 'a descendant keeps the rights');
  // Another plugin's mission approved by the same person sees neither.
  const other = jobOf(plugin(approver));
  assert.equal((await call(other.token, 'GET', `/api/missions/${child}`)).status, 404);
  const stopped: string[] = [];
  suspendPluginWork(id, 'disabled', (missionId) => { stopped.push(missionId); return 'killed'; });
  assert.deepEqual(stopped.sort(), [job.id, child].sort());
});

test('the task it creates is the approver\'s, and the audit row says a plugin\'s mission acted', async () => {
  const approver = account({ rights: RIGHTS });
  const id = plugin(approver);
  const created = await createTask(jobOf(id).token);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const task = (created.body.task ?? created.body) as { id: string };
  assert.equal(dbApi.getTask(task.id)!.owner_user_id, approver.id);
  const { auditActor, auditUserId } = await import('./users/audit-actor.js');
  const auth = missionRequestAuth(jobOf(id).id)!;
  const req = { auth } as Parameters<typeof auditActor>[0];
  assert.equal(auditActor(req), `api-token:plugin:${id}`);
  assert.equal(auditUserId(req), approver.id);
});

test('refused at once: the approval withdrawn', async () => {
  const id = plugin(account({ rights: RIGHTS }));
  const job = jobOf(id);
  assert.equal((await say(job)).status, 201);
  withdraw(id);
  await holdsNothing(job);
});

test('refused at once: the approver\'s account deactivated', async () => {
  // Another superadmin is there: the rights must not slide to someone who approved nothing.
  const other = account({ superadmin: true });
  const approver = account({ rights: RIGHTS });
  const job = jobOf(plugin(approver));
  assert.equal((await say(job)).status, 201);
  dbApi.setUserStatus(approver.id, 'disabled');
  await holdsNothing(job);
  dbApi.setUserStatus(other.id, 'disabled');
});

test('refused: nobody recorded on an instance with several superadmins', async () => {
  const other = account({ superadmin: true });
  await holdsNothing(jobOf(plugin()));
  dbApi.setUserStatus(other.id, 'disabled');
});

test('refused: the plugin switched off or still loading, and back once it is on again', async () => {
  const id = plugin(account({ rights: RIGHTS }));
  const job = jobOf(id);
  expectPluginTree();
  assert.equal(live(job.token), undefined, 'not mounted yet');
  settlePluginTree([], [id]);
  assert.equal(live(job.token), undefined, 'switched off');
  assert.equal(dbApi.getLiveMissionApiToken(job.id), undefined);
  assert.equal((await say(job)).status, 401);
  notePluginMounted(id, true);
  assert.equal((await say(job)).status, 201);
});

test('a read-only mission acts for nobody, nor does a fork of one', async () => {
  const id = plugin(account({ rights: RIGHTS }));
  const readOnly = jobOf(id, 'acme.lead', readOnlySourceMeta(undefined, true));
  await holdsNothing(readOnly);
  const fork = mission(`plugin:${id}`, 'acme.lead', { from: readOnly.id }, 'fork');
  await holdsNothing(fork);
});

test('a mission another machine caused stays capped, and starts none', async () => {
  const approver = account({ rights: RIGHTS });
  const id = plugin(approver);
  const ordinary = live(jobOf(id).token)!;
  const remote = jobOf(id, 'acme.lead', sourceMetaWithRemoteOrigin(undefined, { machine: 'peer' }));
  assert.deepEqual(live(remote.token)?.permissions, capRemoteMissionPermissions(ordinary.permissions));
  assert.equal(live(remote.token)?.permissions?.includes('kanban:write'), false);
  assert.equal((await createTask(remote.token)).status, 403);
  assert.equal((await call(remote.token, 'POST', '/api/missions/delegate', { agent_name: 'acme.writer', mission: 'Write.' })).status, 403);
});

test('its token is an agent\'s: it cannot take a person\'s click', async () => {
  const approver = account({ rights: [...RIGHTS, 'plugin:*'] });
  const job = jobOf(plugin(approver));
  const link = `/api/plugins/-/account-links/${randomUUID()}/accept`;
  assert.equal((await call(job.token, 'POST', link, {})).status, 403);
  const secret = issueSessionToken();
  dbApi.createSession({ tokenHash: hashSessionToken(secret), userId: approver.id, expiresAt: Date.now() + 600_000 });
  const click = await fetch(base + link, {
    method: 'POST', body: '{}',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', cookie: `${SESSION_COOKIE}=${secret}` },
  });
  assert.equal(click.status, 404, 'the person gets past the door: there is no such link');
});

// ── The plugin's own code, and who owns what it spawns.

let inner!: Context;
await holder.plugin({ name: 'plugin-holder', apply(ctx: Context) { inner = ctx; } });
type Spawn = PluginMissionInput & { channel: string; ownerUserId?: string | null };
/** The plugin's own context; the launch is replaced by the row it writes. */
function contextOf(id: string, spawned: Spawn[] = []) {
  const res = readManifest({ timon: { id, apiVersion: PLUGIN_API_VERSION, permissions: ['missions:spawn', 'missions:read', 'missions:control'] } });
  if (!res.ok) throw new Error(res.message);
  const host = daemonHost(holder);
  return createPluginContext(inner, { manifest: res.manifest, version: '1.0.0', publisher: { pkg: id, trust: 'signed' } }, {
    ...host,
    missions: { ...host.missions, spawn: async (input: Spawn) => {
      spawned.push(input);
      const missionId = randomUUID();
      dbApi.createMission(missionId, input.agent, input.mission, { channel: input.channel, meta: input.meta }, input.ownerUserId ?? undefined);
      return missionId;
    } },
  });
}

test('the plugin\'s code gains nothing: off a request it sees its own missions, not the approver\'s', async () => {
  const approver = account({ rights: [...RIGHTS, 'missions:*:all'] });
  const id = plugin(approver);
  const theirs = mission(approver.id);
  const ctx = contextOf(id);
  const spawned = await ctx.missions.spawn({ agent: 'acme.lead', mission: 'Handle this.' });
  assert.equal(dbApi.getMission(spawned)!.owner_user_id, `plugin:${id}`);
  assert.equal((await ctx.missions.get(spawned) as { id: string }).id, spawned);
  assert.ok(!(await ctx.missions.get(theirs.id)));
  const listed = (await ctx.missions.list({ limit: 100 }) as { id: string }[]).map((row) => row.id);
  assert.ok(listed.includes(spawned));
  assert.equal(listed.includes(theirs.id), false);
});

test('a signed-in caller still owns what they ask the plugin to start', async () => {
  const caller = account({ rights: RIGHTS });
  const { runPluginRequest } = await import('./plugins/als.js');
  const id = plugin(account({ rights: RIGHTS }));
  const spawned = await runPluginRequest({
    viewer: { id: caller.id, isSuperadmin: false, permissions: RIGHTS },
    user: { id: caller.id, email: caller.email, name: caller.name, is_superadmin: false },
    ownerUserId: caller.id, person: true, session: true, caller: { kind: 'person' },
  }, () => contextOf(id).missions.spawn({ agent: 'acme.lead', mission: 'Handle this.' }));
  assert.equal(dbApi.getMission(spawned)!.owner_user_id, caller.id);
  const token = live(issueMissionApiToken(spawned));
  assert.equal(token?.user?.id, caller.id);
  assert.equal(token?.pluginOwner, undefined);
});

test('`newConversation` is passed on as a boolean and refused as anything else', async () => {
  const spawned: Spawn[] = [];
  const ctx = contextOf(plugin(ROOT), spawned);
  await ctx.missions.spawn({ agent: 'acme.lead', mission: 'One.', newConversation: true });
  await ctx.missions.spawn({ agent: 'acme.lead', mission: 'Two.' });
  assert.deepEqual(spawned.map((input) => input.newConversation), [true, false]);
  for (const bad of ['true', 1, null]) {
    await assert.rejects(
      ctx.missions.spawn({ agent: 'acme.lead', mission: 'Three.', newConversation: bad as unknown as boolean }),
      { code: 'invalid', message: /`newConversation` must be a boolean/ },
    );
  }
  assert.equal(spawned.length, 2);
});
