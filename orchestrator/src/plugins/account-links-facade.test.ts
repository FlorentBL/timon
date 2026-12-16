/**
 * `ctx.accountLinks` (API 31) as a THIRD-PARTY plugin reaches it. The refusals
 * come first, because they are the contract: nobody but a superadmin's browser
 * session confirms a link (not an anonymous caller, a job, a paired device, a
 * mission's token or the daemon token); an unconfirmed account, a link of
 * another plugin, a revoked or expired link, a missing action, an inactive
 * account or a missing right act on nothing. Then what a link does: it acts for
 * its account only, on that account's own rows, with nothing the caller chose
 * beyond what the contract offers.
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
const { PluginQuestionError } = await import('./questions-facade.js');
const { PluginMissionError } = await import('./missions-facade.js');
const { runPluginRequest } = await import('./als.js');
const { db, dbApi } = await import('../db.js');
const { requestPermission, listPending, expirePendingForMission } = await import('../permissions.js');
const { TimonConfigSchema } = await import('../config/schema.js');
const { setConfig } = await import('../config/load.js');
const { agentDir } = await import('../paths.js');
import type { PluginRequestIdentity } from './als.js';
import type { PluginMissionInput } from './sdk-contract/missions.js';

const ID = 'acme-fleet';
const OTHER = 'acme-other';
setConfig(TimonConfigSchema.parse({ pluginPolicy: { spawn: { approved: [ID, OTHER] } } }));

function account(name: string, opts: { superadmin?: boolean; rights?: string[] } = {}) {
  const id = randomUUID();
  const user = createTestAccount(dbApi, { id, email: `${name}-${id}@example.test`, name, passwordHash: 'unused', isSuperadmin: opts.superadmin === true });
  if (!opts.superadmin) grantTestPermissions(dbApi, id, opts.rights ?? [`plugin:${ID}`, `plugin:${OTHER}`, 'kanban:write', 'missions:spawn']);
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

type User = { id: string; email: string; name: string };
/** A person's browser session, as `identityFromRequest` builds it. */
function session(user: User, superadmin = false): PluginRequestIdentity {
  return {
    viewer: { id: user.id, isSuperadmin: superadmin, permissions: dbApi.listPermissionsForUser(user.id) },
    user: { id: user.id, email: user.email, name: user.name, is_superadmin: superadmin },
    ownerUserId: user.id, person: true, session: true, caller: { kind: 'person' },
  };
}
/** The same person through a paired device: a person, never a session of this machine. */
function device(user: User, superadmin = false): PluginRequestIdentity {
  const { session: _session, ...rest } = session(user, superadmin);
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

const ALL = ['accounts:act-for', 'questions:answer', 'missions:control', 'missions:spawn', 'kanban:write'];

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

async function codeOf(fn: () => Promise<unknown>): Promise<string | undefined> {
  try { await fn(); } catch (err) {
    if (err instanceof PluginAccountLinkError) return err.code;
    if (err instanceof PluginQuestionError || err instanceof PluginMissionError) return `${err.name}:${err.code}`;
    if (err instanceof PluginPermissionError) return 'permission';
    return `other: ${String(err)}`;
  }
  return undefined;
}

const LINK = (userId: string, overrides: Record<string, unknown> = {}) => ({
  userId, subject: 'peer:abc remote:ada', actions: ['questions.resolve', 'missions.send', 'missions.kill', 'missions.spawn', 'kanban.add'], days: 30, ...overrides,
});

test('a manifest written before API 33 cannot declare accounts:act-for', () => {
  const res = readManifest({ timon: { id: 'old', apiVersion: 32, permissions: ['accounts:act-for'] } });
  assert.equal(res.ok, false);
  if (!res.ok) assert.match(res.message, /accounts:act-for.*apiVersion: 33/);
});

test('without accounts:act-for, or unsigned, nothing is confirmed, listed or acted on', async () => {
  const bare = await pluginWith(ID, ['questions:answer']);
  assert.equal(await codeOf(() => as(session(root, true), () => bare.plugin.accountLinks.confirm(LINK(ada.id)))), 'permission');
  assert.equal(await codeOf(() => bare.plugin.accountLinks.list()), 'permission');
  assert.throws(() => bare.plugin.accountLinks.actFor(randomUUID()), PluginPermissionError);
  await bare.dispose();
  const unsigned = await pluginWith(ID, ALL, { signed: false });
  assert.equal(await codeOf(() => as(session(root, true), () => unsigned.plugin.accountLinks.confirm(LINK(ada.id)))), 'forbidden');
  assert.equal(await codeOf(() => unsigned.plugin.accountLinks.list()), 'forbidden');
  await unsigned.dispose();
});

test('only a superadmin signed in from a browser session of this machine confirms a link', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const confirm = () => plugin.accountLinks.confirm(LINK(ada.id));
  assert.equal(await codeOf(confirm), 'forbidden', 'a job');
  assert.equal(await codeOf(() => as(ANONYMOUS, confirm)), 'forbidden', 'an anonymous caller');
  assert.equal(await codeOf(() => as(device(root, true), confirm)), 'forbidden', 'a paired device, even the superadmin\'s');
  assert.equal(await codeOf(() => as(missionToken(root), confirm)), 'forbidden', 'a mission\'s token');
  assert.equal(await codeOf(() => as(DAEMON_TOKEN, confirm)), 'forbidden', 'the daemon token');
  assert.equal(await codeOf(() => as(session(ada), confirm)), 'forbidden', 'an account that is not a superadmin, for itself');
  assert.deepEqual(await plugin.accountLinks.list(), [], 'nothing was written');
  const link = await as(session(root, true), confirm);
  assert.equal(link.userId, ada.id);
  assert.equal(link.status, 'active');
  assert.equal(link.confirmedBy, root.id);
  assert.ok(link.expiresAt - link.confirmedAt === 30 * 24 * 60 * 60 * 1000);
  assert.ok(dbApi.listAuditLog(50).some((r) => r.action === 'plugin.account_link.confirm' && r.user_id === root.id && r.actor === `plugin:${ID}`));
  await dispose();
});

