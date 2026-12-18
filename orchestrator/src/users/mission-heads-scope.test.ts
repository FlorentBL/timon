/**
 * `listMissionHeads` picks the rows a rail shows first; `listMissions` is the
 * rule it must repeat. For every viewer, filter and page it must name the same
 * missions in the same order, with the same latest activity, and the whole
 * rows read by id afterwards must never carry a mission the viewer cannot read.
 */
import '../test-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';

await import('../../tests/helpers/paid-license.js');
const { createTestAccount, grantTestPermissions } = await import('../../tests/helpers/accounts.js');
const { db, dbApi, setMissionProjectResolver } = await import('../db.js');
const { createProject } = await import('../projects.js');
const { registerProjectMembershipSource } = await import('./project-access.js');
const { missionRowsInOrder } = await import('../plugins-bundled/missions/routes.js');
type DbViewer = import('../db.js').DbViewer;

const alex = createTestAccount(dbApi, { email: 'mh-alex@test.local', name: 'Alex', passwordHash: 'unused' });
const sable = createTestAccount(dbApi, { email: 'mh-sable@test.local', name: 'Sable', passwordHash: 'unused' });
const indigo = createTestAccount(dbApi, { email: 'mh-indigo@test.local', name: 'Indigo', passwordHash: 'unused' });
grantTestPermissions(dbApi, indigo.id, ['missions:read:all']);
const admin = createTestAccount(dbApi, { email: 'mh-prune@test.local', name: 'Prune', passwordHash: 'unused', isSuperadmin: true });

createProject('x', { name: 'X' });
createProject('y', { name: 'Y' });
dbApi.setProjectOwner('y', sable.id);
setMissionProjectResolver((taskProject, _cwd, agent) =>
  taskProject?.trim() || (agent === 'x.dev' ? 'x' : agent === 'y.dev' ? 'y' : null));

const owners = [alex.id, sable.id];
const agents = ['x.dev', 'y.dev', 'helper'];
const ids: string[] = [];
for (let i = 0; i < 36; i += 1) {
  const id = `mh-${String(i).padStart(2, '0')}`;
  ids.push(id);
  dbApi.createMission(id, agents[i % 3]!, `brief ${i}`, undefined, owners[i % 2]!);
  // Ties on purpose: three rows share each start.
  db.prepare(`UPDATE missions SET started_at = ? WHERE id = ?`).run(1_000_000 + Math.floor(i / 3) * 1000, id);
  if (i % 4 === 0) dbApi.insertEvent(id, 'assistant', { text: 'spoke' });
  if (i % 5 === 0) db.prepare(`UPDATE mission_stats SET ready = 0 WHERE mission_id = ?`).run(id);
}
dbApi.createTask('mh-task-y', 'card', 'helper', { ownerUserId: sable.id, project: 'y' });
dbApi.setMissionLineage('mh-02', { taskId: 'mh-task-y' });
registerProjectMembershipSource('mh-team', (userId) =>
  userId === indigo.id ? [{ project: 'x', role: 'reader' as const }]
    : userId === alex.id || userId === sable.id ? [{ project: 'x', role: 'contributor' as const }] : []);

const viewers: Record<string, DbViewer | null> = {
  none: null,
  alex: { id: alex.id, isSuperadmin: false },
  sable: { id: sable.id, isSuperadmin: false },
  indigo: { id: indigo.id, isSuperadmin: false, permissions: ['missions:read:all'] },
  admin: { id: admin.id, isSuperadmin: true },
};

test('heads name the rows of the full list, same order, same activity, for every viewer and filter', () => {
  for (const [who, viewer] of Object.entries(viewers)) {
    for (const limit of [1, 5, 13, 100]) {
      for (const filter of [undefined, ['x.dev'], ['y.dev', 'helper'], []] as (string[] | undefined)[]) {
        const full = dbApi.listMissions(limit, filter, undefined, viewer);
        const heads = dbApi.listMissionHeads(limit, filter, undefined, viewer);
        const label = `${who} limit=${limit} agents=${JSON.stringify(filter)}`;
        assert.deepEqual(heads.map((h) => h.id), full.map((m) => m.id), label);
        assert.deepEqual(heads.map((h) => h.last_event_at), full.map((m) => m.last_event_at), label);
        assert.deepEqual(heads.map((h) => h.started_at), full.map((m) => m.started_at), label);
        // And the by-id read of those heads is the viewer's own read: nothing foreign rides along.
        const rows = missionRowsInOrder(heads, dbApi.listMissionRowsByIds(heads.map((h) => h.id), viewer));
        assert.deepEqual(rows, full, label);
      }
    }
  }
});

test('a cursor page and a status filter select the same rows in both reads', () => {
  for (const [who, viewer] of Object.entries(viewers)) {
    const first = dbApi.listMissions(7, undefined, undefined, viewer);
    const last = first.at(-1);
    if (!last) continue;
    const page = { before: { startedAt: last.started_at, id: last.id }, taskId: undefined };
    const full = dbApi.listMissions(7, undefined, undefined, viewer, undefined, page);
    const heads = dbApi.listMissionHeads(7, undefined, undefined, viewer, undefined, page);
    assert.deepEqual(heads.map((h) => h.id), full.map((m) => m.id), `${who} cursor`);
    assert.deepEqual(
      dbApi.listMissionHeads(50, undefined, 'running', viewer).map((h) => h.id),
      dbApi.listMissions(50, undefined, 'running', viewer).map((m) => m.id),
      `${who} status`,
    );
  }
});

test('a row deleted between the two reads is left out, not invented, and the order of the others holds', () => {
  const viewer = viewers.admin;
  const heads = dbApi.listMissionHeads(6, undefined, undefined, viewer);
  const gone = heads[2]!.id;
  db.prepare(`DELETE FROM missions WHERE id = ?`).run(gone);
  const rows = missionRowsInOrder(heads, dbApi.listMissionRowsByIds(heads.map((h) => h.id), viewer));
  assert.deepEqual(rows.map((r) => r.id), heads.map((h) => h.id).filter((id) => id !== gone));
});

test('a viewer who lost project access between the two reads gets nothing of it', () => {
  const viewer = viewers.indigo;
  const heads = dbApi.listMissionHeads(100, undefined, undefined, viewer);
  // The heads were read while Indigo could read X and the unattached; a mission of Y stays closed to them.
  const secret = ids.find((id) => dbApi.getMission(id, viewers.admin)?.agent_name === 'y.dev')!;
  const rows = dbApi.listMissionRowsByIds([...heads.map((h) => h.id), secret], viewer);
  assert.ok(!rows.some((r) => r.id === secret), 'a mission of Y is never read for Indigo');
});
