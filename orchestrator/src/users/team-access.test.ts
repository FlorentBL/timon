/**
 * The team boundary on the routes an agent's mission reads through (TODO #1330):
 * identity docs, memory files, learnings, skills, rules, search, overview and
 * skill attachments. A mission whose agent is in the red team reaches the red
 * team, its pilot and the agent it reports to; an agent of the blue team answers
 * it the 404 of a missing one, never a 200.
 *
 * Agents belong to no account, so the team is the one boundary a mission has;
 * the account side (project sharing) is `sharing-gate.test.ts`.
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
const { putSkillAttachment } = await import('../skill-attachments.js');
const { createTeamGate } = await import('./team-access.js');
const { registerRoutes: registerAgentRoutes } = await import('../plugins-bundled/agents/routes.js');
const { registerRoutes: registerMemoryRoutes } = await import('../plugins-bundled/memory/routes.js');

const alice = createTestAccount(dbApi, { email: 'team-alice@test.local', name: 'Alice', passwordHash: 'unused' });
grantTestPermissions(dbApi, alice.id, ['agents:read', 'agents:manage']);

const red = dbApi.createTeam(`tm-${randomUUID()}`, 'Red');
const blue = dbApi.createTeam(`tm-${randomUUID()}`, 'Blue');

function seedAgent(name: string, config: Record<string, unknown>): void {
  mkdirSync(join(AGENTS_DIR, name), { recursive: true });
  writeFileSync(join(AGENTS_DIR, name, 'config.json'), JSON.stringify(config));
}
seedAgent('_main', {});
seedAgent('bot.red-a', { team: red.id });
seedAgent('bot.red-b', { team: red.id });
seedAgent('bot.blue', { team: blue.id });
seedAgent('bot.free', {});
writeFileSync(join(AGENTS_DIR, 'bot.blue', 'SOUL.md'), 'the blue team secret soul');
writeFileSync(join(AGENTS_DIR, 'bot.red-b', 'SOUL.md'), 'the red sibling soul');
writeFileSync(join(AGENTS_DIR, '_main', 'SOUL.md'), 'the pilot soul');
writeFileSync(join(AGENTS_DIR, 'bot.red-a', 'SOUL.md'), 'the caller soul');

dbApi.insertRule({ scope: 'agent', agent: 'bot.blue', kind: 'pitfall', text: 'bluerulemarker never ship on friday' });
dbApi.insertRule({ scope: 'agent', agent: 'bot.red-b', kind: 'pitfall', text: 'redrulemarker keep it short' });
dbApi.insertRule({ scope: 'global', kind: 'preference', text: 'globalrulemarker be kind' });
dbApi.insertLearning({ agent: 'bot.blue', kind: 'pitfall', text: 'bluelearningmarker', hash: 'h-blue' });
dbApi.insertLearning({ agent: 'bot.red-b', kind: 'fact', text: 'redlearningmarker', hash: 'h-red' });
putSkillAttachment({ skill: 'blue-only-skill', scope: 'agent', target: 'bot.blue', mode: 'catalogue', exclude: false });
putSkillAttachment({ skill: 'red-only-skill', scope: 'agent', target: 'bot.red-b', mode: 'catalogue', exclude: false });

/** A mission of `agent`, launched by `pilot` when given. */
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

const auths: Record<string, () => RequestAuth> = {
  operator: () => ({ kind: 'daemon-token', user: null, isSuperadmin: true }),
  person: () => ({ kind: 'session', user: alice, isSuperadmin: false }),
  'red-mission': () => ({ kind: 'api-token', user: alice, isSuperadmin: false, permissions: ['agents:read', 'agents:manage'], missionId: missions.red }),
  'free-mission': () => ({ kind: 'api-token', user: alice, isSuperadmin: false, permissions: ['agents:read', 'agents:manage'], missionId: missions.free }),
};

type Reply = { status: number; json: Record<string, unknown>; text: string };

async function withServer(fn: (call: (method: string, path: string, who: string) => Promise<Reply>) => Promise<void>): Promise<void> {
  const app = express();
  app.use((req, _res, next) => { req.auth = auths[req.header('x-test-who') ?? '']?.(); next(); });
  app.use(createTeamGate());
  app.use(express.json());
  registerAgentRoutes(app);
  registerMemoryRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as AddressInfo).port;
  try {
    await fn(async (method, path, who) => {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'x-test-who': who } });
      const text = await res.text();
      let json: Record<string, unknown> = {};
      try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* a text route */ }
      return { status: res.status, json, text };
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** Every route a tool of the MCP server reads an agent through. */
const agentReads = (name: string): string[] => [
  `/api/agents/${name}`,
  `/api/agents/${name}/docs`,
  `/api/agents/${name}/docs/SOUL.md?format=json`,
  `/api/agents/${name}/memory`,
  `/api/agents/${name}/learnings`,
  `/api/agents/${name}/skills`,
  `/api/agents/${name}/skill-reads`,
];

test('a mission of the red team gets a 404, not a 200, on every read of a blue agent', async () => {
  await withServer(async (call) => {
    for (const path of agentReads('bot.blue')) {
      const r = await call('GET', path, 'red-mission');
      assert.equal(r.status, 404, path);
      assert.equal(r.json.code, 'agent_not_found', path);
      assert.doesNotMatch(r.text, /blue team secret/, path);
    }
  });
});

