/**
 * `ctx.accountLinks` (API 33) as a THIRD-PARTY plugin reaches it. The refusals
 * come first, because they are the contract: a plugin only ASKS, from a request
 * a person made in a browser session of this machine (never a job, an
 * anonymous caller, a paired device, a mission's token or the daemon token);
 * the request acts on nothing until its holder accepts it, and nobody else
 * accepts it, an administrator included. A link of another plugin, a revoked,
 * expired or suspended link, a missing action, an inactive account or a
 * missing right act on nothing. Then what an accepted link does: it acts for
 * its account only, on that account's own rows, with nothing the caller chose
 * beyond what the contract offers. Last, its lifecycle as the plugin hears it.
 */
import { createTestAccount, grantTestPermissions } from '../../tests/helpers/accounts.js';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-plugin-account-links-'));
await import('../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { readManifest, PLUGIN_API_VERSION } = await import('./manifest.js');
const { createPluginContext, daemonHost, PluginPermissionError } = await import('./context.js');
const { PluginAccountLinkError } = await import('./account-links-facade.js');
const {
  acceptAccountLink, declineAccountLink, announceAccountLinkActivity, revokePluginAccountLinks, resetAccountLinkAnnouncements,
  reserveAccountLinkOp, settleAccountLinkOp, ACCOUNT_LINK_OPS_RETENTION_MS,
} = await import('./account-links-store.js');
const { expectPluginTree, resetPluginActivity, settlePluginTree } = await import('./plugin-activity.js');
const { PluginQuestionError } = await import('./questions-facade.js');
const { PluginMissionError } = await import('./missions-facade.js');
const { PluginTaskError } = await import('./tasks-facade.js');
const { runPluginRequest } = await import('./als.js');
const { db, dbApi } = await import('../db.js');
const { requestPermission, listPending, expirePendingForMission } = await import('../permissions.js');
const { TimonConfigSchema } = await import('../config/schema.js');
const { config, setConfig } = await import('../config/load.js');
const { agentDir } = await import('../paths.js');
import type { PluginRequestIdentity } from './als.js';
import type { PluginMissionInput } from './sdk-contract/missions.js';
import type { PluginAccountLinkEvent } from './sdk-contract/account-links.js';

const ID = 'acme-relay';
const OTHER = 'acme-other';
// The plugin's own spawn quota is not what these tests measure: the link's ceilings are.
setConfig(TimonConfigSchema.parse({ pluginPolicy: { spawn: { approved: [ID, OTHER], max: 1_000 } } }));

const RIGHTS = [`plugin:${ID}`, `plugin:${OTHER}`, 'kanban:write', 'missions:spawn'];
function account(name: string, opts: { superadmin?: boolean; rights?: string[] } = {}) {
  const id = randomUUID();
  const user = createTestAccount(dbApi, { id, email: `${name}-${id}@example.test`, name, passwordHash: 'unused', isSuperadmin: opts.superadmin === true });
  if (!opts.superadmin) grantTestPermissions(dbApi, id, opts.rights ?? RIGHTS);
  return user;
}
const root = account('root', { superadmin: true });
const ada = account('ada');
const bob = account('bob');
const reader = account('reader', { rights: [`plugin:${ID}`] });

mkdirSync(agentDir('worker'), { recursive: true });
writeFileSync(join(agentDir('worker'), 'config.json'), JSON.stringify({ cwd: process.env.TIMON_HOME, permission_mode: 'auto', allowed_tools: ['Read'], mcp_servers: [] }));
writeFileSync(join(agentDir('worker'), 'system-prompt.md'), 'Test agent.');

dbApi.createMission('m-ada', 'worker', 'work', undefined, ada.id);
dbApi.createMission('m-bob', 'worker', 'work', undefined, bob.id);

type User = { id: string; email: string; name: string; is_superadmin?: number | boolean };
/** A person's browser session, as `identityFromRequest` builds it. */
function session(user: User): PluginRequestIdentity {
  const superadmin = Boolean(user.is_superadmin);
  return {
    viewer: { id: user.id, isSuperadmin: superadmin, permissions: dbApi.listPermissionsForUser(user.id) },
    user: { id: user.id, email: user.email, name: user.name, is_superadmin: superadmin },
    ownerUserId: user.id, person: true, session: true, caller: { kind: 'person' },
  };
}
/** The same person through a paired device: a person, never a session of this machine. */
function device(user: User): PluginRequestIdentity {
  const { session: _session, ...rest } = session(user);
  return rest;
}
/** A mission's token: its launcher's identity, but no person in front. */
function missionToken(user: User): PluginRequestIdentity {
  return {
    viewer: { id: user.id, isSuperadmin: false, permissions: [] },
    user: { id: user.id, email: user.email, name: user.name, is_superadmin: false },
    ownerUserId: user.id, caller: { kind: 'mission' }, callerMissionId: 'm-ada',
  };
}
const DAEMON_TOKEN: PluginRequestIdentity = {
  viewer: { id: 'daemon-token', isSuperadmin: true, permissions: [] }, user: undefined, ownerUserId: null, caller: { kind: 'service' },
};
/** A public route: the plugin authenticated its peer itself, the core sees nobody. */
const ANONYMOUS: PluginRequestIdentity = { viewer: null, user: undefined, ownerUserId: null };
const as = <T>(identity: PluginRequestIdentity, fn: () => Promise<T>) => runPluginRequest(identity, fn);

const ALL = ['accounts:act-for', 'questions:answer', 'missions:control', 'missions:spawn', 'kanban:write', 'events:subscribe'];

type Spawned = PluginMissionInput & { channel: string; ownerUserId?: string | null };
async function pluginWith(id: string, permissions: string[], opts: { signed?: boolean } = {}) {
  const holder = new Context();
  let inner!: Context;
  await holder.plugin({ name: 'plugin-holder', apply(ctx: Context) { inner = ctx; } });
  const res = readManifest({ timon: { id, apiVersion: PLUGIN_API_VERSION, permissions } });
  assert.equal(res.ok, true, res.ok ? '' : res.message);
  if (!res.ok) throw new Error('unreachable');
  const host = daemonHost(holder);
  const spawned: Spawned[] = [];
  // No agent process in a unit test: the spawn records what the core would launch.
  const stub = { ...host, missions: { ...host.missions, spawn: async (input: Spawned) => { spawned.push(input); return `m-${spawned.length}`; } } };
  const publisher = { pkg: id, trust: opts.signed === false ? 'unsigned' as const : 'signed' as const };
  const plugin = createPluginContext(inner, { manifest: res.manifest, version: '1.0.0', publisher }, stub);
  return { plugin, spawned, dispose: () => holder.fiber.dispose() };
}
type Plugin = Awaited<ReturnType<typeof pluginWith>>['plugin'];

async function codeOf(fn: () => Promise<unknown> | unknown): Promise<string | undefined> {
  try { await fn(); } catch (err) {
    if (err instanceof PluginAccountLinkError) return err.code;
    if (err instanceof PluginQuestionError || err instanceof PluginMissionError || err instanceof PluginTaskError) return `${err.name}:${err.code}`;
    if (err instanceof PluginPermissionError) return 'permission';
    return `other: ${String(err)}`;
  }
  return undefined;
}

const LINK = (userId: string, overrides: Record<string, unknown> = {}) => ({
  userId, subject: 'peer:abc remote:ada', actions: ['questions.resolve', 'missions.send', 'missions.kill', 'missions.spawn', 'kanban.add'], days: 30, ...overrides,
});

/** The holder asks for themselves from the plugin's page, then accepts in the core. */
async function linked(plugin: Plugin, user: User, overrides: Record<string, unknown> = {}) {
  const pending = await as(session(user), () => plugin.accountLinks.request(LINK(user.id, overrides)));
  acceptAccountLink(pending.id, user.id);
  return (await plugin.accountLinks.get(pending.id))!;
}
/** A fresh idempotency key: every call that starts or says something takes one. */
const KEY = () => ({ idempotencyKey: randomUUID() });
const flush = () => new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));

