import '../../test-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';

const { db, dbApi } = await import('../../db.js');
await import('../../../tests/helpers/claude-provider.js');
const { agentDir } = await import('../../paths.js');
const { registerRoutes } = await import('./routes.js');
const { agentsInMission, dayStarts, projectsActivityResponseSchema } = await import('./activity.js');
const { listAgents } = await import('../../agent.js');

function agent(name: string, project: string | null): void {
  mkdirSync(agentDir(name), { recursive: true });
  writeFileSync(join(agentDir(name), 'config.json'), JSON.stringify({ cwd: process.env.TIMON_HOME, ...(project ? { project } : {}) }));
}

/** `who` is the account the stand-in auth puts on the request; none = anonymous. */
async function get(who: string | null): Promise<{ status: number; body: unknown }> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const id = req.header('x-test-who');
    if (id) req.auth = { kind: 'api-token', user: null, isSuperadmin: false, actorId: id, permissions: [] };
    next();
  });
  registerRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const port = (server.address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/projects/activity`, { headers: who ? { 'x-test-who': who } : {} });
    return { status: res.status, body: await res.json() };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('an anonymous request is refused', async () => {
  const res = await get(null);
  assert.equal(res.status, 401);
  assert.equal((res.body as { in_mission?: unknown }).in_mission, undefined);
});

test('agents in a mission per project, and missions per day per workspace, scoped to the caller', async () => {
  dbApi.upsertProject('alpha', { workspace: 'Studio' });
  dbApi.upsertProject('beta', { workspace: 'Studio' });
  dbApi.upsertProject('gamma', {});
  agent('alpha.coder', 'alpha');
  agent('alpha.reviewer', 'alpha');
  agent('beta.coder', 'beta');
  agent('gamma.coder', 'gamma');
  agent('studio.lead', null);
  dbApi.insertWorkspace({ slug: 'empty', name: 'Empty', color: null, lead_agent: null });
  // Read once so the tag becomes a pole, then give it its lead.
  const { listWorkspaceRecords } = await import('../../workspaces.js');
  listWorkspaceRecords();
  dbApi.updateWorkspace('studio', { lead_agent: 'studio.lead' });

  const starts = dayStarts(Date.now());
  const at = (id: string, startedAt: number, status = 'running') =>
    db.prepare('UPDATE missions SET started_at = ?, status = ?, ended_at = ? WHERE id = ?')
      .run(startedAt, status, status === 'running' ? null : startedAt + 1000, id);

  dbApi.createMission('m-alpha-1', 'alpha.coder', 'x', undefined, 'ada');
  dbApi.createMission('m-alpha-2', 'alpha.coder', 'x', undefined, 'ada');
  dbApi.createMission('m-alpha-3', 'alpha.reviewer', 'x', undefined, 'ada');
  dbApi.createMission('m-beta-done', 'beta.coder', 'x', undefined, 'ada');
  dbApi.createMission('m-lead-old', 'studio.lead', 'x', undefined, 'ada');
  dbApi.createMission('m-too-old', 'beta.coder', 'x', undefined, 'ada');
  dbApi.createMission('m-gamma-eve', 'gamma.coder', 'x', undefined, 'eve');
  at('m-beta-done', starts[6]! + 60_000, 'completed');
  at('m-lead-old', starts[0]! + 60_000, 'completed');
  at('m-too-old', starts[0]! - 60_000, 'completed');

  const ada = await get('ada');
  assert.equal(ada.status, 200, JSON.stringify(ada.body));
  const body = projectsActivityResponseSchema.parse(ada.body);
  // No process holds these missions: each one sits between two turns.
  assert.deepEqual(body.in_mission, {}, 'a running mission whose turn is over is not at work');
  // With a turn active, running only, deduplicated, without another account's.
  const inTurn = new Set(['m-alpha-1', 'm-alpha-3', 'm-beta-done', 'm-gamma-eve']);
  assert.deepEqual(
    agentsInMission(listAgents(), { id: 'ada', isSuperadmin: false }, Date.now(), (id) => inTurn.has(id)),
    { alpha: ['alpha.coder', 'alpha.reviewer'] },
  );
  assert.deepEqual(
    agentsInMission(listAgents(), { id: 'ada', isSuperadmin: false }, Date.now(), (id) => id === 'm-alpha-2'),
    { alpha: ['alpha.coder'] },
    'the agent counts through whichever of its missions is in a turn',
  );
  assert.equal(body.days.length, 7);
  assert.match(body.days[6]!, /^\d{4}-\d{2}-\d{2}$/);
  // Today: three running alpha missions and the finished beta one; the lead's
  // mission six days ago counts for its workspace; the one before the window does not.
  assert.deepEqual(body.workspaces.studio?.missions_per_day, [1, 0, 0, 0, 0, 0, 4]);
  assert.deepEqual(body.workspaces.empty?.missions_per_day, [0, 0, 0, 0, 0, 0, 0]);

  const eve = projectsActivityResponseSchema.parse((await get('eve')).body);
  assert.deepEqual(eve.in_mission, {});
  assert.deepEqual(
    agentsInMission(listAgents(), { id: 'eve', isSuperadmin: false }, Date.now(), (id) => inTurn.has(id)),
    { gamma: ['gamma.coder'] },
  );
  assert.deepEqual(eve.workspaces.studio?.missions_per_day, [0, 0, 0, 0, 0, 0, 0]);
});

test('day starts are seven local midnights, today last', () => {
  const now = new Date(2026, 2, 29, 15, 30).getTime();
  const starts = dayStarts(now);
  assert.equal(starts.length, 7);
  assert.deepEqual(starts.map((s) => new Date(s).getHours()), [0, 0, 0, 0, 0, 0, 0]);
  assert.equal(new Date(starts[6]!).getDate(), 29);
  assert.equal(new Date(starts[0]!).getDate(), 23);
});
