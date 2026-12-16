/**
 * `ctx.projects` under project sharing: Alice and Bob on X, Bob alone on Y
 * (he registered it), Chloe outside the team. A request sees only its
 * account's projects, a project it may not see answers like one nobody
 * registered; a job acts for no account and is not scoped; an install that
 * never went members-only lists everything, as before.
 */
import '../test-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';

await import('../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { createTestAccount, grantTestPermissions } = await import('../../tests/helpers/accounts.js');
const { readManifest, PLUGIN_API_VERSION } = await import('./manifest.js');
const { createPluginContext, daemonHost, PluginProjectError } = await import('./context.js');
const { runPluginRequest } = await import('./als.js');
const { projectsFor } = await import('./projects-facade.js');
const { dbApi } = await import('../db.js');
const { createProject } = await import('../projects.js');
const { createWorkspace } = await import('../workspaces.js');
const { registerProjectMembershipSource } = await import('../users/project-access.js');

const { mountOfficialProviders } = await import('../../tests/helpers/official-providers.js');
await mountOfficialProviders();

const root = createTestAccount(dbApi, { email: 'facade-root@test.local', name: 'Root', passwordHash: 'unused', isSuperadmin: true });
const alice = createTestAccount(dbApi, { email: 'facade-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'facade-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const chloe = createTestAccount(dbApi, { email: 'facade-chloe@test.local', name: 'Chloe', passwordHash: 'unused' });
for (const account of [alice, bob, chloe]) grantTestPermissions(dbApi, account.id, ['projects:read', 'projects:manage']);

createWorkspace({ name: 'Team', slug: 'team' });
createProject('x', { name: 'X', workspace: 'team' });
createProject('y', { name: 'Y', workspace: 'team' });
dbApi.setProjectOwner('y', bob.id);
// Registered by the plugin under test, so only the sharing decides who edits them.
dbApi.setProjectCreatedBy('x', 'plugin:acme-projects');
dbApi.setProjectCreatedBy('y', 'plugin:acme-projects');

type Account = typeof alice;
const viewerOf = (account: Account) => ({ id: account.id, isSuperadmin: account.is_superadmin, permissions: [] });
const asRequest = (account: Account) => projectsFor({
  pluginId: 'acme-projects', job: false, superadmin: viewerOf(account).isSuperadmin, manage: true,
  ownerUserId: account.id, viewer: viewerOf(account),
});
const asJob = () => projectsFor({ pluginId: 'acme-projects', job: true, superadmin: false, manage: true, ownerUserId: null });

const slugsOf = (list: { slug: string }[]) => list.map((p) => p.slug).filter((s) => s === 'x' || s === 'y').sort();
const teamOf = (facade: ReturnType<typeof projectsFor>) => facade.workspaces().find((w) => w.slug === 'team')?.projects.slice().sort();
const code = (c: string) => (err: unknown) => err instanceof PluginProjectError && err.code === c;

test('before the install goes members-only, every account lists and reads every project', () => {
  for (const account of [alice, bob, chloe]) {
    const facade = asRequest(account);
    assert.deepEqual(slugsOf(facade.list()), ['x', 'y'], account.name);
    assert.equal(facade.get('y')?.slug, 'y', account.name);
    assert.deepEqual(teamOf(facade), ['x', 'y'], account.name);
  }
});

const memberships: Record<string, { project: string; role: 'reader' | 'contributor' | 'manager' }[]> = {
  [alice.id]: [{ project: 'x', role: 'contributor' }],
  [bob.id]: [{ project: 'x', role: 'manager' }],
};

test('with a source, each account lists only its projects; root and a job list everything', () => {
  registerProjectMembershipSource('acme-team', (userId) => memberships[userId] ?? []);
  const expected: [string, ReturnType<typeof projectsFor>, string[]][] = [
    ['alice', asRequest(alice), ['x']],
    ['bob', asRequest(bob), ['x', 'y']],
    ['chloe', asRequest(chloe), []],
    ['root', asRequest(root), ['x', 'y']],
    ['job', asJob(), ['x', 'y']],
  ];
  for (const [who, facade, slugs] of expected) {
    assert.deepEqual(slugsOf(facade.list()), slugs, who);
    assert.deepEqual(teamOf(facade), slugs, who);
  }
});

test('Chloe gets the answer of a project nobody registered, on every method', () => {
  const facade = asRequest(chloe);
  for (const slug of ['x', 'y']) {
    assert.equal(facade.get(slug), undefined, slug);
    assert.throws(() => facade.roles(slug), code('not_found'), slug);
    assert.throws(() => facade.update(slug, { name: 'Taken' }), code('not_found'), slug);
    assert.throws(() => facade.setRole(slug, 'code', null), code('not_found'), slug);
  }
  assert.equal(dbApi.getProjectRow('x')?.name, 'X');
});

test('Alice reads X but may not change it, and Y does not exist for her; Bob manages both', () => {
  const asAlice = asRequest(alice);
  assert.equal(asAlice.get('x')?.slug, 'x');
  assert.doesNotThrow(() => asAlice.roles('x'));
  assert.throws(() => asAlice.update('x', { name: 'By Alice' }), code('forbidden'));
  assert.equal(asAlice.get('y'), undefined);
  assert.throws(() => asAlice.update('y', { name: 'By Alice' }), code('not_found'));

  const asBob = asRequest(bob);
  assert.equal(asBob.update('x', { name: 'X by Bob' }).project.name, 'X by Bob');
  assert.equal(asBob.update('y', { name: 'Y by Bob' }).project.name, 'Y by Bob');
});

test('through the plugin context, the account of the request bounds `ctx.projects`', async () => {
  const holder = new Context();
  let inner!: Context;
  await holder.plugin({ name: 'plugin-holder', apply(ctx: Context) { inner = ctx; } });
  const res = readManifest({ timon: { id: 'acme-projects', apiVersion: PLUGIN_API_VERSION, permissions: ['projects:manage'] } });
  assert.equal(res.ok, true);
  if (!res.ok) throw new Error('unreachable');
  const plugin = createPluginContext(inner, { manifest: res.manifest, version: '1.0.0' }, daemonHost(holder));
  const identity = (account: Account) => ({
    viewer: viewerOf(account),
    user: { id: account.id, email: account.email, name: account.name, is_superadmin: false },
    ownerUserId: account.id,
  });
  try {
    const seen = async (account: Account) => slugsOf(await runPluginRequest(identity(account), () => plugin.projects.list()));
    assert.deepEqual(await seen(alice), ['x']);
    assert.deepEqual(await seen(chloe), []);
    assert.equal(await runPluginRequest(identity(chloe), () => plugin.projects.get('x')), undefined);
    await assert.rejects(runPluginRequest(identity(chloe), () => plugin.projects.roles('y')), code('not_found'));
  } finally {
    holder.fiber.dispose();
  }
});