test('a manifest written before API 33 cannot declare accounts:act-for', () => {
  const res = readManifest({ timon: { id: 'old', apiVersion: 32, permissions: ['accounts:act-for'] } });
  assert.equal(res.ok, false);
  if (!res.ok) assert.match(res.message, /accounts:act-for.*apiVersion: 33/);
});

test('without accounts:act-for, or unsigned, nothing is requested, listed or acted on', async () => {
  const bare = await pluginWith(ID, ['questions:answer', 'events:subscribe']);
  assert.equal(await codeOf(() => as(session(ada), () => bare.plugin.accountLinks.request(LINK(ada.id)))), 'permission');
  assert.equal(await codeOf(() => bare.plugin.accountLinks.list()), 'permission');
  assert.throws(() => bare.plugin.accountLinks.actFor(randomUUID()), PluginPermissionError);
  assert.throws(() => bare.plugin.events.on('account_link_accepted', () => {}), PluginPermissionError);
  await bare.dispose();
  const unsigned = await pluginWith(ID, ALL, { signed: false });
  assert.equal(await codeOf(() => as(session(ada), () => unsigned.plugin.accountLinks.request(LINK(ada.id)))), 'forbidden');
  assert.equal(await codeOf(() => unsigned.plugin.accountLinks.list()), 'forbidden');
  await unsigned.dispose();
});

test('a link is requested only in a request a person made from a browser session of this machine', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const request = () => plugin.accountLinks.request(LINK(ada.id, { subject: 'who-asks' }));
  assert.equal(await codeOf(request), 'forbidden', 'a job');
  assert.equal(await codeOf(() => as(ANONYMOUS, request)), 'forbidden', 'a public route');
  assert.equal(await codeOf(() => as(device(ada), request)), 'forbidden', 'a paired device');
  assert.equal(await codeOf(() => as(missionToken(ada), request)), 'forbidden', 'a mission\'s token');
  assert.equal(await codeOf(() => as(DAEMON_TOKEN, request)), 'forbidden', 'the daemon token');
  assert.equal(await codeOf(() => as(session(bob), request)), 'forbidden', 'another account that is not an administrator');
  assert.deepEqual(await plugin.accountLinks.list(), [], 'nothing was written');

  const own = await as(session(ada), request);
  assert.equal(own.status, 'pending');
  assert.equal(own.requestedBy, ada.id);
  assert.equal(own.acceptedBy, null);
  assert.ok(own.expiresAt - own.requestedAt === 24 * 60 * 60 * 1000, 'a request lapses after a day');
  const forBob = await as(session(root), () => plugin.accountLinks.request(LINK(bob.id, { subject: 'for-bob', reason: 'Answer from the other desk' })));
  assert.equal(forBob.status, 'pending', 'an administrator only asks for someone else');
  assert.equal(forBob.requestedBy, root.id);
  assert.equal(forBob.reason, 'Answer from the other desk');
  assert.ok(dbApi.listAuditLog(50).some((r) => r.action === 'plugin.account_link.request' && r.user_id === root.id && r.actor === `plugin:${ID}`));
  await plugin.accountLinks.revoke(own.id);
  await plugin.accountLinks.revoke(forBob.id);
  await dispose();
});

