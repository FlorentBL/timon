/**
 * Project sharing applied to agents, on the acceptance scenario of the Pro
 * audit: Alice and Bob work on X, Bob alone on Y, Chloe outside the team.
 *
 * An agent of a project is seen by whoever sees the project; an agent attached
 * to nothing stays visible; the operator, a superadmin and an install that
 * never went members-only see every agent.
 */
import '../test-home.js';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { DbViewer } from '../db.js';

await import('../../tests/helpers/paid-license.js');
const { createTestAccount } = await import('../../tests/helpers/accounts.js');
const { dbApi } = await import('../db.js');
const { AGENTS_DIR } = await import('../paths.js');
const { registerProjectMembershipSource } = await import('./project-access.js');
const { agentProjectAccess, agentRegisteredProject, agentVisibility, agentVisibleTo, filterVisibleAgents, foldersOutOfReach, placeVisibility } = await import('./agent-access.js');

const root = createTestAccount(dbApi, { email: 'agents-root@test.local', name: 'Root', passwordHash: 'unused', isSuperadmin: true });
const alice = createTestAccount(dbApi, { email: 'agents-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'agents-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const chloe = createTestAccount(dbApi, { email: 'agents-chloe@test.local', name: 'Chloe', passwordHash: 'unused' });

const folder = (name: string) => realpathSync.native(mkdtempSync(join(tmpdir(), `timon-agent-access-${name}-`)));
const xRoot = folder('x');
const yRoot = folder('y');
dbApi.upsertProject('x', { cwd: xRoot });
dbApi.upsertProject('y', { cwd: yRoot });
dbApi.setProjectOwner('y', bob.id);

function seedAgent(name: string, config: Record<string, unknown>): void {
  mkdirSync(join(AGENTS_DIR, name), { recursive: true });
  writeFileSync(join(AGENTS_DIR, name, 'config.json'), JSON.stringify(config));
}
seedAgent('x.coder', { project: 'x', cwd: xRoot });
seedAgent('y.coder', { project: 'y', cwd: yRoot });
// No `project` in its config: Y's only by the folder it works in.
seedAgent('y.helper', { cwd: join(yRoot, 'packages', 'web') });
// A project name that is no registered project, and no project folder.
seedAgent('stray', { project: 'gone', cwd: folder('stray') });
seedAgent('hub', {});

const session = (account: { id: string }): DbViewer => ({ id: account.id, isSuperadmin: false, permissions: dbApi.listPermissionsForUser(account.id) });
const operator: DbViewer = { id: 'daemon-token', isSuperadmin: true, permissions: [] };
const everyAgent = [
  { name: 'x.coder', project: 'x', cwd: xRoot },
  { name: 'y.coder', project: 'y', cwd: yRoot },
  { name: 'y.helper', project: null, cwd: join(yRoot, 'packages', 'web') },
  { name: 'stray', project: 'gone', cwd: '/elsewhere' },
  { name: 'hub', project: null, cwd: null },
];
const names = (viewer: DbViewer | null) => filterVisibleAgents(viewer, everyAgent).map((a) => a.name);

test('an agent belongs to the registered project its config names, else to the one holding its folder', () => {
  assert.equal(agentRegisteredProject({ project: 'X', cwd: null }), 'x', 'a slug is matched whatever its case');
  assert.equal(agentRegisteredProject({ project: null, cwd: join(yRoot, 'src') }), 'y');
  assert.equal(agentRegisteredProject({ project: 'gone', cwd: join(yRoot, 'src') }), 'y', 'an unknown name falls back on the folder');
  assert.equal(agentRegisteredProject({ project: 'gone', cwd: '/elsewhere' }), null);
  assert.equal(agentRegisteredProject({}), null);
});

test('before any source, every account sees every agent and nothing is filtered', () => {
  assert.equal(agentVisibility(session(chloe)), null);
  assert.deepEqual(names(session(chloe)), everyAgent.map((a) => a.name));
  assert.equal(agentProjectAccess(session(chloe), 'y.coder'), null);
  assert.equal(agentVisibleTo(session(chloe), 'y.coder'), true);
});

test('with a source, each account sees the agents of its projects and the unattached ones', () => {
  registerProjectMembershipSource('acme-team', (userId) => (
    userId === alice.id ? [{ project: 'x', role: 'contributor' }]
      : userId === bob.id ? [{ project: 'x', role: 'reader' }]
        : []
  ));
  assert.deepEqual(names(session(alice)), ['x.coder', 'stray', 'hub']);
  assert.deepEqual(names(session(bob)), ['x.coder', 'y.coder', 'y.helper', 'stray', 'hub']);
  assert.deepEqual(names(session(chloe)), ['stray', 'hub']);
  // A mission Alice launched reaches what she reaches, no more.
  assert.deepEqual(names({ id: alice.id, isSuperadmin: false, permissions: ['agents:read'] }), ['x.coder', 'stray', 'hub']);
});

test('the operator, a superadmin and an internal read see every agent', () => {
  for (const viewer of [operator, session(root), null]) {
    assert.equal(agentVisibility(viewer), null);
    assert.deepEqual(names(viewer), everyAgent.map((a) => a.name));
  }
});

test('one agent by name: hidden outside its project, its role read from the project', () => {
  assert.equal(agentVisibleTo(session(chloe), 'y.coder'), false);
  assert.equal(agentVisibleTo(session(chloe), 'Y.Coder'), false, 'another case names the same agent');
  assert.equal(agentVisibleTo(session(chloe), 'y.helper'), false, 'Y by its folder');
  assert.equal(agentVisibleTo(session(alice), 'y.coder'), false);
  assert.equal(agentVisibleTo(session(alice), 'x.coder'), true);
  assert.equal(agentVisibleTo(session(chloe), 'hub'), true, 'an unattached agent is no project\'s');
  assert.equal(agentVisibleTo(session(chloe), 'stray'), true);
  assert.equal(agentVisibleTo(session(chloe), 'nobody'), true, 'an unknown agent is the route\'s to answer');
  assert.equal(agentVisibleTo(session(chloe), '../x'), true, 'not a name: the route refuses it');
  assert.deepEqual(agentProjectAccess(session(bob), 'x.coder')?.access.role, 'reader');
  assert.deepEqual(agentProjectAccess(session(bob), 'y.coder')?.access.via, 'owner');
  assert.equal(agentProjectAccess(session(alice), 'y.coder')?.access.role, null);
  assert.equal(agentProjectAccess(session(alice), 'hub'), null);
});

test('a folder overlapping a project the account may not edit is out of its reach', () => {
  // Inside Y, around Y, or Y itself: Alice would reach Y's files.
  for (const path of [yRoot, join(yRoot, 'src'), join(yRoot, '..')]) {
    assert.ok(foldersOutOfReach(session(alice), path, 'edit').includes('y'), path);
  }
  assert.deepEqual(foldersOutOfReach(session(alice), join(xRoot, 'app'), 'edit'), [], 'her own project');
  assert.deepEqual(foldersOutOfReach(session(alice), folder('free'), 'edit'), [], 'a folder of no project');
  // Bob reads X: he may not write in it; he owns Y.
  assert.deepEqual(foldersOutOfReach(session(bob), join(xRoot, 'app'), 'edit'), ['x']);
  assert.deepEqual(foldersOutOfReach(session(bob), join(xRoot, 'app'), 'view'), []);
  assert.deepEqual(foldersOutOfReach(session(bob), yRoot, 'edit'), []);
  assert.deepEqual(foldersOutOfReach(session(alice), 'relative/y', 'edit'), [], 'a relative path is the route\'s to refuse');
  for (const viewer of [operator, session(root), null]) assert.deepEqual(foldersOutOfReach(viewer, yRoot, 'edit'), []);
});

test('a row about a project or an agent is seen only with that project', () => {
  const alicesView = placeVisibility(session(alice))!;
  assert.ok(alicesView, 'members-only: a test, not null');
  assert.equal(alicesView({ project: 'x' }), true);
  assert.equal(alicesView({ project: 'X' }), true, 'a slug in another case');
  assert.equal(alicesView({ project: 'y' }), false);
  assert.equal(alicesView({ project: 'gone' }), false, 'a slug no longer registered may be one she never reached');
  assert.equal(alicesView({ agent: 'y.coder' }), false);
  assert.equal(alicesView({ agent: 'y.helper' }), false, 'Y by its folder');
  assert.equal(alicesView({ agent: 'x.coder' }), true);
  assert.equal(alicesView({ agent: 'hub' }), true);
  assert.equal(alicesView({}), true, 'a global row');
  assert.equal(alicesView({ project: null, agent: null }), true);
  assert.equal(placeVisibility(session(bob))!({ agent: 'y.coder' }), true);
  for (const viewer of [operator, session(root), null]) assert.equal(placeVisibility(viewer), null);
});