test('a confirmation is validated by schema and names an account that can act', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const asRoot = <T>(fn: () => Promise<T>) => as(session(root, true), fn);
  for (const bad of [
    LINK(ada.id, { days: 0 }), LINK(ada.id, { days: 91 }), LINK(ada.id, { days: 1.5 }),
    LINK(ada.id, { actions: [] }), LINK(ada.id, { actions: ['missions.fork'] }), LINK(ada.id, { actions: ['kanban.add', 'kanban.add'] }),
    LINK(ada.id, { subject: '' }), LINK(ada.id, { subject: 'two\nlines' }), LINK(ada.id, { subject: 'x'.repeat(201) }),
    LINK(ada.id, { permissions: ['*'] }),
  ]) {
    assert.equal(await codeOf(() => asRoot(() => plugin.accountLinks.confirm(bad as never))), 'invalid', JSON.stringify(bad).slice(0, 120));
  }
  assert.equal(await codeOf(() => asRoot(() => plugin.accountLinks.confirm(LINK(randomUUID())))), 'account_inactive');
  const gone = account('gone');
  dbApi.setUserStatus(gone.id, 'disabled');
  assert.equal(await codeOf(() => asRoot(() => plugin.accountLinks.confirm(LINK(gone.id)))), 'account_inactive');
  const stranger = account('stranger', { rights: ['kanban:write'] });
  assert.equal(await codeOf(() => asRoot(() => plugin.accountLinks.confirm(LINK(stranger.id)))), 'account_inactive', 'not allowed to use the plugin');
  await dispose();
});