test('a pending link acts on nothing, and only its holder accepts it — not an administrator for Bob', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const pending = await as(session(root), () => plugin.accountLinks.request(LINK(bob.id, { subject: 'pending' })));
  const acts = plugin.accountLinks.actFor(pending.id);
  assert.equal(await codeOf(() => acts.missions.kill('m-bob')), 'link_pending');
  assert.equal(await codeOf(() => acts.kanban.add({ title: 't', agent: 'worker' }, KEY())), 'link_pending');
  assert.equal(await codeOf(() => acceptAccountLink(pending.id, root.id)), 'link_not_found', 'the administrator who asked');
  assert.equal(await codeOf(() => acceptAccountLink(pending.id, ada.id)), 'link_not_found', 'another account');
  assert.equal(await codeOf(() => declineAccountLink(pending.id, root.id)), 'link_not_found');
  assert.equal((await plugin.accountLinks.get(pending.id))?.status, 'pending');

  const accepted = acceptAccountLink(pending.id, bob.id);
  assert.equal(accepted.accepted_by, bob.id);
  const link = (await plugin.accountLinks.get(pending.id))!;
  assert.equal(link.status, 'active');
  assert.equal(link.expiresAt - link.acceptedAt!, 30 * 24 * 60 * 60 * 1000, 'the days count from the acceptance');
  assert.equal(await codeOf(() => acceptAccountLink(pending.id, bob.id)), 'forbidden', 'accepted once');
  dbApi.createMission('m-bob-stop', 'worker', 'work', undefined, bob.id);
  assert.ok(['killed', 'closed'].includes((await acts.missions.kill('m-bob-stop')).outcome), 'the accepted link acts');
  await dispose();
});

test('a declined or lapsed request never acts', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const declined = await as(session(ada), () => plugin.accountLinks.request(LINK(ada.id, { subject: 'declined' })));
  declineAccountLink(declined.id, ada.id);
  const after = (await plugin.accountLinks.get(declined.id))!;
  assert.equal(after.status, 'revoked');
  assert.equal(after.reasonCode, 'declined');
  assert.equal(await codeOf(() => acceptAccountLink(declined.id, ada.id)), 'link_revoked');
  assert.equal(await codeOf(() => plugin.accountLinks.actFor(declined.id).missions.kill('m-ada')), 'link_revoked');

  const lapsed = await as(session(ada), () => plugin.accountLinks.request(LINK(ada.id, { subject: 'lapsed' })));
  db.prepare('UPDATE plugin_account_links SET expires_at = ? WHERE id = ?').run(Date.now() - 1, lapsed.id);
  assert.equal((await plugin.accountLinks.get(lapsed.id))?.status, 'expired');
  assert.equal(await codeOf(() => acceptAccountLink(lapsed.id, ada.id)), 'link_expired');
  await dispose();
});

test('a request is validated by schema, names an account that can act, and waits within the caps', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const asRoot = <T>(fn: () => Promise<T>) => as(session(root), fn);
  for (const bad of [
    LINK(ada.id, { days: 0 }), LINK(ada.id, { days: 91 }), LINK(ada.id, { days: 1.5 }),
    LINK(ada.id, { actions: [] }), LINK(ada.id, { actions: ['missions.fork'] }), LINK(ada.id, { actions: ['kanban.add', 'kanban.add'] }),
    LINK(ada.id, { subject: '' }), LINK(ada.id, { subject: 'two\nlines' }), LINK(ada.id, { subject: 'x'.repeat(201) }),
    LINK(ada.id, { reason: 'x'.repeat(301) }), LINK(ada.id, { reason: 'a‮b' }),
    LINK(ada.id, { permissions: ['*'] }), LINK(ada.id, { status: 'active' }),
  ]) {
    assert.equal(await codeOf(() => asRoot(() => plugin.accountLinks.request(bad as never))), 'invalid', JSON.stringify(bad).slice(0, 120));
  }
  assert.equal(await codeOf(() => asRoot(() => plugin.accountLinks.request(LINK(randomUUID())))), 'account_inactive');
  const gone = account('gone');
  dbApi.setUserStatus(gone.id, 'disabled');
  assert.equal(await codeOf(() => asRoot(() => plugin.accountLinks.request(LINK(gone.id)))), 'account_inactive');
  const stranger = account('stranger', { rights: ['kanban:write'] });
  assert.equal(await codeOf(() => asRoot(() => plugin.accountLinks.request(LINK(stranger.id)))), 'account_inactive', 'not allowed to use the plugin');

  // Three requests wait for one account at most; asking again for a subject replaces its request.
  const carol = account('carol');
  const first = await as(session(carol), () => plugin.accountLinks.request(LINK(carol.id, { subject: 's1' })));
  const again = await as(session(carol), () => plugin.accountLinks.request(LINK(carol.id, { subject: 's1' })));
  assert.equal((await plugin.accountLinks.get(first.id))?.status, 'revoked', 'replaced by the newer request');
  await as(session(carol), () => plugin.accountLinks.request(LINK(carol.id, { subject: 's2' })));
  await as(session(carol), () => plugin.accountLinks.request(LINK(carol.id, { subject: 's3' })));
  assert.equal(await codeOf(() => as(session(carol), () => plugin.accountLinks.request(LINK(carol.id, { subject: 's4' })))), 'quota_exceeded');
  declineAccountLink(again.id, carol.id);
  assert.equal((await as(session(carol), () => plugin.accountLinks.request(LINK(carol.id, { subject: 's4' })))).status, 'pending');
  await dispose();
});

