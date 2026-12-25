/**
 * The team boundary on the writes (issue #660): an agent a teamed mission
 * creates joins its team, and no route lets that mission move an agent into or
 * out of a team.
 */
import '../test-home.js';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import express from 'express';
import type { RequestAuth } from './identity.js';

await import('../../tests/helpers/paid-license.js');
await import('../../tests/helpers/claude-provider.js');
const { createTestAccount, grantTestPermissions } = await import('../../tests/helpers/accounts.js');
const { dbApi } = await import('../db.js');
const { AGENTS_DIR } = await import('../paths.js');
const { loadConfig } = await import('../agent-config.js');
const { createTeamGate } = await import('./team-access.js');
const { registerRoutes } = await import('../plugins-bundled/agents/routes.js');
// @ts-expect-error plain ESM module without types
const { handlers, pickAgentConfig } = await import('../../bin/mcp-tools-agents.mjs');

const alice = createTestAccount(dbApi, { email: 'team-write@test.local', name: 'Alice', passwordHash: 'unused' });
grantTestPermissions(dbApi, alice.id, ['agents:read', 'agents:manage']);

const red = dbApi.createTeam(`tm-${randomUUID()}`, 'Red', { ownerUserId: alice.id });
const blue = dbApi.createTeam(`tm-${randomUUID()}`, 'Blue', { ownerUserId: alice.id });

function seedAgent(name: string, config: Record<string, unknown>): void {
  mkdirSync(join(AGENTS_DIR, name), { recursive: true });
  writeFileSync(join(AGENTS_DIR, name, 'config.json'), JSON.stringify(config));
  writeFileSync(join(AGENTS_DIR, name, 'system-prompt.md'), `prompt of ${name}\n`);
}
seedAgent('_main', {});
seedAgent('bot.red-a', { team: red.id });
seedAgent('bot.red-b', { team: red.id });
seedAgent('bot.blue', { team: blue.id });
seedAgent('bot.free', {});

function mission(agent: string, pilot?: { id: string; agent: string }): string {
  const id = randomUUID();
  dbApi.createMission(id, agent, 'test mission');
  if (pilot) dbApi.setMissionLineage(id, { parentMissionId: pilot.id, parentAgent: pilot.agent });
  return id;
}
const pilotMission = mission('_main');
const missions = {
  red: mission('bot.red-a', { id: pilotMission, agent: '_main' }),
  free: mission('bot.free'),
};

const token = (missionId: string): RequestAuth => ({
  kind: 'api-token', user: alice, isSuperadmin: false, permissions: ['agents:read', 'agents:manage'], missionId,
});
const auths: Record<string, () => RequestAuth> = {
  person: () => ({ kind: 'session', user: alice, isSuperadmin: false }),
  'red-mission': () => token(missions.red),
  'free-mission': () => token(missions.free),
};

type Reply = { status: number; json: Record<string, unknown> };
type Call = (method: string, path: string, who: string, body?: unknown) => Promise<Reply>;

