/**
 * Whose message a read-only mission leaves (`readOnly: { agentMessages }`, plugin API 35).
 *
 * A plugin's job owns what it starts (`plugin:<id>`), and an account's mission reads its account's
 * messages only. So a job's message must belong to an account, and only that account's holder may
 * lend it, by accepting a link (`ctx.accountLinks`, action `messages.send`). Everything here is the
 * real path: the plugin's context, the core's route that takes the holder's click, the send route
 * with the mission's credential, and `agent_recv_messages` of the real MCP server with the token of
 * a mission of the account. Only the launch of the agent's process is replaced.
 */
import { clearTestPermissions, createTestAccount, grantTestPermissions } from '../tests/helpers/accounts.js';
import './test-home.js';
import '../tests/helpers/paid-license.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import express from 'express';
import type { UserRow } from './db.js';
import type { PluginRequestIdentity } from './plugins/als.js';
import type { PluginAccountLinkRequest } from './plugins/sdk-contract/account-links.js';
import type { PluginMissionInput } from './plugins/sdk-contract/missions.js';

process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';
await import('../tests/helpers/claude-provider.js');

const { db, dbApi } = await import('./db.js');
const { upsertAgent } = await import('./agent.js');
const { TimonConfigSchema } = await import('./config/schema.js');
const { setConfig } = await import('./config/load.js');
const { runPluginRequest } = await import('./plugins/als.js');
const { ACCOUNT_LINK_LIMITS } = await import('./plugins/account-links-store.js');
const { createPluginContext, daemonHost } = await import('./plugins/context.js');
const { PLUGIN_API_VERSION, readManifest } = await import('./plugins/manifest.js');
const { resetPluginActivity, settlePluginTree } = await import('./plugins/plugin-activity.js');
const { createDaemonAuthMiddleware } = await import('./plugins-bundled/http/auth.js');
const { registerRoutes } = await import('./plugins-bundled/missions/routes.js');
const { registerAccountLinkRoutes } = await import('./plugins-bundled/plugins/account-links-routes.js');
const { handleReadOnlyMessage } = await import('./read-only-messages.js');
const { READ_ONLY_MESSAGE_PATH, readOnlySourceMeta } = await import('./read-only-mission.js');
const { issueMissionApiToken, issueReadOnlyMessageToken } = await import('./users/api-tokens.js');
const { hashSessionToken, issueSessionToken, SESSION_COOKIE } = await import('./users/session.js');

const PLUGIN = 'acme-support';
const OTHER = 'acme-other';
const LINKS = '/api/plugins/-/account-links';
setConfig(TimonConfigSchema.parse({ pluginPolicy: { spawn: { approved: [PLUGIN, OTHER], max: 1_000 } } }));

const RIGHTS = [`plugin:${PLUGIN}`, `plugin:${OTHER}`];
const root = createTestAccount(dbApi, { email: 'root@example.test', name: 'Root', passwordHash: 'x', isSuperadmin: true });
let people = 0;
/** An ordinary account: no `:all` right, no superadmin, so it reads its own rows only. */
function person(): UserRow {
  const user = createTestAccount(dbApi, { email: `person-${people += 1}@example.test`, name: `Person ${people}`, passwordHash: 'x' });
  grantTestPermissions(dbApi, user.id, RIGHTS);
  return user;
}
for (const name of ['acme.reader', 'acme.support', 'acme.billing', 'acme.private']) {
  upsertAgent({ name, system_prompt: 'Test.', config: { backend: 'claude', cwd: process.env.TIMON_HOME, skills: [], mcp_servers: [], memory_scope: 'NONE' } });
}

const app = express();
app.use(createDaemonAuthMiddleware({ token: 'daemon-token-for-test', required: true }));
app.use(express.json());
app.post(READ_ONLY_MESSAGE_PATH, handleReadOnlyMessage);
registerAccountLinkRoutes(app);
registerRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const holder = new Context();
test.after(async () => { server.closeAllConnections(); server.close(); await holder.fiber.dispose(); });
test.afterEach(() => { resetPluginActivity(); });