test('another plugin\'s link, a revoked or an expired link act on nothing', async () => {
  const relay = await pluginWith(ID, ALL);
  const other = await pluginWith(OTHER, ALL);
  const { id: q } = requestQuestion('m-ada');
  const resolveWith = (p: Plugin, linkId: string) => () => p.accountLinks.actFor(linkId).questions.resolve(q, { cancel: true });
  assert.equal(await codeOf(resolveWith(relay.plugin, randomUUID())), 'link_not_found', 'no link for this account');
  assert.equal(await codeOf(resolveWith(relay.plugin, 'not-a-uuid')), 'link_not_found');
  const othersLink = await linked(other.plugin, ada);
  assert.equal(await codeOf(resolveWith(relay.plugin, othersLink.id)), 'link_not_found', 'a link belongs to the plugin that asked for it');
  assert.equal(await relay.plugin.accountLinks.get(othersLink.id), undefined);
  assert.equal(await relay.plugin.accountLinks.revoke(othersLink.id), false);

  const revoked = await linked(relay.plugin, ada, { subject: 'revoked' });
  assert.equal(await relay.plugin.accountLinks.revoke(revoked.id), true, 'a job may revoke');
  assert.equal(await relay.plugin.accountLinks.revoke(revoked.id), false);
  assert.equal((await relay.plugin.accountLinks.get(revoked.id))?.reasonCode, 'plugin');
  assert.equal(await codeOf(resolveWith(relay.plugin, revoked.id)), 'link_revoked');

  const expired = await linked(relay.plugin, ada, { subject: 'expired' });
  db.prepare('UPDATE plugin_account_links SET expires_at = ? WHERE id = ?').run(Date.now() - 1, expired.id);
  assert.equal(await codeOf(resolveWith(relay.plugin, expired.id)), 'link_expired');
  assert.equal((await relay.plugin.accountLinks.get(expired.id))?.status, 'expired');

  assert.equal(listPending('m-ada').some((p) => p.id === q), true, 'the question still waits');
  expirePendingForMission('m-ada');
  await relay.dispose(); await other.dispose();
});

test('accepting a newer request ends the previous generation of the same account and subject', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const first = await linked(plugin, ada, { subject: 'regen' });
  const second = await linked(plugin, ada, { subject: 'regen', actions: ['missions.kill'] });
  assert.notEqual(first.id, second.id);
  const old = await plugin.accountLinks.get(first.id);
  assert.equal(old?.status, 'revoked');
  assert.equal(old?.reasonCode, 'replaced');
  assert.equal(await codeOf(() => plugin.accountLinks.actFor(first.id).missions.kill('m-ada')), 'link_revoked');
  await dispose();
});

test('a link refuses the action it does not carry, an inactive account and a missing right', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const narrow = await linked(plugin, ada, { subject: 'narrow', actions: ['questions.resolve'] });
  assert.equal(await codeOf(() => plugin.accountLinks.actFor(narrow.id).missions.kill('m-ada')), 'action_not_granted');
  assert.equal(await codeOf(() => plugin.accountLinks.actFor(narrow.id).kanban.add({ title: 't', agent: 'worker' }, KEY())), 'action_not_granted');

  const readerLink = await linked(plugin, reader);
  assert.equal(await codeOf(() => plugin.accountLinks.actFor(readerLink.id).kanban.add({ title: 't', agent: 'worker' }, KEY())), 'account_right_missing');
  assert.equal(await codeOf(() => plugin.accountLinks.actFor(readerLink.id).missions.spawn({ agent: 'worker', mission: 'go' }, KEY())), 'account_right_missing');
  await dispose();
});

test('a link is suspended while its account or its plugin cannot act, and resumes after', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const later = account('later');
  const link = await linked(plugin, later);
  const kill = () => plugin.accountLinks.actFor(link.id).missions.kill('m-none');
  const state = async () => { const l = await plugin.accountLinks.get(link.id); return `${l?.status}:${l?.reasonCode}`; };

  dbApi.setUserStatus(later.id, 'disabled');
  assert.equal(await state(), 'suspended:account_inactive');
  assert.equal(await codeOf(kill), 'account_inactive');
  dbApi.setUserStatus(later.id, 'active');
  assert.equal(await state(), 'active:null');

  grantTestPermissions(dbApi, later.id, ['kanban:write', 'missions:spawn']);
  assert.equal(await state(), 'suspended:plugin_access_withdrawn');
  assert.equal(await codeOf(kill), 'account_inactive');
  grantTestPermissions(dbApi, later.id, RIGHTS);
  assert.equal(await state(), 'active:null');

  // The loader settled without the plugin: disabled, or no longer licensed.
  expectPluginTree();
  settlePluginTree([], [ID]);
  try {
    assert.equal(await state(), 'suspended:plugin_inactive');
    assert.equal(await codeOf(kill), 'link_suspended');
    settlePluginTree([ID], [ID]);
    assert.equal(await state(), 'active:null');
    assert.equal(await codeOf(kill), 'PluginMissionError:not_found', 'the link acts again');
  } finally {
    resetPluginActivity();
  }
  await dispose();
});