test('the 404 of a blue agent is the one of an agent that does not exist', async () => {
  await withServer(async (call) => {
    const hidden = await call('GET', '/api/agents/bot.blue/docs/SOUL.md?format=json', 'red-mission');
    const missing = await call('GET', '/api/agents/bot.nobody/docs/SOUL.md?format=json', 'red-mission');
    assert.equal(hidden.status, 404);
    assert.equal(missing.status, 404);
    assert.equal(hidden.json.code, missing.json.code);
  });
});

test('writes on a blue agent are refused the same way', async () => {
  await withServer(async (call) => {
    for (const [method, path] of [['PUT', '/api/agents/bot.blue/docs/SOUL.md'], ['DELETE', '/api/agents/bot.blue/docs/SOUL.md'], ['PATCH', '/api/agents/bot.blue/config']] as const) {
      assert.equal((await call(method, path, 'red-mission')).status, 404, `${method} ${path}`);
    }
  });
});

test('its own team, its pilot and itself stay readable', async () => {
  await withServer(async (call) => {
    for (const name of ['bot.red-b', 'bot.red-a', '_main']) {
      for (const path of agentReads(name)) {
        assert.equal((await call('GET', path, 'red-mission')).status, 200, path);
      }
    }
    assert.match((await call('GET', '/api/agents/bot.red-b/docs/SOUL.md?format=json', 'red-mission')).text, /red sibling soul/);
  });
});

test('an agent in no team, a person and the operator keep their reach', async () => {
  await withServer(async (call) => {
    for (const who of ['free-mission', 'person', 'operator']) {
      for (const path of agentReads('bot.blue')) {
        assert.equal((await call('GET', path, who)).status, 200, `${who} ${path}`);
      }
    }
  });
});

test('rules, search, learnings and overview of a mission leave out the blue team', async () => {
  await withServer(async (call) => {
    const rules = await call('GET', '/api/memory/rules', 'red-mission');
    const texts = (rules.json.rules as { text: string }[]).map((r) => r.text).join('|');
    assert.match(texts, /redrulemarker/);
    assert.match(texts, /globalrulemarker/);
    assert.doesNotMatch(texts, /bluerulemarker/);

    const blueHits = await call('GET', '/api/memory/search?q=bluerulemarker', 'red-mission');
    assert.equal(blueHits.json.count, 0);
    assert.equal((await call('GET', '/api/memory/search?q=bluelearningmarker', 'red-mission')).json.count, 0);
    assert.equal((await call('GET', '/api/memory/search?q=redrulemarker', 'red-mission')).json.count, 1);
    // What a person sees is not narrowed.
    assert.equal((await call('GET', '/api/memory/search?q=bluerulemarker', 'person')).json.count, 1);
  });
});

test('the curator journal and its passes summed up leave out the blue team', async () => {
  dbApi.logMemoryAudit({ runId: 'blue-pass', project: null, agent: 'bot.blue', action: 'new', ruleId: null, candidateText: 'blueauditmarker', rationale: null });
  dbApi.logMemoryAudit({ runId: 'red-pass', project: null, agent: 'bot.red-b', action: 'new', ruleId: null, candidateText: 'redauditmarker', rationale: null });
  await withServer(async (call) => {
    const lines = (await call('GET', '/api/memory/audit', 'red-mission')).json.audit as { run_id: string }[];
    assert.deepEqual(lines.map((l) => l.run_id), ['red-pass']);
    const runs = (await call('GET', '/api/memory/audit?view=runs', 'red-mission')).json.runs as { runId: string }[];
    assert.deepEqual(runs.map((r) => r.runId), ['red-pass']);
    // What a person sees is not narrowed.
    const all = (await call('GET', '/api/memory/audit?view=runs', 'person')).json.runs as { runId: string }[];
    assert.deepEqual(all.map((r) => r.runId).sort(), ['blue-pass', 'red-pass']);
  });
});

test('the counters of the overview count what the mission may list', async () => {
  await withServer(async (call) => {
    const all = (await call('GET', '/api/memory/overview', 'operator')).json.counts as { rules: number; facts: number; pitfalls: number };
    const red = (await call('GET', '/api/memory/overview', 'red-mission')).json.counts as { rules: number; facts: number; pitfalls: number };
    assert.equal(all.rules - red.rules, 1, 'the blue rule is not counted');
    assert.equal(all.facts - red.facts, 1, 'the blue learning is not counted');
    assert.equal(all.pitfalls - red.pitfalls, 1);
    const free = (await call('GET', '/api/memory/overview', 'free-mission')).json.counts as { rules: number };
    assert.equal(free.rules, all.rules);
  });
});

test('a blue rule cannot be deleted by a red mission, and stays', async () => {
  await withServer(async (call) => {
    const blueRule = dbApi.listRules({ agent: 'bot.blue' })[0]!;
    assert.equal((await call('DELETE', `/api/memory/rules/${blueRule.id}`, 'red-mission')).status, 404);
    assert.ok(dbApi.getRule(blueRule.id));
  });
});

test('skill attachments of a mission leave out the agents of another team', async () => {
  await withServer(async (call) => {
    const list = await call('GET', '/api/skill-attachments', 'red-mission');
    const skills = (list.json.attachments as { skill: string }[]).map((a) => a.skill);
    assert.ok(skills.includes('red-only-skill'));
    assert.ok(!skills.includes('blue-only-skill'));
    const person = await call('GET', '/api/skill-attachments', 'person');
    assert.ok((person.json.attachments as { skill: string }[]).some((a) => a.skill === 'blue-only-skill'));
  });
});