test('an unconfirmed account, another plugin\'s link, a revoked or an expired link act on nothing', async () => {
  const fleet = await pluginWith(ID, ALL);
  const other = await pluginWith(OTHER, ALL);
  const { id: q } = requestQuestion('m-ada');
  const resolveWith = (p: typeof fleet.plugin, linkId: string) => () => p.accountLinks.actFor(linkId).questions.resolve(q, { cancel: true });
  assert.equal(await codeOf(resolveWith(fleet.plugin, randomUUID())), 'link_not_found', 'no link for this account');
  assert.equal(await codeOf(resolveWith(fleet.plugin, 'not-a-uuid')), 'link_not_found');
  const othersLink = await as(session(root, true), () => other.plugin.accountLinks.confirm(LINK(ada.id)));
  assert.equal(await codeOf(resolveWith(fleet.plugin, othersLink.id)), 'link_not_found', 'a link belongs to the plugin it was confirmed for');
  assert.equal(await fleet.plugin.accountLinks.get(othersLink.id), undefined);

  const revoked = await as(session(root, true), () => fleet.plugin.accountLinks.confirm(LINK(ada.id, { subject: 'revoked' })));
  assert.equal(await fleet.plugin.accountLinks.revoke(revoked.id), true, 'a job may revoke');
  assert.equal(await fleet.plugin.accountLinks.revoke(revoked.id), false);
  assert.equal(await codeOf(resolveWith(fleet.plugin, revoked.id)), 'link_revoked');

  const expired = await as(session(root, true), () => fleet.plugin.accountLinks.confirm(LINK(ada.id, { subject: 'expired' })));
  db.prepare('UPDATE plugin_account_links SET expires_at = ? WHERE id = ?').run(Date.now() - 1, expired.id);
  assert.equal(await codeOf(resolveWith(fleet.plugin, expired.id)), 'link_expired');
  assert.equal((await fleet.plugin.accountLinks.get(expired.id))?.status, 'expired');

  assert.equal(listPending('m-ada').some((p) => p.id === q), true, 'the question still waits');
  expirePendingForMission('m-ada');
  await fleet.dispose(); await other.dispose();
});

test('confirming again ends the previous generation of the same account and subject', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const first = await as(session(root, true), () => plugin.accountLinks.confirm(LINK(ada.id, { subject: 'regen' })));
  const second = await as(session(root, true), () => plugin.accountLinks.confirm(LINK(ada.id, { subject: 'regen', actions: ['missions.kill'] })));
  assert.notEqual(first.id, second.id);
  assert.equal((await plugin.accountLinks.get(first.id))?.status, 'revoked');
  assert.equal(await codeOf(() => plugin.accountLinks.actFor(first.id).missions.kill('m-ada')), 'link_revoked');
  await dispose();
});

test('a link refuses the action it does not carry, an inactive account and a missing right', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const narrow = await as(session(root, true), () => plugin.accountLinks.confirm(LINK(ada.id, { subject: 'narrow', actions: ['questions.resolve'] })));
  assert.equal(await codeOf(() => plugin.accountLinks.actFor(narrow.id).missions.kill('m-ada')), 'action_not_granted');
  assert.equal(await codeOf(() => plugin.accountLinks.actFor(narrow.id).kanban.add({ title: 't', agent: 'worker' })), 'action_not_granted');

  const readerLink = await as(session(root, true), () => plugin.accountLinks.confirm(LINK(reader.id)));
  assert.equal(await codeOf(() => plugin.accountLinks.actFor(readerLink.id).kanban.add({ title: 't', agent: 'worker' })), 'account_right_missing');
  assert.equal(await codeOf(() => plugin.accountLinks.actFor(readerLink.id).missions.spawn({ agent: 'worker', mission: 'go' })), 'account_right_missing');

  const later = account('later');
  const laterLink = await as(session(root, true), () => plugin.accountLinks.confirm(LINK(later.id)));
  dbApi.setUserStatus(later.id, 'disabled');
  assert.equal((await plugin.accountLinks.get(laterLink.id))?.status, 'suspended');
  assert.equal(await codeOf(() => plugin.accountLinks.actFor(laterLink.id).kanban.add({ title: 't', agent: 'worker' })), 'account_inactive');
  await dispose();
});

test('the caller lends nothing: a mission\'s token, the daemon token or another person may not use a link', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const link = await as(session(root, true), () => plugin.accountLinks.confirm(LINK(ada.id, { subject: 'callers' })));
  const kill = () => plugin.accountLinks.actFor(link.id).missions.kill('m-ada');
  assert.equal(await codeOf(() => as(missionToken(ada), kill)), 'forbidden', 'even a mission of the same account');
  assert.equal(await codeOf(() => as(DAEMON_TOKEN, kill)), 'forbidden');
  assert.equal(await codeOf(() => as(session(bob), kill)), 'forbidden', 'another person');
  assert.equal(await codeOf(() => as(device(root, true), kill)), 'forbidden', 'a superadmin\'s paired device is another person too');
  await dispose();
});