test('the caller lends nothing: a mission\'s token, the daemon token or another person may not use a link', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const link = await linked(plugin, ada, { subject: 'callers' });
  const kill = () => plugin.accountLinks.actFor(link.id).missions.kill('m-ada');
  assert.equal(await codeOf(() => as(missionToken(ada), kill)), 'forbidden', 'even a mission of the same account');
  assert.equal(await codeOf(() => as(DAEMON_TOKEN, kill)), 'forbidden');
  assert.equal(await codeOf(() => as(session(bob), kill)), 'forbidden', 'another person');
  assert.equal(await codeOf(() => as(device(root), kill)), 'forbidden', 'a superadmin\'s paired device is another person too');
  await dispose();
});

test('a link reaches its account\'s own rows only, from a public route or a job', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const link = await linked(plugin, ada, { subject: 'rows' });
  const acts = plugin.accountLinks.actFor(link.id);
  const mine = requestQuestion('m-ada');
  const bobs = requestQuestion('m-bob');
  assert.equal(await codeOf(() => as(ANONYMOUS, () => acts.questions.resolve(bobs.id, { cancel: true }))), 'PluginQuestionError:not_found');
  assert.equal(await codeOf(() => acts.missions.kill('m-bob')), 'PluginMissionError:not_found', 'Bob\'s mission does not exist for Ada\'s link');
  assert.equal(await codeOf(() => acts.missions.send('m-bob', 'hello', KEY())), 'PluginMissionError:not_found');
  const answered = await as(ANONYMOUS, () => acts.questions.resolve(mine.id, { cancel: true }));
  assert.equal(answered.status, 'cancelled');
  assert.equal(listPending('m-bob').some((p) => p.id === bobs.id), true, 'Bob\'s question still waits');
  assert.ok(dbApi.listAuditLog(50).some((r) => r.action === 'plugin.account_link.questions.resolve' && r.user_id === ada.id));
  expirePendingForMission('m-bob');
  await dispose();
});

test('a superadmin\'s link does not reach other people\'s rows either', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const link = await linked(plugin, root, { subject: 'root-self' });
  assert.equal(link.acceptedBy, root.id, 'an administrator accepts for their own account');
  assert.equal(await codeOf(() => plugin.accountLinks.actFor(link.id).missions.kill('m-ada')), 'PluginMissionError:not_found');
  await dispose();
});

test('a task opened through a link belongs to the account and takes no override', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const link = await linked(plugin, ada, { subject: 'tasks' });
  const acts = plugin.accountLinks.actFor(link.id);
  for (const extra of [{ model: 'x' }, { backend: 'claude' }, { permissionMode: 'bypassPermissions' }, { extraAllowedTools: ['Bash'] },
    { extraMcp: ['m'] }, { extraSkills: ['s'] }, { pipeline: 'code-self' }, { mirror: true }, { fallbackBackend: 'none' }]) {
    assert.equal(await codeOf(() => acts.kanban.add({ title: 't', agent: 'worker', ...extra } as never, KEY())), 'invalid', Object.keys(extra)[0]);
  }
  const task = await as(ANONYMOUS, () => acts.kanban.add({ title: 'Placed', agent: 'worker', description: 'from a peer' }, KEY()));
  assert.equal(task.owner_user_id, ada.id);
  assert.equal(task.backend_override, null);
  assert.equal(task.model_override, null);
  assert.equal(task.permission_mode_override, null);
  assert.ok(dbApi.listAuditLog(50).some((r) => r.action === 'plugin.account_link.kanban.add' && r.target?.includes(task.id)));
  await dispose();
});

test('a mission started through a link belongs to the account, on the plugin\'s channel, with no override', async () => {
  const { plugin, spawned, dispose } = await pluginWith(ID, ALL);
  const link = await linked(plugin, ada, { subject: 'spawn' });
  const acts = plugin.accountLinks.actFor(link.id);
  for (const extra of [{ model: 'x' }, { backend: 'claude' }, { allow: ['Bash'] }, { extraMcp: ['m'] }, { extraSkills: ['s'] }, { meta: { owner: bob.id } }]) {
    assert.equal(await codeOf(() => acts.missions.spawn({ agent: 'worker', mission: 'go', ...extra } as never, KEY())), 'invalid', Object.keys(extra)[0]);
  }
  assert.equal(spawned.length, 0);
  const missionId = await acts.missions.spawn({ agent: 'worker', mission: 'go', title: 'Remote work' }, KEY());
  assert.equal(missionId, 'm-1');
  assert.deepEqual(spawned[0], {
    agent: 'worker', mission: 'go', title: 'Remote work', meta: { account_link: link.id }, channel: `plugin:${ID}`, ownerUserId: ada.id,
  });
  await dispose();
});

test('a link of an account acts for that same person in their own request', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const link = await linked(plugin, ada, { subject: 'own' });
  const q = requestQuestion('m-ada');
  const out = await as(session(ada), () => plugin.accountLinks.actFor(link.id).questions.resolve(q.id, { cancel: true }));
  assert.equal(out.status, 'cancelled');
  const listed = await plugin.accountLinks.list();
  assert.ok(listed.some((l) => l.id === link.id && l.status === 'active'));
  await dispose();
});

