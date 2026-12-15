/**
 * A plugin's spawn and fork under project sharing (TODO #1368): starting work
 * on an agent needs `launch` on its project, like the HTTP spawn. Alice is a
 * contributor of X, Dave a reader of X, nobody but Bob is on Y.
 *
 * Checked before the spawn policy and before any mission is created: a
 * refusal leaves nothing behind, and an agent of a project the caller may not
 * see answers like an unknown one.
 */
import '../test-home.js';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

await import('../../tests/helpers/paid-license.js');
const { createTestAccount } = await import('../../tests/helpers/accounts.js');
const { dbApi } = await import('../db.js');
const { AGENTS_DIR } = await import('../paths.js');
const { createProject } = await import('../projects.js');
const { registerProjectMembershipSource } = await import('../users/project-access.js');
const { PLUGIN_OWNER_PREFIX } = await import('../users/api-tokens.js');
const { PluginMissionError, assertMayLaunchOn, missionControlFor } = await import('./missions-facade.js');
type DbViewer = import('../db.js').DbViewer;

const alice = createTestAccount(dbApi, { email: 'mls-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'mls-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const dave = createTestAccount(dbApi, { email: 'mls-dave@test.local', name: 'Dave', passwordHash: 'unused' });

createProject('x', { name: 'X' });
createProject('y', { name: 'Y' });
dbApi.setProjectOwner('y', bob.id);
function seedAgent(name: string, config: Record<string, unknown>): void {
  mkdirSync(join(AGENTS_DIR, name), { recursive: true });
  writeFileSync(join(AGENTS_DIR, name, 'config.json'), JSON.stringify(config));
}
seedAgent('x.dev', { project: 'x' });
seedAgent('y.dev', { project: 'y' });
seedAgent('hub', {});

const SPAWN = ['missions:spawn', 'missions:control'];
const viewers: Record<string, DbViewer> = {
  alice: { id: alice.id, isSuperadmin: false, permissions: SPAWN },
  dave: { id: dave.id, isSuperadmin: false, permissions: SPAWN },
};
dbApi.createMission('m-alice-x', 'x.dev', 'alice works on x', undefined, alice.id);
dbApi.createMission('m-dave-x', 'x.dev', 'dave reads x', undefined, dave.id);

function refusal(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (err) {
    assert.ok(err instanceof PluginMissionError, `unexpected error ${String(err)}`);
    return err.code;
  }
}
async function forkRefusal(who: string, source: string, to: string): Promise<string | null> {
  const control = missionControlFor({ pluginId: 'acme', viewer: viewers[who] ?? null, transcript: false });
  try {
    await control.fork(source, { to, message: 'go on' });
    return null;
  } catch (err) {
    assert.ok(err instanceof PluginMissionError, `unexpected error ${String(err)}`);
    return err.code;
  }
}

test('before the install goes members-only, every agent may be launched', () => {
  for (const agent of ['x.dev', 'y.dev', 'hub']) {
    assert.equal(refusal(() => assertMayLaunchOn(agent, viewers.dave ?? null)), null, agent);
  }
});

test('members-only: launch needs `launch` on the agent\'s project, hidden ones answer like unknown', async () => {
  const handle = registerProjectMembershipSource('acme-team', (userId) => (
    userId === alice.id ? [{ project: 'x', role: 'contributor' }]
      : userId === dave.id ? [{ project: 'x', role: 'reader' }]
        : []
  ));
  try {
    assert.equal(refusal(() => assertMayLaunchOn('x.dev', viewers.alice ?? null)), null);
    assert.equal(refusal(() => assertMayLaunchOn('hub', viewers.alice ?? null)), null, 'an unattached agent stays open');
    assert.equal(refusal(() => assertMayLaunchOn('y.dev', viewers.alice ?? null)), 'not_found');
    assert.equal(refusal(() => assertMayLaunchOn('x.dev', viewers.dave ?? null)), 'forbidden', 'a reader does not launch');
    // A job acts as the plugin: the spawn policy bounds it, not a membership.
    const job: DbViewer = { id: `${PLUGIN_OWNER_PREFIX}acme`, isSuperadmin: false, permissions: [] };
    assert.equal(refusal(() => assertMayLaunchOn('y.dev', job)), null);

    // The fork refuses before the spawn policy and before any mission exists.
    const before = dbApi.listMissions(100).length;
    assert.equal(await forkRefusal('alice', 'm-alice-x', 'y.dev'), 'not_found');
    assert.equal(await forkRefusal('dave', 'm-dave-x', 'x.dev'), 'forbidden');
    assert.equal(dbApi.listMissions(100).length, before, 'a refused fork leaves no mission behind');
  } finally {
    handle.release();
  }
});