async function withServer(fn: (call: Call) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.auth = auths[String(req.headers['x-test-who'])]!();
    next();
  });
  app.use(createTeamGate());
  registerRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as AddressInfo).port;
  try {
    await fn(async (method, path, who, body) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: { 'x-test-who': who, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, json: await res.json() as Record<string, unknown> };
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const create = (call: Call, who: string, name: string, config?: Record<string, unknown>): Promise<Reply> =>
  call('POST', '/api/agents', who, { name, system_prompt: 'You work.\n', ...(config ? { config } : {}) });
const teamOf = (name: string): string | null => loadConfig(name).team ?? null;
const listed = async (call: Call, who: string): Promise<string[]> =>
  ((await call('GET', '/api/agents', who)).json.agents as { name: string }[]).map((a) => a.name);

test('an agent a teamed mission creates joins its team and is listed to it', async () => {
  await withServer(async (call) => {
    assert.equal((await create(call, 'red-mission', 'bot.child')).status, 200);
    assert.equal(teamOf('bot.child'), red.id);
    assert.ok((await listed(call, 'red-mission')).includes('bot.child'));
    assert.equal((await create(call, 'red-mission', 'bot.explicit', { team: red.id })).status, 200);
    assert.equal(teamOf('bot.explicit'), red.id);
  });
});

test('a teamed mission creates no agent outside its team', async () => {
  await withServer(async (call) => {
    for (const [name, team] of [['bot.to-blue', blue.id], ['bot.to-none', null], ['bot.to-empty', '']] as const) {
      assert.equal((await create(call, 'red-mission', name, { team })).status, 403, name);
      assert.equal((await call('GET', `/api/agents/${name}`, 'person')).status, 404, name);
    }
  });
});

test('a teamed mission moves no agent, by any route that writes a team', async () => {
  await withServer(async (call) => {
    const writes: [string, string, unknown][] = [
      ['PATCH', '/api/agents/bot.red-b/config', { team: blue.id }],
      ['PATCH', '/api/agents/bot.red-b/config', { team: null }],
      ['PATCH', '/api/agents/_main/config', { team: red.id }],
      ['POST', '/api/agents', { name: 'bot.red-b', system_prompt: 'x', config: { team: null } }],
      ['POST', `/api/teams/${blue.id}/members`, { agent: 'bot.red-b' }],
      ['DELETE', `/api/teams/${red.id}/members/bot.red-b`, undefined],
      ['DELETE', `/api/teams/${blue.id}/members/bot.red-b`, undefined],
      ['DELETE', `/api/teams/${red.id}`, undefined],
    ];
    for (const [method, path, body] of writes) {
      assert.equal((await call(method, path, 'red-mission', body)).status, 403, `${method} ${path} ${JSON.stringify(body)}`);
    }
    assert.equal(teamOf('bot.red-b'), red.id);
    assert.equal(teamOf('_main'), null);
    // Writing the team an agent already has moves nothing.
    assert.equal((await call('PATCH', '/api/agents/bot.red-b/config', 'red-mission', { team: red.id })).status, 200);
  });
});

test('a teamed mission neither overwrites nor pulls in an agent it cannot reach', async () => {
  await withServer(async (call) => {
    for (const name of ['bot.blue', 'bot.free']) {
      assert.equal((await create(call, 'red-mission', name)).status, 409, name);
      assert.equal((await call('POST', `/api/teams/${red.id}/members`, 'red-mission', { agent: name })).status, 404, name);
      assert.equal((await call('DELETE', `/api/teams/${blue.id}/members/${name}`, 'red-mission')).status, 404, name);
    }
    assert.equal((await call('DELETE', `/api/teams/${blue.id}`, 'red-mission')).status, 404);
    assert.equal(teamOf('bot.blue'), blue.id);
    assert.equal(teamOf('bot.free'), null);
  });
});

test('a mission in no team and a person set any team, as before', async () => {
  await withServer(async (call) => {
    assert.equal((await create(call, 'free-mission', 'bot.by-free')).status, 200);
    assert.equal(teamOf('bot.by-free'), null);
    for (const who of ['free-mission', 'person']) {
      assert.equal((await create(call, who, `bot.blue-by-${who}`, { team: blue.id })).status, 200, who);
      assert.equal(teamOf(`bot.blue-by-${who}`), blue.id, who);
      assert.equal((await call('PATCH', `/api/agents/bot.blue-by-${who}/config`, who, { team: null })).status, 200, who);
      assert.equal(teamOf(`bot.blue-by-${who}`), null, who);
    }
  });
});

test('the MCP agent tools carry the team, null included', async () => {
  assert.deepEqual(pickAgentConfig({ team: null }), { team: null });
  const sent: unknown[] = [];
  await handlers.agent_update({ name: 'a', team: 'tm-1' }, {
    call: async (method: string, path: string, body?: unknown) => { sent.push([method, path, body]); return {}; },
  });
  assert.deepEqual(sent.at(-1), ['PATCH', '/api/agents/a/config', { team: 'tm-1' }]);
});