test('the plugin hears its own links accepted, declined, revoked, suspended and resumed, and no other plugin does', async () => {
  resetAccountLinkAnnouncements();
  const relay = await pluginWith(ID, ALL);
  const other = await pluginWith(OTHER, ALL);
  const heard: PluginAccountLinkEvent[] = [];
  const overheard: PluginAccountLinkEvent[] = [];
  for (const kind of ['account_link_accepted', 'account_link_declined', 'account_link_revoked', 'account_link_suspended', 'account_link_resumed'] as const) {
    relay.plugin.events.on(kind, (ev) => { heard.push(ev); });
    other.plugin.events.on(kind, (ev) => { overheard.push(ev); });
  }
  const dave = account('dave');
  const link = await linked(relay.plugin, dave, { subject: 'heard' });
  const declined = await as(session(dave), () => relay.plugin.accountLinks.request(LINK(dave.id, { subject: 'no' })));
  declineAccountLink(declined.id, dave.id);
  assert.deepEqual(announceAccountLinkActivity(ID, true), [], 'nothing to resume that was never suspended');
  assert.ok(announceAccountLinkActivity(ID, false).includes(link.id));
  assert.ok(announceAccountLinkActivity(ID, true).includes(link.id));
  await relay.plugin.accountLinks.revoke(link.id);
  await flush();
  // Earlier tests left other accepted links of this plugin: Dave's are the ones followed here.
  const daves = heard.filter((ev) => ev.userId === dave.id);
  assert.deepEqual(daves.map((ev) => `${ev.kind}:${ev.reasonCode}`), [
    'account_link_accepted:null', 'account_link_declined:declined', 'account_link_suspended:plugin_inactive',
    'account_link_resumed:null', 'account_link_revoked:plugin',
  ]);
  assert.equal(daves[0]?.linkId, link.id);
  assert.equal(daves[0]?.subject, 'heard');
  assert.ok(heard.every((ev) => ev.kind === 'account_link_suspended' || ev.kind === 'account_link_resumed' || ev.userId === dave.id));
  assert.deepEqual(overheard, []);
  await relay.dispose(); await other.dispose();
});

test('removing the plugin revokes every link it held, waiting or accepted', async () => {
  const { plugin, dispose } = await pluginWith(OTHER, ALL);
  const erin = account('erin');
  const accepted = await linked(plugin, erin, { subject: 'kept' });
  const waiting = await as(session(erin), () => plugin.accountLinks.request(LINK(erin.id, { subject: 'waiting' })));
  const revoked = revokePluginAccountLinks(OTHER);
  assert.ok(revoked.includes(accepted.id) && revoked.includes(waiting.id));
  for (const id of [accepted.id, waiting.id]) {
    const link = await plugin.accountLinks.get(id);
    assert.equal(link?.status, 'revoked');
    assert.equal(link?.reasonCode, 'plugin_removed');
  }
  assert.equal(await codeOf(() => plugin.accountLinks.actFor(accepted.id).missions.kill('m-none')), 'link_revoked');
  assert.deepEqual(revokePluginAccountLinks(OTHER), [], 'idempotent');
  await dispose();
});

const seen = new Set<string>();
/** An agent of `missionId` asks a question; the card is pending when this returns. */
function requestQuestion(missionId: string): { id: string } {
  void requestPermission({ mission_id: missionId, agent: 'worker', tool_name: 'ask_user', input: { questions: [{ question: 'Go?' }] }, tool_use_id: randomUUID() });
  const card = listPending(missionId).find((p) => p.tool_name === 'ask_user' && !seen.has(p.id));
  assert.ok(card, 'the card is pending');
  seen.add(card.id);
  return { id: card.id };
}

/* ── Ceilings, replays, remote work ── */