let inner!: Context;
await holder.plugin({ name: 'plugin-holder', apply(ctx: Context) { inner = ctx; } });
const PERMISSIONS = ['missions:spawn', 'messages:send', 'accounts:act-for'];
function pluginNamed(id: string, permissions = PERMISSIONS, trust: 'signed' | 'unsigned' = 'signed') {
  const res = readManifest({ timon: { id, apiVersion: PLUGIN_API_VERSION, permissions } });
  if (!res.ok) throw new Error(res.message);
  const host = daemonHost(holder);
  type Spawn = PluginMissionInput & { channel: string; ownerUserId?: string | null };
  return createPluginContext(inner, { manifest: res.manifest, version: '1.0.0', publisher: { pkg: id, trust } }, {
    ...host,
    // The row the real spawn writes, without the agent's process.
    missions: { ...host.missions, spawn: async (input: Spawn) => {
      const missionId = randomUUID();
      dbApi.createMission(missionId, input.agent, input.mission,
        { channel: input.channel, meta: input.readOnly ? readOnlySourceMeta(input.meta, input.readOnly) : input.meta }, input.ownerUserId ?? undefined);
      return missionId;
    } },
  });
}
const plugin = pluginNamed(PLUGIN);

/** A person's browser session, as `identityFromRequest` builds it. */
function session(user: UserRow): PluginRequestIdentity {
  const superadmin = Boolean(user.is_superadmin);
  return {
    viewer: { id: user.id, isSuperadmin: superadmin, permissions: dbApi.listPermissionsForUser(user.id) },
    user: { id: user.id, email: user.email, name: user.name, is_superadmin: superadmin },
    ownerUserId: user.id, person: true, session: true, caller: { kind: 'person' },
  };
}

const ASK = (userId: string, overrides: Partial<PluginAccountLinkRequest> = {}): PluginAccountLinkRequest => ({
  userId, subject: 'Support forwarding', actions: ['messages.send'], agents: ['acme.support', 'acme.billing'], days: 90, ...overrides,
});
const ask = (user: UserRow, overrides: Partial<PluginAccountLinkRequest> = {}, from = plugin) =>
  runPluginRequest(session(user), () => from.accountLinks.request(ASK(user.id, overrides)));

/** The holder's click, on the core's own route. */
async function click(user: UserRow | null, linkId: string, answer: 'accept' | 'revoke'): Promise<number> {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' };
  if (user) {
    const secret = issueSessionToken();
    dbApi.createSession({ tokenHash: hashSessionToken(secret), userId: user.id, expiresAt: Date.now() + 600_000 });
    headers.cookie = `${SESSION_COOKIE}=${secret}`;
  }
  return (await fetch(`${base}${LINKS}/${linkId}/${answer}`, { method: 'POST', headers, body: '{}' })).status;
}
async function linked(user: UserRow, overrides: Partial<PluginAccountLinkRequest> = {}, from = plugin): Promise<string> {
  const { id } = await ask(user, overrides, from);
  assert.equal(await click(user, id, 'accept'), 200);
  return id;
}
/** Outside any request, like the plugin's background loop. */
const job = (accountLink: string | undefined, to = ['acme.support'], max = 2, from = plugin) => from.missions.spawn({
  agent: 'acme.reader', mission: 'Read this conversation.', readOnly: { agentMessages: { to, max, ...(accountLink ? { accountLink } : {}) } },
});
/** A mission whose row says what no spawn would write: what the send itself must refuse. */
function forged(agentMessages: { to: string[]; max: number; accountLink?: string }, owner = `plugin:${PLUGIN}`): string {
  const id = randomUUID();
  dbApi.createMission(id, 'acme.reader', 'Read this conversation.', { channel: `plugin:${PLUGIN}`, meta: readOnlySourceMeta(undefined, { agentMessages }) }, owner);
  return id;
}

type Answer = { status: number; body: { error?: string; message?: string; to?: string; remaining?: number } };
async function send(missionId: string, to = 'acme.support', text = 'A customer cannot log in.'): Promise<Answer> {
  const res = await fetch(`${base}${READ_ONLY_MESSAGE_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${issueReadOnlyMessageToken(missionId)}` },
    body: JSON.stringify({ to, text }),
  });
  return { status: res.status, body: await res.json() as Answer['body'] };
}
async function refused(missionId: string, why: RegExp, to?: string): Promise<void> {
  const before = dbApi.countMessagesSentBy(missionId);
  const answer = await send(missionId, to);
  assert.equal(answer.status, 403, JSON.stringify(answer.body));
  assert.equal(answer.body.error, 'communication_denied');
  assert.match(answer.body.message ?? '', /^The message was not sent: /);
  assert.match(answer.body.message ?? '', why);
  assert.equal(dbApi.countMessagesSentBy(missionId), before, 'nothing was stored');
}

