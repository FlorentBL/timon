/**
 * Messages between agents bounded by project sharing (TODO #1368): a message
 * names its two agents and carries their work. Once the install is
 * members-only, one from or to an agent of a project the viewer may not see is
 * left out of every read, for an `agent_messages:read:all` reader as for its
 * own owner after a removal. A message between agents of no project keeps the
 * owner rule.
 */
import '../test-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

await import('../../tests/helpers/paid-license.js');
const { createTestAccount, grantTestPermissions } = await import('../../tests/helpers/accounts.js');
const { dbApi, setMissionProjectResolver } = await import('../db.js');
const { createProject } = await import('../projects.js');
const { registerProjectMembershipSource } = await import('./project-access.js');
type DbViewer = import('../db.js').DbViewer;

const alice = createTestAccount(dbApi, { email: 'msg-alice@test.local', name: 'Alice', passwordHash: 'unused' });
const bob = createTestAccount(dbApi, { email: 'msg-bob@test.local', name: 'Bob', passwordHash: 'unused' });
const dave = createTestAccount(dbApi, { email: 'msg-dave@test.local', name: 'Dave', passwordHash: 'unused' });
grantTestPermissions(dbApi, dave.id, ['agent_messages:read:all']);

createProject('x', { name: 'X' });
createProject('y', { name: 'Y' });
dbApi.setProjectOwner('y', bob.id);
setMissionProjectResolver((taskProject, _cwd, agent) =>
  taskProject?.trim() || (agent.startsWith('x.') ? 'x' : agent.startsWith('y.') ? 'y' : null));

dbApi.createMission('msg-m-bob', 'hub', 'bob hub', undefined, bob.id);
dbApi.createMission('msg-m-alice', 'x.lead', 'alice x', undefined, alice.id);
function send(fromMission: string, from: string, to: string, owner: string, text: string): string {
  return dbApi.enqueueMessage({ id: `msg-${from}-${to}-${owner.slice(0, 6)}`, fromMission, fromAgent: from, toAgent: to, payload: text, ownerUserId: owner }).id;
}
const M = {
  bobToY: send('msg-m-bob', 'hub', 'y.coder', bob.id, 'secret y plan'),
  bobToX: send('msg-m-bob', 'hub', 'x.coder', bob.id, 'x plan'),
  aliceX: send('msg-m-alice', 'x.lead', 'x.coder', alice.id, 'x review'),
  bobHub: send('msg-m-bob', 'hub', 'helper', bob.id, 'no project'),
};
const ALL = Object.values(M).sort();

const viewers: Record<string, DbViewer> = {
  bob: { id: bob.id, isSuperadmin: false },
  dave: { id: dave.id, isSuperadmin: false, permissions: ['agent_messages:read:all'] },
};

function messagesOf(who: string): string[] {
  const viewer = viewers[who];
  const listed = dbApi.listAllInbox({ viewer, limit: 100 }).map((m) => m.id).sort();
  assert.deepEqual(ALL.filter((id) => dbApi.getMessage(id, viewer)), listed, `${who}: the single read differs`);
  const byRecipient = ['y.coder', 'x.coder', 'helper'].flatMap((to) => dbApi.listInbox(to, { viewer, limit: 100 })).map((m) => m.id).sort();
  assert.deepEqual(byRecipient, listed, `${who}: the per-agent inbox differs`);
  return listed;
}

const memberships: Record<string, { project: string; role: 'reader' | 'contributor' | 'manager' }[]> = {
  [bob.id]: [{ project: 'x', role: 'contributor' }],
  [dave.id]: [{ project: 'x', role: 'reader' }],
};
let handle: ReturnType<typeof registerProjectMembershipSource>;

test('before the install goes members-only, as before', () => {
  assert.deepEqual(messagesOf('dave'), ALL);
});

test('agent_messages:read:all is bounded: Dave reads X\'s and the unattached, never Y\'s', () => {
  handle = registerProjectMembershipSource('acme-team', (userId) => memberships[userId] ?? []);
  assert.deepEqual(messagesOf('dave'), [M.aliceX, M.bobHub, M.bobToX].sort());
  assert.equal(dbApi.pickMessage(M.bobToY, viewers.dave), null, 'nor can he pick it');
  assert.equal(dbApi.listMessagesForMission('msg-m-bob', 100, viewers.dave).some((m) => m.id === M.bobToY), false);
});

test('removed from X, Bob loses his messages to X\'s agents; Y\'s and the unattached stay', () => {
  memberships[bob.id] = [];
  handle.invalidate(bob.id);
  assert.deepEqual(messagesOf('bob'), [M.bobHub, M.bobToY].sort());
});