const countOf = (sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;
/** Every row an action could have written. */
const footprint = () => ({
  tasks: countOf('SELECT COUNT(*) AS n FROM tasks'),
  missions: countOf('SELECT COUNT(*) AS n FROM missions'),
  ops: countOf('SELECT COUNT(*) AS n FROM plugin_account_link_ops'),
});
const tasksOfLink = (linkId: string) => db.prepare(`SELECT id FROM tasks
  WHERE CASE WHEN json_valid(source_meta) THEN json_extract(source_meta, '$.account_link') END = ?`).all(linkId) as { id: string }[];
async function errorOf(fn: () => Promise<unknown>): Promise<InstanceType<typeof PluginAccountLinkError>> {
  try { await fn(); } catch (err) {
    if (err instanceof PluginAccountLinkError) return err;
    throw err;
  }
  throw new Error('expected a refusal');
}
async function withIsolation<T>(patch: Record<string, unknown>, run: () => Promise<T>): Promise<T> {
  const live = config();
  setConfig({ ...live, host: { ...live.host, isolation: { ...live.host.isolation, ...patch } } });
  try { return await run(); } finally { setConfig(live); }
}

test('without a delegation nothing happens: link_not_found, and no row is written', async () => {
  const { plugin, spawned, dispose } = await pluginWith(ID, ALL);
  const other = await pluginWith(OTHER, ALL);
  const theirs = await linked(other.plugin, ada, { subject: 'theirs' });
  const before = footprint();
  const audits = countOf('SELECT COUNT(*) AS n FROM audit_log');
  for (const id of [randomUUID(), 'not-a-link', theirs.id]) {
    const acts = plugin.accountLinks.actFor(id);
    assert.equal(await codeOf(() => acts.missions.spawn({ agent: 'worker', mission: 'go' }, KEY())), 'link_not_found', id);
    assert.equal(await codeOf(() => acts.kanban.add({ title: 't', agent: 'worker' }, KEY())), 'link_not_found');
    assert.equal(await codeOf(() => acts.missions.send('m-ada', 'hello', KEY())), 'link_not_found');
    assert.equal(await codeOf(() => acts.missions.kill('m-ada')), 'link_not_found');
  }
  assert.equal(spawned.length, 0);
  assert.deepEqual(footprint(), before);
  assert.equal(countOf('SELECT COUNT(*) AS n FROM audit_log'), audits, 'an unknown id names nobody: nothing is written down');
  await dispose(); await other.dispose();
});

test('past a ceiling, quota_exceeded, and nothing happens', async () => {
  const { plugin, spawned, dispose } = await pluginWith(ID, ALL);
  const fay = account('fay');
  for (const limits of [{ spawnsPerHour: 21 }, { sendsPerHour: 61 }, { runningMissions: 4 }, { runningMissions: 0 }, { spawnsPerHour: 1.5 }, { burst: 1 }]) {
    assert.equal(await codeOf(() => as(session(fay), () => plugin.accountLinks.request(LINK(fay.id, { subject: 'over', limits })))), 'invalid',
      JSON.stringify(limits));
  }
  const usual = await linked(plugin, fay, { subject: 'usual' });
  assert.deepEqual(usual.limits, { spawnsPerHour: 20, sendsPerHour: 60, runningMissions: 3 }, 'Timon\'s ceilings by default');

  const link = await linked(plugin, fay, { subject: 'tight', limits: { spawnsPerHour: 2, sendsPerHour: 1 } });
  assert.deepEqual(link.limits, { spawnsPerHour: 2, sendsPerHour: 1, runningMissions: 3 });
  const acts = plugin.accountLinks.actFor(link.id);
  await acts.missions.spawn({ agent: 'worker', mission: 'one' }, KEY());
  await acts.kanban.add({ title: 'two', agent: 'worker' }, KEY());
  let before = footprint();
  assert.equal(await codeOf(() => acts.missions.spawn({ agent: 'worker', mission: 'three' }, KEY())), 'quota_exceeded');
  assert.equal(await codeOf(() => acts.kanban.add({ title: 'three', agent: 'worker' }, KEY())), 'quota_exceeded', 'tasks and missions share the hour');
  assert.equal(spawned.length, 1);
  assert.deepEqual(footprint(), before);

  // One message already said this hour: the next one is refused before it reaches the mission.
  reserveAccountLinkOp({ link_id: link.id, key: randomUUID(), action: 'missions.send', input_hash: 'x', at: Date.now() });
  before = footprint();
  assert.equal(await codeOf(() => acts.missions.send('m-ada', 'hello', KEY())), 'quota_exceeded');
  assert.deepEqual(footprint(), before);

  // Missions it started that still run, directly or through its tasks.
  const busy = await linked(plugin, fay, { subject: 'busy', limits: { runningMissions: 1 } });
  dbApi.createMission(randomUUID(), 'worker', 'still running', { channel: `plugin:${ID}`, meta: { account_link: busy.id } }, fay.id);
  before = footprint();
  assert.equal(await codeOf(() => plugin.accountLinks.actFor(busy.id).missions.spawn({ agent: 'worker', mission: 'more' }, KEY())), 'quota_exceeded');
  assert.equal(spawned.length, 1);
  assert.deepEqual(footprint(), before);

  // The plugin's own spawn quota, past which nothing a link asks starts either.
  const live = config();
  setConfig({ ...live, pluginPolicy: { ...live.pluginPolicy, spawn: { ...live.pluginPolicy.spawn, max: 0 } } });
  try {
    before = footprint();
    assert.equal(await codeOf(() => plugin.accountLinks.actFor(usual.id).missions.spawn({ agent: 'worker', mission: 'go' }, KEY())), 'quota_exceeded');
    assert.equal(await codeOf(() => plugin.accountLinks.actFor(usual.id).kanban.add({ title: 't', agent: 'worker' }, KEY())), 'quota_exceeded');
    assert.deepEqual(footprint(), before);
  } finally {
    setConfig(live);
  }
  assert.equal(spawned.length, 1);
  assert.ok(dbApi.listAuditLog(200).some((r) => r.action === 'plugin.account_link.missions.spawn.refused'
    && r.user_id === fay.id && r.target === `link:${link.id} code:quota_exceeded`), 'a refusal is written down under the account');
  await dispose();
});

test('a replayed call acts once: the same key answers duplicate with the first result', async () => {
  const { plugin, spawned, dispose } = await pluginWith(ID, ALL);
  const gus = account('gus');
  const link = await linked(plugin, gus, { subject: 'replay' });
  const acts = plugin.accountLinks.actFor(link.id);

  const key = KEY();
  const first = await acts.missions.spawn({ agent: 'worker', mission: 'go' }, key);
  const replay = await errorOf(() => acts.missions.spawn({ mission: 'go', agent: 'worker' }, key));
  assert.equal(replay.code, 'duplicate');
  assert.equal(replay.result, first, 'the first result, whatever the order of the fields');
  const misuse = await errorOf(() => acts.missions.spawn({ agent: 'worker', mission: 'something else' }, key));
  assert.equal(misuse.code, 'duplicate');
  assert.equal(misuse.result, undefined, 'another input under a spent key gets no result');
  assert.equal(spawned.length, 1, 'one effect');

  const taskKey = KEY();
  const task = await acts.kanban.add({ title: 'Once', agent: 'worker' }, taskKey);
  const again = await errorOf(() => acts.kanban.add({ title: 'Once', agent: 'worker' }, taskKey));
  assert.equal(again.code, 'duplicate');
  assert.equal((again.result as { id: string }).id, task.id);
  assert.deepEqual(tasksOfLink(link.id).map((t) => t.id), [task.id], 'one task');

  // The key is required and checked before anything happens.
  for (const opts of [undefined, {}, { idempotencyKey: 'short' }, { idempotencyKey: 'x'.repeat(129) }, { idempotencyKey: 'line\nbreak-key' },
    { idempotencyKey: randomUUID(), extra: true }]) {
    assert.equal(await codeOf(() => acts.missions.spawn({ agent: 'worker', mission: 'go' }, opts as never)), 'invalid', JSON.stringify(opts));
    assert.equal(await codeOf(() => acts.kanban.add({ title: 't', agent: 'worker' }, opts as never)), 'invalid');
  }
  assert.equal(spawned.length, 1);

  // A call that failed had no effect: its key stays free.
  const failed = KEY();
  assert.equal(await codeOf(() => acts.kanban.add({ title: 'Bad', agent: 'worker', type: 'nope' }, failed)), 'PluginTaskError:invalid');
  assert.ok((await acts.kanban.add({ title: 'Good', agent: 'worker' }, failed)).id);

  // A key is the link's: on another link it is another call. And it is kept 24 hours, no longer.
  const sibling = await linked(plugin, gus, { subject: 'replay-sibling' });
  await plugin.accountLinks.actFor(sibling.id).missions.spawn({ agent: 'worker', mission: 'go' }, key);
  assert.equal(spawned.length, 2);
  db.prepare('UPDATE plugin_account_link_ops SET at = at - ? WHERE link_id = ?').run(ACCOUNT_LINK_OPS_RETENTION_MS + 1, link.id);
  await acts.missions.spawn({ agent: 'worker', mission: 'go' }, key);
  assert.equal(spawned.length, 3);

  // A call still in flight under the key: a replay waits for nothing and acts on nothing.
  const inFlight = randomUUID();
  reserveAccountLinkOp({ link_id: link.id, key: inFlight, action: 'missions.spawn', input_hash: 'x', at: Date.now() });
  assert.equal(await codeOf(() => acts.missions.spawn({ agent: 'worker', mission: 'go' }, { idempotencyKey: inFlight })), 'duplicate');
  settleAccountLinkOp(link.id, inFlight, 'm-x');
  assert.equal(spawned.length, 3);
  await dispose();
});

test('a link that serves another machine makes its missions and tasks remote, refused where they cannot be fenced', async () => {
  const { plugin, spawned, dispose } = await pluginWith(ID, ALL);
  const hal = account('hal');
  for (const remote of [{ machine: '' }, { machine: 'a\nb' }, { machine: 'studio', extra: 1 }, 'studio']) {
    assert.equal(await codeOf(() => as(session(hal), () => plugin.accountLinks.request(LINK(hal.id, { subject: 'bad-remote', remote })))), 'invalid');
  }
  const link = await linked(plugin, hal, { subject: 'remote', remote: { machine: 'studio-mac' } });
  assert.deepEqual(link.remote, { machine: 'studio-mac' });
  assert.equal((await linked(plugin, hal, { subject: 'local' })).remote, null);
  const acts = plugin.accountLinks.actFor(link.id);
  // The caller can neither set nor drop it.
  assert.equal(await codeOf(() => acts.missions.spawn({ agent: 'worker', mission: 'go', remote: { machine: 'elsewhere' } } as never, KEY())), 'invalid');

  await withIsolation({ filesystem: 'off' }, async () => {
    const before = footprint();
    assert.equal(await codeOf(() => acts.missions.spawn({ agent: 'worker', mission: 'go' }, KEY())), 'PluginMissionError:remote_execution_refused');
    assert.equal(await codeOf(() => acts.kanban.add({ title: 't', agent: 'worker' }, KEY())), 'PluginTaskError:remote_execution_refused');
    assert.deepEqual(footprint(), before);
    assert.equal(spawned.length, 0);
  });
  await withIsolation({ remoteExecution: 'unisolated' }, async () => {
    await acts.missions.spawn({ agent: 'worker', mission: 'go' }, KEY());
    assert.deepEqual(spawned[0]?.remote, { machine: 'studio-mac' });
    assert.equal(spawned[0]?.ownerUserId, hal.id, 'owner = the account');
    const task = await acts.kanban.add({ title: 'Placed', agent: 'worker' }, KEY());
    const row = dbApi.getTask(task.id)!;
    assert.deepEqual(JSON.parse(row.remote_origin ?? 'null'), { machine: 'studio-mac' });
    assert.equal(row.owner_user_id, hal.id, 'owner = the account, never the plugin');
    assert.deepEqual(JSON.parse(row.source_meta ?? 'null'), { account_link: link.id, plugin: ID });
  });
  await dispose();
});