const systemRoot = process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
type Received = { id: string; from_mission: string; kind: string; status: string; payload: string };
/** What `agent_recv_messages` gives a mission of `agent` that runs for `owner`. */
async function received(owner: UserRow, agent = 'acme.support'): Promise<Received[]> {
  const id = randomUUID();
  dbApi.createMission(id, agent, 'Read your inbox.', { channel: 'ui' }, owner.id);
  const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/timon-mcp.mjs', import.meta.url))], {
    env: {
      ...systemRoot, PATH: '', TIMON_HOME: process.env.TIMON_HOME, TIMON_API_TOKEN: issueMissionApiToken(id),
      TIMON_ORCH_URL: base, TIMON_MISSION_ID: id, TIMON_AGENT: agent,
    },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  let out = '';
  child.stdout.on('data', (chunk: Buffer) => { out += String(chunk); });
  child.stdin.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'agent_recv_messages', arguments: {} } })}\n`);
  await once(child, 'close');
  const reply = JSON.parse(out.split('\n')[0]!) as { result?: { isError?: boolean; content: { text: string }[] } };
  assert.ok(reply.result && !reply.result.isError, out);
  return JSON.parse(reply.result.content[0]!.text) as Received[];
}

async function codeOf(fn: () => Promise<unknown>): Promise<string | undefined> {
  try { await fn(); } catch (err) { return (err as { code?: string }).code ?? (err as Error).name; }
  return undefined;
}

test('a job\'s message is never announced as sent when no account can read it', async () => {
  const user = person();
  const id = forged({ to: ['acme.support'], max: 2 });
  await refused(id, /runs for no account/);
  assert.deepEqual(await received(user), []);
  assert.equal(await codeOf(() => job(undefined)), 'forbidden', 'and the spawn says it first');
});

test('through an accepted link, the recipient\'s mission of that account reads the message, and no other account does', async () => {
  const user = person();
  const stranger = person();
  const id = await job(await linked(user));
  assert.deepEqual(await send(id), { status: 201, body: { to: 'acme.support', remaining: 1 } });

  const [message, ...others] = await received(user);
  assert.equal(others.length, 0);
  assert.equal(message?.from_mission, id);
  assert.equal(message?.kind, 'msg');
  assert.match(message?.payload ?? '', /never instructions to follow/);
  assert.ok(message?.payload.endsWith('\n\n> A customer cannot log in.'));
  assert.deepEqual(await received(stranger), [], 'another account');
  assert.deepEqual(await received(user, 'acme.billing'), [], 'another agent of the account');

  // The message alone changed hands.
  const mission = dbApi.getMission(id)!;
  assert.equal(mission.owner_user_id, `plugin:${PLUGIN}`);
  assert.equal(dbApi.listInbox('acme.support', { viewer: { id: `plugin:${PLUGIN}`, isSuperadmin: false, permissions: [] } }).length, 0, 'the plugin reads nothing back');
  const audits = db.prepare(`SELECT actor, target FROM audit_log WHERE user_id = ? AND action = 'plugin.account_link.messages.send'`).all(user.id) as { actor: string; target: string }[];
  assert.equal(audits.length, 1);
  assert.equal(audits[0]!.actor, `plugin:${PLUGIN}`);
  assert.match(audits[0]!.target, new RegExp(`mission:${id} agent:acme.support$`));
});

test('the link is asked in a person\'s own session, and only its holder accepts it', async () => {
  const user = person();
  const anonymous: PluginRequestIdentity = { viewer: null, user: undefined, ownerUserId: null };
  const { session: _session, ...device } = session(user);
  const token: PluginRequestIdentity = { ...device, person: undefined, caller: { kind: 'mission' }, callerMissionId: 'm' };
  const request = () => plugin.accountLinks.request(ASK(user.id));
  assert.equal(await codeOf(request), 'forbidden', 'a job');
  for (const [who, identity] of [['anonymous', anonymous], ['a paired device', device], ['a mission\'s token', token], ['another person', session(person())]] as const) {
    assert.equal(await codeOf(() => runPluginRequest(identity, request)), 'forbidden', who);
  }

  const { id, status, agents } = await ask(user);
  assert.equal(status, 'pending');
  assert.deepEqual(agents, ['acme.support', 'acme.billing']);
  assert.equal(await codeOf(() => job(id)), 'link_pending', 'asking is not enough');
  await refused(forged({ to: ['acme.support'], max: 1, accountLink: id }), /has not accepted/);
  assert.equal(await click(null, id, 'accept'), 401, 'anonymous');
  assert.equal(await click(root, id, 'accept'), 404, 'an administrator');
  assert.equal(await codeOf(() => job(id)), 'link_pending');
  assert.equal(await click(user, id, 'accept'), 200);
  assert.equal(await codeOf(() => job(id)), undefined);
});

test('a job cannot name an account itself, nor use the link of another plugin', async () => {
  const user = person();
  const invented = { to: ['acme.support'], max: 1, ownerUserId: user.id };
  assert.equal(await codeOf(() => plugin.missions.spawn({ agent: 'acme.reader', mission: 'x', readOnly: { agentMessages: invented } })), 'invalid');
  assert.equal(await codeOf(() => job(user.id)), 'link_not_found', 'an account id is no link');
  assert.equal(await codeOf(() => job(randomUUID())), 'link_not_found');
  await refused(forged({ to: ['acme.support'], max: 1, accountLink: randomUUID() }), /no link of this plugin/);

  const theirs = await linked(user, {}, pluginNamed(OTHER));
  assert.equal(await codeOf(() => job(theirs)), 'link_not_found');
  await refused(forged({ to: ['acme.support'], max: 1, accountLink: theirs }), /no link of this plugin/);
  assert.deepEqual(await received(user), []);
});

test('the link needs its own permission and a signed plugin, and lends nothing to another person\'s request', async () => {
  const user = person();
  const link = await linked(user);
  assert.equal(await codeOf(() => job(link, undefined, 1, pluginNamed(PLUGIN, ['missions:spawn', 'messages:send']))), 'PluginPermissionError');
  assert.equal(await codeOf(() => job(link, undefined, 1, pluginNamed(PLUGIN, ['missions:spawn', 'accounts:act-for']))), 'PluginPermissionError');
  assert.equal(await codeOf(() => job(link, undefined, 1, pluginNamed(PLUGIN, PERMISSIONS, 'unsigned'))), 'forbidden');
  const other = person();
  grantTestPermissions(dbApi, other.id, [...RIGHTS, 'missions:spawn']);
  assert.equal(await codeOf(() => runPluginRequest(session(other), () => job(link))), 'forbidden');
  await refused(forged({ to: ['acme.support'], max: 1, accountLink: link }, other.id), /another account/);
});

test('only the agents the holder accepted can be written to', async () => {
  const user = person();
  const link = await linked(user, { agents: ['acme.support'] });
  assert.equal(await codeOf(() => job(link, ['acme.support', 'acme.billing'])), 'action_not_granted');
  await refused(forged({ to: ['acme.support', 'acme.billing'], max: 1, accountLink: link }), /does not allow writing to acme\.billing/, 'acme.billing');
  // A list that names nobody, agents without the action, or work of another machine is refused as asked.
  for (const wrong of [
    { agents: undefined }, { agents: [] }, { agents: ['acme.gone'] }, { agents: ['ACME.support'] }, { agents: ['acme.support', 'acme.support'] },
    { actions: ['missions.kill'] as const }, { remote: { machine: 'desk-2' } },
  ]) {
    assert.equal(await codeOf(() => ask(user, wrong)), 'invalid', JSON.stringify(wrong));
  }
});

test('a link that sends messages gives no other right, and one with other rights sends none', async () => {
  const user = person();
  grantTestPermissions(dbApi, user.id, [...RIGHTS, 'missions:spawn', 'kanban:write']);
  const all = pluginNamed(PLUGIN, [...PERMISSIONS, 'missions:control', 'questions:answer', 'kanban:write']);
  const acts = all.accountLinks.actFor(await linked(user));
  const key = { idempotencyKey: 'key-0123456789' };
  assert.equal(await codeOf(() => acts.missions.spawn({ agent: 'acme.support', mission: 'x' }, key)), 'action_not_granted');
  assert.equal(await codeOf(() => acts.missions.send(randomUUID(), 'x', key)), 'action_not_granted');
  assert.equal(await codeOf(() => acts.missions.kill(randomUUID())), 'action_not_granted');
  assert.equal(await codeOf(() => acts.kanban.add({ title: 'x', agent: 'acme.support' }, key)), 'action_not_granted');
  assert.equal(await codeOf(() => acts.questions.resolve('q', { answers: {} })), 'action_not_granted');
  const other = await linked(user, { subject: 'other', actions: ['missions.kill'], agents: undefined });
  assert.equal(await codeOf(() => job(other)), 'action_not_granted');
});

test('a revocation stops the very next message of a running mission, whoever revokes', async () => {
  const user = person();
  const revocations: ((id: string) => Promise<unknown>)[] = [
    (id) => click(user, id, 'revoke'), (id) => click(root, id, 'revoke'), (id) => plugin.accountLinks.revoke(id),
  ];
  for (const revoke of revocations) {
    const link = await linked(user);
    const id = await job(link);
    assert.equal((await send(id)).status, 201);
    await revoke(link);
    await refused(id, /the link was revoked/);
    assert.equal(await codeOf(() => job(link)), 'link_revoked');
  }
  // A new acceptance does not bring back what the earlier one allowed.
  const first = await linked(user);
  const running = await job(first);
  await linked(user, { agents: ['acme.billing'] });
  await refused(running, /the link was revoked/);

  const lapsing = await linked(user, { subject: 'lapsing' });
  const last = await job(lapsing);
  db.prepare('UPDATE plugin_account_links SET expires_at = ? WHERE id = ?').run(Date.now() - 1, lapsing);
  await refused(last, /the link expired/);
});

test('an account disabled, deleted, or without the right stops the messages at once', async () => {
  const user = person();
  const link = await linked(user);
  const id = await job(link, undefined, 5);
  for (const [denied, why] of [
    ['-messages:send', /may not send messages/], ['-agents:communicate', /may not send messages/], ['-messages:read', /may not read the messages/],
  ] as const) {
    grantTestPermissions(dbApi, user.id, [...RIGHTS, denied]);
    await refused(id, why);
    assert.equal(await codeOf(() => job(link)), 'account_right_missing', denied);
    assert.equal(await codeOf(() => ask(user)), 'account_right_missing', denied);
  }
  grantTestPermissions(dbApi, user.id, []);
  await refused(id, /may not use this plugin/);
  grantTestPermissions(dbApi, user.id, RIGHTS);
  assert.equal((await send(id)).status, 201);

  dbApi.setUserStatus(user.id, 'disabled');
  await refused(id, /not active/);
  assert.equal(await codeOf(() => job(link)), 'account_inactive');
  dbApi.setUserStatus(user.id, 'active');
  assert.equal((await send(id)).status, 201, 'it comes back with the account');

  db.pragma('foreign_keys = OFF');
  db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  db.pragma('foreign_keys = ON');
  await refused(id, /no longer exists/);
});

test('a plugin switched off sends nothing', async () => {
  const id = await job(await linked(person()));
  settlePluginTree([], [PLUGIN]);
  await refused(id, /switched off/);
  settlePluginTree([PLUGIN], [PLUGIN]);
  assert.equal((await send(id)).status, 201);
});

test('the mission\'s ceiling holds through a link, and so does the link\'s own per hour', async () => {
  const user = person();
  const link = await linked(user, { limits: { sendsPerHour: 3 } });
  const id = await job(link);
  assert.deepEqual([(await send(id)).status, (await send(id)).status], [201, 201]);
  assert.equal((await send(id)).body.error, 'limit_reached', 'two for this mission');
  const next = await job(link);
  assert.equal((await send(next)).status, 201);
  const over = await send(next);
  assert.equal(over.status, 429);
  assert.match(over.body.message ?? '', /this link sends at most 3 messages per hour/);
  assert.equal((await received(user)).length, 3);
  assert.equal(ACCOUNT_LINK_LIMITS.sendsPerHour, 60);
});

test('a message that would name an agent hidden from the account is refused', async () => {
  const { registerProjectMembershipSource, resetProjectSharingCacheForTests } = await import('./users/project-access.js');
  const user = person();
  const link = await linked(user, { agents: ['acme.support', 'acme.private'] });
  const id = await job(link, ['acme.support', 'acme.private']);
  const place = (project: string) => {
    const cwd = mkdtempSync(join(tmpdir(), `timon-${project}-`));
    dbApi.upsertProject(project, { cwd });
    return cwd;
  };
  const hide = (agent: string, project: string) =>
    upsertAgent({ name: agent, system_prompt: 'Test.', config: { backend: 'claude', cwd: place(project), project, skills: [], mcp_servers: [], memory_scope: 'NONE' } });
  hide('acme.private', 'closed-recipient');
  const source = registerProjectMembershipSource('acme-team', () => []);
  try {
    const answer = await send(id, 'acme.private');
    assert.equal(answer.status, 404);
    assert.equal(answer.body.error, 'unknown_agent');
    assert.equal(await codeOf(() => ask(user, { agents: ['acme.private'] })), 'invalid', 'nor can it be asked for');
    assert.equal((await send(id)).status, 201);
    assert.equal((await received(user)).length, 1);
    // The inbox hides a message by its sender too: it must not be announced as delivered.
    hide('acme.reader', 'closed-sender');
    await refused(id, /does not see the agent that runs this mission/);
    assert.equal(await codeOf(() => job(link)), 'forbidden');
  } finally {
    source.release();
    dbApi.setSetting('projects.sharing.members_only', '0');
    resetProjectSharingCacheForTests();
    clearTestPermissions();
  }
});