test('a link reaches its account\'s own rows only, from a public route or a job', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const link = await as(session(root, true), () => plugin.accountLinks.confirm(LINK(ada.id, { subject: 'rows' })));
  const acts = plugin.accountLinks.actFor(link.id);
  const mine = requestQuestion('m-ada');
  const bobs = requestQuestion('m-bob');
  assert.equal(await codeOf(() => as(ANONYMOUS, () => acts.questions.resolve(bobs.id, { cancel: true }))), 'PluginQuestionError:not_found');
  assert.equal(await codeOf(() => acts.missions.kill('m-bob')), 'PluginMissionError:not_found', 'Bob\'s mission does not exist for Ada\'s link');
  assert.equal(await codeOf(() => acts.missions.send('m-bob', 'hello')), 'PluginMissionError:not_found');
  const answered = await as(ANONYMOUS, () => acts.questions.resolve(mine.id, { cancel: true }));
  assert.equal(answered.status, 'cancelled');
  assert.equal(listPending('m-bob').some((p) => p.id === bobs.id), true, 'Bob\'s question still waits');
  assert.ok(dbApi.listAuditLog(50).some((r) => r.action === 'plugin.account_link.questions.resolve' && r.user_id === ada.id));
  expirePendingForMission('m-bob');
  await dispose();
});

test('a superadmin\'s link does not reach other people\'s rows either', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const link = await as(session(root, true), () => plugin.accountLinks.confirm(LINK(root.id, { subject: 'root-self' })));
  assert.equal(await codeOf(() => plugin.accountLinks.actFor(link.id).missions.kill('m-ada')), 'PluginMissionError:not_found');
  await dispose();
});

test('a task opened through a link belongs to the account and takes no override', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const link = await as(session(root, true), () => plugin.accountLinks.confirm(LINK(ada.id, { subject: 'tasks' })));
  const acts = plugin.accountLinks.actFor(link.id);
  for (const extra of [{ model: 'x' }, { backend: 'claude' }, { permissionMode: 'bypassPermissions' }, { extraAllowedTools: ['Bash'] },
    { extraMcp: ['m'] }, { extraSkills: ['s'] }, { pipeline: 'code-self' }, { mirror: true }, { fallbackBackend: 'none' }]) {
    assert.equal(await codeOf(() => acts.kanban.add({ title: 't', agent: 'worker', ...extra } as never)), 'invalid', Object.keys(extra)[0]);
  }
  const task = await as(ANONYMOUS, () => acts.kanban.add({ title: 'Placed', agent: 'worker', description: 'from a peer' }));
  assert.equal(task.owner_user_id, ada.id);
  assert.equal(task.backend_override, null);
  assert.equal(task.model_override, null);
  assert.equal(task.permission_mode_override, null);
  assert.ok(dbApi.listAuditLog(50).some((r) => r.action === 'plugin.account_link.kanban.add' && r.target?.includes(task.id)));
  await dispose();
});

test('a mission started through a link belongs to the account, on the plugin\'s channel, with no override', async () => {
  const { plugin, spawned, dispose } = await pluginWith(ID, ALL);
  const link = await as(session(root, true), () => plugin.accountLinks.confirm(LINK(ada.id, { subject: 'spawn' })));
  const acts = plugin.accountLinks.actFor(link.id);
  for (const extra of [{ model: 'x' }, { backend: 'claude' }, { allow: ['Bash'] }, { extraMcp: ['m'] }, { extraSkills: ['s'] }, { meta: { owner: bob.id } }]) {
    assert.equal(await codeOf(() => acts.missions.spawn({ agent: 'worker', mission: 'go', ...extra } as never)), 'invalid', Object.keys(extra)[0]);
  }
  assert.equal(spawned.length, 0);
  const missionId = await acts.missions.spawn({ agent: 'worker', mission: 'go', title: 'Remote work' });
  assert.equal(missionId, 'm-1');
  assert.deepEqual(spawned[0], {
    agent: 'worker', mission: 'go', title: 'Remote work', meta: { account_link: link.id }, channel: `plugin:${ID}`, ownerUserId: ada.id,
  });
  await dispose();
});

test('a link of an account acts for that same person in their own request', async () => {
  const { plugin, dispose } = await pluginWith(ID, ALL);
  const link = await as(session(root, true), () => plugin.accountLinks.confirm(LINK(ada.id, { subject: 'own' })));
  const q = requestQuestion('m-ada');
  const out = await as(session(ada), () => plugin.accountLinks.actFor(link.id).questions.resolve(q.id, { cancel: true }));
  assert.equal(out.status, 'cancelled');
  const listed = await plugin.accountLinks.list();
  assert.ok(listed.some((l) => l.id === link.id && l.status === 'active'));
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
