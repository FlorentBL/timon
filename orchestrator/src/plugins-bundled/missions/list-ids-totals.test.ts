/**
 * `GET /api/missions?ids=` answers for the named missions only (the task
 * queue), and `?totals=agent` gives the per-agent sums of the page with only
 * the rows the Agents canvas draws (running ones and their parents). Both must
 * give their reader what a full read gave it. An anonymous request is refused.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-mission-list-ids-'));
await import('../../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { registerRoutes: registerMissionRoutes, agentMissionTotals, missionsTheCanvasDraws } = await import('./routes.js');
const { db, dbApi } = await import('../../db.js');
const { SESSION_COOKIE } = await import('../../users/session.js');

const app = express();
app.use(createDaemonAuthMiddleware({ token: 'witness-daemon-token', required: true }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerMissionRoutes(app);
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => { server.close(); });

type Row = {
  id: string; agent_name: string; status: string; started_at: number; parent_mission_id: string | null;
  event_count: number | null; total_cost_usd: number | null; tokens_in: number | null; tokens_out: number | null;
  turn_active: boolean; liveness: string; title: string | null;
};
type ListBody = { missions: Row[]; has_more: boolean; next_cursor: string | null; agent_totals?: Record<string, unknown> };

async function call(path: string, opts: { cookie?: string; method?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = `${SESSION_COOKIE}=${encodeURIComponent(opts.cookie)}`;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, { method: opts.method ?? 'GET', headers, ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }) });
  return { status: res.status, json: await res.json() as unknown };
}
async function list(path: string): Promise<ListBody> {
  const r = await call(path, { cookie });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json as ListBody;
}

const setup = await call('/api/auth/setup', { method: 'POST', body: { email: 'alex@example.com', name: 'Alex', password: 'alex-secret' } });
assert.equal(setup.status, 201);
const alexId = (setup.json as { user: { id: string } }).user.id;
const login = await fetch(`${base}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'alex@example.com', password: 'alex-secret' }),
});
const cookie = decodeURIComponent(new RegExp(`${SESSION_COOKIE}=([^;]+)`).exec(login.headers.getSetCookie().join(','))![1]!);

// Two agents, nine missions, a few events and costs each; three finished
// missions out of four, and a running child whose parent is finished.
const AGENTS = ['sable.main', 'indigo.main'];
const ids: string[] = [];
for (let i = 0; i < 9; i += 1) {
  const id = randomUUID();
  ids.push(id);
  dbApi.createMission(id, AGENTS[i % 2]!, `brief ${i}`, undefined, alexId);
  db.prepare(`UPDATE missions SET started_at = ?, total_cost_usd = ?, tokens_in = ?, tokens_out = ? WHERE id = ?`)
    .run(1_000_000 + i * 1000, 0.01 * (i + 1), 100 * i, 10 * i, id);
  for (let e = 0; e < i % 3 + 1; e += 1) dbApi.insertEvent(id, 'assistant', { text: `step ${e}` });
  if (i % 4 !== 3) dbApi.finishMission(id, 'completed', 0);
}
const parent = ids[0]!;
const child = randomUUID();
dbApi.createMission(child, AGENTS[1]!, 'child', undefined, alexId);
db.prepare(`UPDATE missions SET started_at = ?, parent_mission_id = ? WHERE id = ?`).run(1_000_000 + 20_000, parent, child);

/** The Agents canvas's own sums over a full page (`refreshNodeStats`). */
function canvasSums(missions: readonly Row[]) {
  const out: Record<string, unknown> = {};
  for (const agent of new Set(missions.map((m) => m.agent_name))) {
    const mine = missions.filter((m) => m.agent_name === agent);
    out[agent] = {
      events: mine.reduce((s, m) => s + (m.event_count || 0), 0),
      cost: mine.reduce((s, m) => s + (m.total_cost_usd || 0), 0),
      tokens_in: mine.reduce((s, m) => s + (m.tokens_in || 0), 0),
      tokens_out: mine.reduce((s, m) => s + (m.tokens_out || 0), 0),
      last: { id: mine[0]!.id, status: mine[0]!.status },
    };
  }
  return out;
}

test('an anonymous request is refused', async () => {
  assert.equal((await call(`/api/missions?ids=${ids[0]}`)).status, 401);
  assert.equal((await call('/api/missions?totals=agent')).status, 401);
});

test('bad `ids` or `totals` are a 400', async () => {
  for (const bad of ['ids=', `ids=${'x'.repeat(129)}`, `ids=${Array.from({ length: 201 }, (_, i) => `m${i}`).join(',')}`, 'totals=project']) {
    assert.equal((await call(`/api/missions?${bad}`, { cookie })).status, 400, bad.slice(0, 40));
  }
});

test('`ids` answers for the named missions only, newest start first, as a full read shows them', async () => {
  const wanted = [ids[1]!, ids[6]!, child, 'no-such-mission'];
  const named = await list(`/api/missions?ids=${wanted.join(',')}`);
  assert.deepEqual(named.missions.map((m) => m.id), [child, ids[6]!, ids[1]!]);
  assert.equal(named.has_more, false);
  assert.equal(named.next_cursor, null);
  const full = await list('/api/missions?limit=200');
  for (const m of named.missions) {
    const same = full.missions.find((f) => f.id === m.id)!;
    assert.equal(m.turn_active, same.turn_active);
    assert.equal(m.liveness, same.liveness);
    assert.equal(m.status, same.status);
  }
});

