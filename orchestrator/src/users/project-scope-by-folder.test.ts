/**
 * An agent attached to its project by its folder alone (no `project` in its
 * config: a project outside the `…/projects/<slug>` layout, macOS
 * `~/Documents/<name>`). The scoped reads resolve its project inside an SQL
 * function, where the connection is busy: reading the registry there failed
 * every scoped board and mission read of a member. The registry is now read
 * before the query; these reads answer, and still keep Y out of Alice's view.
 */
import '../test-home.js';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

await import('../../tests/helpers/paid-license.js');
const { createTestAccount } = await import('../../tests/helpers/accounts.js');
const { dbApi } = await import('../db.js');
const { AGENTS_DIR } = await import('../paths.js');
const { createProject } = await import('../projects.js');
const { registerProjectMembershipSource } = await import('./project-access.js');
await import('./agent-access.js');
const { installTaskProjectResolver } = await import('../plugins-bundled/kanban/project-fence.js');
installTaskProjectResolver();

const alice = createTestAccount(dbApi, { email: 'folder-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'folder-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const yRoot = realpathSync.native(mkdtempSync(join(tmpdir(), 'timon-scope-folder-y-')));
createProject('x', { name: 'X' });
createProject('y', { name: 'Y', cwd: yRoot });
mkdirSync(join(AGENTS_DIR, 'y.coder'), { recursive: true });
writeFileSync(join(AGENTS_DIR, 'y.coder', 'config.json'), JSON.stringify({ cwd: yRoot }));

dbApi.createTask('t-folder-y', 'card of y', 'y.coder', { ownerUserId: alice.id, project: null });
dbApi.createMission('m-folder-y', 'y.coder', 'work on y', undefined, alice.id);

registerProjectMembershipSource('acme-team', (userId) => (
  userId === alice.id ? [{ project: 'x', role: 'contributor' }] : userId === bob.id ? [{ project: 'y', role: 'contributor' }] : []
));
const asAlice = { id: alice.id, isSuperadmin: false };
const asBob = { id: bob.id, isSuperadmin: false, permissions: ['missions:read:all'] };

test('a member\'s board answers, without Y\'s card placed by its agent\'s folder', () => {
  assert.deepEqual(dbApi.listTasks(undefined, asAlice).map((t) => t.id), []);
  assert.deepEqual(dbApi.listTasks(undefined, asBob).map((t) => t.id), ['t-folder-y'], 'Y\'s members share it');
});

test('a member\'s mission list answers, bounded the same way', () => {
  assert.deepEqual(dbApi.listMissions(50, undefined, undefined, asAlice).map((m) => m.id), []);
  assert.equal(dbApi.getMission('m-folder-y', asAlice), undefined);
  assert.deepEqual(dbApi.listMissions(50, undefined, undefined, asBob).map((m) => m.id), ['m-folder-y']);
});
