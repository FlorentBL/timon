/**
 * `GET/PUT /api/missions/:id/mcp-toolset`: the tools the `timon` MCP server listed for a mission served its core
 * toolset, kept so that the next server process of the same mission lists them again in the same order
 * (`mcp-toolset-store.ts`). An anonymous request is refused; a mission neither reads nor writes another's list;
 * only the mission's own token writes; the names are checked against the catalogue and the agent's red list.
 */
import '../../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import express from 'express';

const missionRoutes = await import('./routes.js');
const { dbApi } = await import('../../db.js');
const { agentConfig, agentDir } = await import('../../paths.js');
const { MAX_TOOLSET_NAMES } = await import('../../mcp-toolset-store.js');
const { MISSION_REFERENCES } = await import('../../mission-purge.js');

const OWNER = 'user-mcp-toolset';
const AGENT = 'toolset.coder';
const MISSION = 'mission-mcp-toolset';
const OTHER = 'mission-mcp-toolset-other';
mkdirSync(agentDir(AGENT), { recursive: true });
writeFileSync(agentConfig(AGENT), JSON.stringify({ disallowed_tools: ['mcp__timon__agent_delete'] }));
dbApi.createMission(MISSION, AGENT, 'code', undefined, OWNER);
dbApi.createMission(OTHER, AGENT, 'code', undefined, OWNER);

type Auth = Record<string, unknown> | null;
type Answer = { status: number; json: Record<string, unknown> };

async function request(auth: Auth, method: 'GET' | 'PUT', id: string, body?: unknown): Promise<Answer> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (auth) req.auth = auth as never;
    next();
  });
  missionRoutes.registerRoutes(app);
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/missions/${id}/mcp-toolset`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  } finally { server.close(); }
}

const missionToken = (missionId: string): Auth => ({
  kind: 'api-token', user: null, isSuperadmin: false, actorId: OWNER, permissions: ['missions:read'], missionId,
});
const daemonToken: Auth = { kind: 'daemon-token', user: null, isSuperadmin: true };

test('an anonymous request is refused, to read and to write', async () => {
  const read = await request(null, 'GET', MISSION);
  assert.equal(read.status, 401);
  assert.equal(read.json.names, undefined);
  const write = await request(null, 'PUT', MISSION, { names: ['kanban_add'] });
  assert.equal(write.status, 401);
  assert.equal(dbApi.getMissionMcpToolset(MISSION), null, 'nothing stored');
});

test('a new mission has no list: its server starts from the core', async () => {
  const r = await request(missionToken(MISSION), 'GET', MISSION);
  assert.equal(r.status, 200);
  assert.equal(r.json.names, null);
});

test('the mission writes its list and reads it back in the same order', async () => {
  const names = ['kanban_get', 'notify', 'mission_spawn', 'kanban_add'];
  const put = await request(missionToken(MISSION), 'PUT', MISSION, { names });
  assert.equal(put.status, 200, JSON.stringify(put.json));
  const r = await request(missionToken(MISSION), 'GET', MISSION);
  assert.deepEqual(r.json.names, names);
  const grown = [...names, 'workflow_run'];
  assert.equal((await request(missionToken(MISSION), 'PUT', MISSION, { names: grown })).status, 200);
  assert.deepEqual((await request(missionToken(MISSION), 'GET', MISSION)).json.names, grown);
});

test('a mission neither reads nor writes another mission\'s list, even one of the same owner', async () => {
  const read = await request(missionToken(OTHER), 'GET', MISSION);
  assert.equal(read.status, 403);
  assert.equal(read.json.code, 'mission_scope');
  assert.equal(read.json.names, undefined);
  const write = await request(missionToken(OTHER), 'PUT', MISSION, { names: ['kanban_add'] });
  assert.equal(write.status, 403);
  assert.notDeepEqual(dbApi.getMissionMcpToolset(MISSION), ['kanban_add']);
  assert.equal(dbApi.getMissionMcpToolset(OTHER), null, 'the other mission keeps starting from the core');
});

test('only the mission\'s own token writes: neither the daemon token nor a person\'s session', async () => {
  const before = dbApi.getMissionMcpToolset(MISSION);
  assert.equal((await request(daemonToken, 'PUT', MISSION, { names: ['kanban_add'] })).status, 403);
  const session: Auth = { kind: 'session', user: { id: OWNER, is_superadmin: 0 }, isSuperadmin: false };
  assert.equal((await request(session, 'PUT', MISSION, { names: ['kanban_add'] })).status, 403);
  assert.deepEqual(dbApi.getMissionMcpToolset(MISSION), before);
  const read = await request(daemonToken, 'GET', MISSION);
  assert.equal(read.status, 200, 'the CLI reads it, to diagnose');
  assert.deepEqual(read.json.names, before);
});

test('the body is validated: shape, bound, catalogue, duplicates, the agent\'s red list', async () => {
  const before = dbApi.getMissionMcpToolset(MISSION);
  const refused = async (body: unknown, code: string) => {
    const r = await request(missionToken(MISSION), 'PUT', MISSION, body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.json.code, code, JSON.stringify(body));
  };
  await refused({}, 'invalid_toolset');
  await refused({ names: 'kanban_add' }, 'invalid_toolset');
  await refused({ names: [42] }, 'invalid_toolset');
  await refused({ names: ['../etc/passwd'] }, 'invalid_toolset');
  await refused({ names: ['kanban_add'], extra: true }, 'invalid_toolset');
  await refused({ names: Array.from({ length: MAX_TOOLSET_NAMES + 1 }, (_, i) => `tool_${i}`) }, 'invalid_toolset');
  await refused({ names: ['kanban_add', 'no_such_tool'] }, 'unknown_tool');
  await refused({ names: ['tool_get'] }, 'unknown_tool');
  await refused({ names: ['kanban_add', 'kanban_add'] }, 'duplicate_tool');
  await refused({ names: ['kanban_add', 'agent_delete'] }, 'tool_denied');
  assert.deepEqual(dbApi.getMissionMcpToolset(MISSION), before, 'a refused write changes nothing');
});

test('an unknown mission answers 404 to its own token', async () => {
  const r = await request(missionToken('mission-gone'), 'GET', 'mission-gone');
  assert.equal(r.status, 404);
});

test('the list goes with the mission when it is deleted for good', () => {
  assert.ok(MISSION_REFERENCES.some((ref) => ref.table === 'mission_mcp_toolset' && ref.fate === 'delete'));
});