test('`totals=agent` gives the sums of the same page, and only the rows the canvas draws', async () => {
  for (const limit of [200, 4]) {
    const full = await list(`/api/missions?limit=${limit}`);
    const totals = await list(`/api/missions?limit=${limit}&totals=agent`);
    assert.deepEqual(totals.agent_totals, canvasSums(full.missions), `limit ${limit}`);
    assert.equal(totals.has_more, full.has_more);
    assert.equal(totals.next_cursor, full.next_cursor);
    const drawn = new Set(totals.missions.map((m) => m.id));
    for (const m of full.missions) {
      if (m.status === 'running') assert.ok(drawn.has(m.id), `running ${m.id} is drawn`);
    }
    for (const m of totals.missions) assert.ok(m.status === 'running' || totals.missions.some((c) => c.parent_mission_id === m.id), m.id);
  }
  const whole = await list('/api/missions?limit=200&totals=agent');
  assert.ok(whole.missions.some((m) => m.id === parent), 'the finished parent of a running child comes with it');
  assert.equal((await list('/api/missions?limit=200')).agent_totals, undefined, 'a plain read carries no totals');
});

test('the helpers: sums in page order, the canvas rows with their parents', () => {
  const rows = [
    { id: 'c', agent_name: 'a', status: 'running', parent_mission_id: 'p', event_count: 2, total_cost_usd: 0.5, tokens_in: 3, tokens_out: null },
    { id: 'p', agent_name: 'b', status: 'completed', parent_mission_id: null, event_count: null, total_cost_usd: null, tokens_in: 1, tokens_out: 1 },
    { id: 'o', agent_name: 'a', status: 'failed', parent_mission_id: null, event_count: 1, total_cost_usd: 0.25, tokens_in: 0, tokens_out: 4 },
  ];
  assert.deepEqual(agentMissionTotals(rows), {
    a: { events: 3, cost: 0.75, tokens_in: 3, tokens_out: 4, last: { id: 'c', status: 'running' } },
    b: { events: 0, cost: 0, tokens_in: 1, tokens_out: 1, last: { id: 'p', status: 'completed' } },
  });
  assert.deepEqual(agentMissionTotals([]), {});
  assert.deepEqual(missionsTheCanvasDraws(rows, () => false).map((m) => m.id), ['c', 'p']);
  assert.deepEqual(missionsTheCanvasDraws(rows, (id) => id === 'o').map((m) => m.id), ['c', 'p', 'o'], 'a live process counts as running');
});

test('an agent named like an object key (`__proto__`, `constructor`) gets its own sums, and the prototype stays untouched', async () => {
  const keyRows = ['__proto__', 'constructor', '__proto__'].map((agent_name, i) => ({
    id: `k${i}`, agent_name, status: 'completed', event_count: i + 1, total_cost_usd: 0.5, tokens_in: 10, tokens_out: 1,
  }));
  const sums = agentMissionTotals(keyRows);
  assert.equal(Object.getPrototypeOf(sums), Object.prototype);
  assert.deepEqual(Object.keys(sums), ['__proto__', 'constructor']);
  assert.deepEqual(Object.getOwnPropertyDescriptor(sums, '__proto__')?.value, { events: 4, cost: 1, tokens_in: 20, tokens_out: 2, last: { id: 'k0', status: 'completed' } });
  assert.deepEqual(Object.getOwnPropertyDescriptor(sums, 'constructor')?.value, { events: 2, cost: 0.5, tokens_in: 10, tokens_out: 1, last: { id: 'k1', status: 'completed' } });
  assert.equal(({} as Record<string, unknown>).events, undefined, 'Object.prototype is not written');
  assert.equal(JSON.parse(JSON.stringify(sums)).__proto__.events, 4, 'the JSON carries the `__proto__` row');

  // Through the route: a mission of each, newest, on top of the other agents'.
  const keyIds = new Map<string, string>();
  for (const [i, agent] of ['__proto__', 'constructor'].entries()) {
    const id = randomUUID();
    keyIds.set(agent, id);
    dbApi.createMission(id, agent, `brief ${agent}`, undefined, alexId);
    db.prepare(`UPDATE missions SET started_at = ?, total_cost_usd = ?, tokens_in = ?, tokens_out = ? WHERE id = ?`)
      .run(2_000_000 + i * 1000, 0.5, 30, 3, id);
    dbApi.finishMission(id, 'completed', 0);
  }
  const full = await list('/api/missions?limit=200');
  const read = await list('/api/missions?limit=200&totals=agent');
  const byAgent = read.agent_totals!;
  for (const agent of ['__proto__', 'constructor']) {
    assert.ok(Object.prototype.hasOwnProperty.call(byAgent, agent), `own \`${agent}\` row`);
    const row = full.missions.find((m) => m.id === keyIds.get(agent))!;
    assert.deepEqual(Object.getOwnPropertyDescriptor(byAgent, agent)?.value, {
      events: row.event_count || 0, cost: 0.5, tokens_in: 30, tokens_out: 3, last: { id: keyIds.get(agent), status: 'completed' },
    }, agent);
  }
  assert.ok(Object.prototype.hasOwnProperty.call(byAgent, 'sable.main'), 'the other agents keep their rows');
  assert.equal(({} as Record<string, unknown>).cost, undefined, 'Object.prototype is not written');
});
