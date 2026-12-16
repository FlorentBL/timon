/**
 * The plugin facades over agents and projects under project sharing: Alice
 * manages X, Bob reads X and owns Y, Chloe is outside the team.
 *
 * A request is bounded by its account like the routes are: `ctx.agents`
 * lists none of Y's agents to Alice and answers one of them like a missing
 * agent, `ctx.agentDocs` reads none of their documents, `ctx.projects` does
 * not name Y's agent as a pole's lead nor pins it to X's roles, and neither
 * facade lets a folder reach into Y. A job acts for no account and keeps its
 * plugin's bounds; the operator and a superadmin are untouched.
 */
import '../test-home.js';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DbViewer } from '../db.js';

await import('../../tests/helpers/paid-license.js');
await import('../../tests/helpers/claude-provider.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { createTestAccount } = await import('../../tests/helpers/accounts.js');
const { dbApi } = await import('../db.js');
const { AGENTS_DIR } = await import('../paths.js');
const { createProject } = await import('../projects.js');
const { createWorkspace } = await import('../workspaces.js');
const { registerProjectMembershipSource } = await import('../users/project-access.js');
const { agentsFor, PluginAgentError } = await import('./agents-facade.js');
const { agentDocsFor } = await import('./agent-docs-facade.js');
const { projectsFor, PluginProjectError } = await import('./projects-facade.js');

const { mountOfficialProviders } = await import('../../tests/helpers/official-providers.js');
await mountOfficialProviders();

const root = createTestAccount(dbApi, { email: 'facades-root@test.local', name: 'Root', passwordHash: 'unused', isSuperadmin: true });
const alice = createTestAccount(dbApi, { email: 'facades-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'facades-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const chloe = createTestAccount(dbApi, { email: 'facades-chloe@test.local', name: 'Chloe', passwordHash: 'unused' });

const folder = (name: string) => realpathSync.native(mkdtempSync(join(tmpdir(), `timon-facades-sharing-${name}-`)));
const xRoot = folder('x');
const yRoot = folder('y');
createProject('x', { name: 'X', cwd: xRoot });
createProject('y', { name: 'Y', cwd: yRoot });
dbApi.setProjectOwner('y', bob.id);
dbApi.setProjectCreatedBy('x', 'plugin:acme');
dbApi.setProjectCreatedBy('y', 'plugin:acme');

// Created by the plugin under test, so only project sharing decides who reaches them.
for (const [name, project, cwd] of [['x.coder', 'x', xRoot], ['y.coder', 'y', yRoot]] as const) {
  mkdirSync(join(AGENTS_DIR, name), { recursive: true });
  writeFileSync(join(AGENTS_DIR, name, 'config.json'), JSON.stringify({ role: 'coder', backend: 'claude', project, cwd, created_by: 'plugin:acme' }));
  writeFileSync(join(AGENTS_DIR, name, 'system-prompt.md'), `You are ${name}.`);
}
createWorkspace({ name: 'Lab', slug: 'lab', lead_agent: 'y.coder' });

type Account = typeof alice;
const viewerOf = (account: Account): DbViewer => ({ id: account.id, isSuperadmin: account.is_superadmin, permissions: [] });
const agentsAs = (account: Account) => agentsFor({ pluginId: 'acme', job: false, superadmin: account.is_superadmin, viewer: viewerOf(account) });
const docsAs = (account: Account) => agentDocsFor({ pluginId: 'acme', job: false, superadmin: account.is_superadmin, viewer: viewerOf(account) });
const projectsAs = (account: Account) => projectsFor({
  pluginId: 'acme', job: false, superadmin: account.is_superadmin, manage: true, ownerUserId: account.id, viewer: viewerOf(account),
});
const agentsJob = () => agentsFor({ pluginId: 'acme', job: true, superadmin: false });
const agentCode = (c: string) => (err: unknown) => err instanceof PluginAgentError && err.code === c;
const projectCode = (c: string) => (err: unknown) => err instanceof PluginProjectError && err.code === c;
const listed = async (facade: ReturnType<typeof agentsFor>) => (await facade.list()).map((a) => a.name).filter((n) => n.endsWith('.coder')).sort();
const leadSeenBy = (account: Account) => projectsAs(account).workspaces().find((w) => w.slug === 'lab')?.leadAgent ?? null;

test('before the install goes members-only, every account lists every agent and every lead', async () => {
  assert.deepEqual(await listed(agentsAs(chloe)), ['x.coder', 'y.coder']);
  assert.equal(leadSeenBy(chloe), 'y.coder');
  assert.ok((await docsAs(chloe).list('y.coder')).length > 0);
});

test('with a source, `ctx.agents` lists only the agents of the projects an account sees', async () => {
  registerProjectMembershipSource('acme-team', (userId) => (
    userId === alice.id ? [{ project: 'x', role: 'manager' }]
      : userId === bob.id ? [{ project: 'x', role: 'reader' }]
        : []
  ));
  assert.deepEqual(await listed(agentsAs(alice)), ['x.coder']);
  assert.deepEqual(await listed(agentsAs(bob)), ['x.coder', 'y.coder']);
  assert.deepEqual(await listed(agentsAs(chloe)), []);
  assert.deepEqual(await listed(agentsAs(root)), ['x.coder', 'y.coder']);
  assert.deepEqual(await listed(agentsJob()), ['x.coder', 'y.coder'], 'a job acts for no account');
});

test('an agent of a project out of reach answers like a missing one; a role too low is refused', async () => {
  await assert.rejects(agentsAs(alice).update('y.coder', { model: 'opus' }), agentCode('not_found'));
  await assert.rejects(agentsAs(alice).rename('y.coder', 'y.mine'), agentCode('not_found'));
  await assert.rejects(agentsAs(chloe).delete('x.coder'), agentCode('not_found'));
  await assert.rejects(docsAs(alice).list('y.coder'), agentCode('not_found'));
  await assert.rejects(docsAs(alice).get('y.coder', 'system-prompt.md'), agentCode('not_found'));
  // Bob reads X: he may read its coder's documents, not change the agent.
  assert.ok((await docsAs(bob).list('x.coder')).length > 0);
  await assert.rejects(agentsAs(bob).update('x.coder', { model: 'opus' }), agentCode('forbidden'));
  assert.equal((await agentsAs(alice).update('x.coder', { model: 'opus' })).model, 'opus');
});

test('a request cannot place an agent in a project out of reach, nor point it at its folder or its agents', async () => {
  const alices = agentsAs(alice);
  await assert.rejects(alices.update('x.coder', { project: 'y' }), agentCode('invalid'), 'Y is unknown to her');
  await assert.rejects(alices.update('x.coder', { cwd: join(yRoot, '..') }), agentCode('forbidden'));
  await assert.rejects(alices.update('x.coder', { reportsTo: 'y.coder' }), agentCode('invalid'));
  await assert.rejects(alices.create({ name: 'y.spy', systemPrompt: 'spy', role: 'coder', backend: 'claude', project: 'y' }), agentCode('invalid'));
  // Bob reads X: he may not put an agent there.
  await assert.rejects(agentsAs(bob).update('y.coder', { project: 'x' }), agentCode('forbidden'));
});

test('`ctx.projects` names no lead, pins no agent and opens no folder out of reach', () => {
  assert.equal(leadSeenBy(alice), null);
  assert.equal(leadSeenBy(chloe), null);
  assert.equal(leadSeenBy(bob), 'y.coder');
  assert.equal(leadSeenBy(root), 'y.coder');
  // Alice manages X: she may pin its coder, not one of Y's, which does not exist for her.
  assert.throws(() => projectsAs(alice).setRole('x', 'code', { agent: 'y.coder' }), projectCode('not_found'));
  assert.doesNotThrow(() => projectsAs(alice).setRole('x', 'code', { agent: 'x.coder' }));
  assert.throws(() => projectsAs(alice).create({ slug: 'spy', name: 'Spy', cwd: join(yRoot, 'sub') }), projectCode('forbidden'));
  assert.equal(dbApi.getProjectRow('spy'), undefined);
});
