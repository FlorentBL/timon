/**
 * `GET /api/missions/:id/tool-rules`: which tools of the `timon` MCP server a mission may use, read from the
 * rules its calls are judged on. The server's on-demand catalogue (`bin/mcp-toolset.mjs`) lists and opens only
 * these. An anonymous request and another mission's token are refused.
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
const { mcpToolDenied } = await import('../../approval-rules.js');

const OWNER = 'user-tool-rules';
const AGENT = 'rules.coder';
const MISSION = 'mission-tool-rules';
const OTHER = 'mission-tool-rules-other';
mkdirSync(agentDir(AGENT), { recursive: true });
writeFileSync(agentConfig(AGENT), JSON.stringify({
  allowed_tools: ['mcp__timon__kanban_add', 'mcp__timon__mission_spawn', 'mcp__timon__*', 'mcp__grepai__*', 'Bash(git:*)'],
  disallowed_tools: ['mcp__timon__mission_spawn', 'mcp__timon__agent_delete', 'mcp__other__kanban_list'],
}));
dbApi.createMission(MISSION, AGENT, 'code', undefined, OWNER);
dbApi.createMission(OTHER, AGENT, 'code', undefined, OWNER);

type Auth = Record<string, unknown> | null;

async function get(auth: Auth, id = MISSION): Promise<{ status: number; json: Record<string, unknown> }> {
  const app = express();
  app.use((req, _res, next) => {
    if (auth) req.auth = auth as never;
    next();
  });
  missionRoutes.registerRoutes(app);
  const server = app.listen(0);
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/missions/${id}/tool-rules`);
    return { status: r.status, json: (await r.json()) as Record<string, unknown> };
  } finally { server.close(); }
}

const missionToken = (missionId: string): Auth => ({
  kind: 'api-token', user: null, isSuperadmin: false, actorId: OWNER, permissions: ['missions:read'], missionId,
});

test('an anonymous request is refused', async () => {
  const r = await get(null);
  assert.equal(r.status, 401);
  assert.equal(r.json.granted, undefined);
});

test('a mission token reads its own mission only, even one of the same owner', async () => {
  const r = await get(missionToken(OTHER));
  assert.equal(r.status, 403);
  assert.equal(r.json.code, 'mission_scope');
});

test('a refusal wins over a grant, a wildcard grant opens nothing up front, other servers do not count', async () => {
  const r = await get(missionToken(MISSION));
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.granted, ['kanban_add']);
  assert.deepEqual(new Set(r.json.denied as string[]), new Set(['agent_delete', 'mission_spawn']));
});

test('the CLI\'s daemon token reads any mission', async () => {
  const r = await get({ kind: 'daemon-token', user: null, isSuperadmin: true });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.granted, ['kanban_add']);
});

test('a refusal of the whole server or of every MCP tool covers every tool of it', () => {
  for (const rule of ['mcp__timon', 'mcp__timon__*', 'mcp__*']) assert.equal(mcpToolDenied([rule], 'timon', 'kanban_get'), true, rule);
  for (const rule of ['mcp__timonx__*', 'mcp__timon__kanban_getx', 'Bash(*)', 'kanban_get']) {
    assert.equal(mcpToolDenied([rule], 'timon', 'kanban_get'), false, rule);
  }
});
