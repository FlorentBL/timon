/**
 * `GET /api/missions?first=N`: the rows of the page the chat rail shows on
 * top (latest activity first), flagged `partial`, so a screenful comes before
 * the whole page. The full read that follows must hold every row of the
 * partial one, in the same order, and the pins and ancestors it held back
 * come beside it. An anonymous request is refused.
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

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-mission-list-first-'));
await import('../../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { registerRoutes: registerMissionRoutes, missionsShownFirst } = await import('./routes.js');
const { db, dbApi } = await import('../../db.js');
const { SESSION_COOKIE } = await import('../../users/session.js');

const TOKEN = 'witness-daemon-token';

const app = express();
app.use(createDaemonAuthMiddleware({ token: TOKEN, required: true }));
app.use(express.json());
registerUserRoutes(app, { setupPolicy: 'free' });
registerMissionRoutes(app);

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address() as AddressInfo;
const base = `http://127.0.0.1:${port}`;
test.after(() => { server.close(); });

type Row = { id: string; started_at: number; last_event_at: number | null; pinned: boolean };
type ListBody = {
  missions: Row[];
  has_more: boolean;
  next_cursor: string | null;
  partial?: boolean;
  pinned_missions?: Row[];
  ancestors?: Row[];
};

async function call(path: string, opts: { cookie?: string; method?: string; body?: unknown } = {}): Promise<{ status: number; json: unknown }> {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = `${SESSION_COOKIE}=${encodeURIComponent(opts.cookie)}`;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  return { status: res.status, json: await res.json() };
}

async function list(path: string, cookie: string): Promise<ListBody> {
  const r = await call(path, { cookie });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json as ListBody;
}

/** The chat rail's own order (`refreshMissions`): latest activity first, stable. */
const railOrder = (rows: readonly Row[]) =>
  [...rows].sort((a, b) => (b.last_event_at ?? b.started_at) - (a.last_event_at ?? a.started_at)).map((m) => m.id);

const setup = await call('/api/auth/setup', {
  method: 'POST',
  body: { email: 'alex@example.com', name: 'Alex', password: 'alex-secret' },
});
assert.equal(setup.status, 201);
const alexId = (setup.json as { user: { id: string } }).user.id;
const login = await fetch(`${base}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email: 'alex@example.com', password: 'alex-secret' }),
});
const cookie = decodeURIComponent(new RegExp(`${SESSION_COOKIE}=([^;]+)`).exec(login.headers.getSetCookie().join(','))![1]!);

// Twelve missions of one agent, started one second apart; an older one
// spoke last, so the rail lists it first although the page holds it low.
const AGENT = 'sable.main';
const ids: string[] = [];
for (let i = 0; i < 12; i += 1) {
  const id = randomUUID();
  ids.push(id);
  dbApi.createMission(id, AGENT, `brief ${i}`, undefined, alexId);
  db.prepare(`UPDATE missions SET started_at = ? WHERE id = ?`).run(1_000_000 + i * 1000, id);
}
const revived = ids[4]!;
dbApi.insertEvent(revived, 'assistant', { text: 'back again' });
// A pin in the page but below the first rows, and a child whose parent is too.
const pinnedLow = ids[2]!;
dbApi.setMissionPinned(alexId, pinnedLow, true);
const parentLow = ids[3]!;
const child = randomUUID();
dbApi.createMission(child, AGENT, 'child', undefined, alexId);
db.prepare(`UPDATE missions SET started_at = ?, parent_mission_id = ? WHERE id = ?`).run(1_000_000 + 20_000, parentLow, child);

test('an anonymous request is refused', async () => {
  assert.equal((await call(`/api/missions?agent=${AGENT}&first=3`)).status, 401);
});

test('a bad `first` is a 400', async () => {
  for (const bad of ['0', '-1', 'x', '1001']) {
    assert.equal((await call(`/api/missions?agent=${AGENT}&first=${bad}`, { cookie })).status, 400, bad);
  }
});

test('`first` returns the top of the rail, flagged partial, and the full read holds it in the same order', async () => {
  const full = await list(`/api/missions?agent=${AGENT}&limit=10&ancestors=1&pinned=1`, cookie);
  const part = await list(`/api/missions?agent=${AGENT}&limit=10&ancestors=1&pinned=1&first=4`, cookie);
  assert.equal(part.partial, true);
  assert.equal(full.partial, undefined);
  assert.equal(part.missions.length, 4);
  // The page the cursor describes is the whole one, partial or not.
  assert.equal(part.has_more, full.has_more);
  assert.equal(part.next_cursor, full.next_cursor);
  // The partial rows are the rail's first rows of the full page: completing
  // the list only adds rows below them.
  assert.deepEqual(railOrder(part.missions), railOrder(full.missions).slice(0, 4));
  assert.equal(railOrder(part.missions)[0], revived, 'an older start that spoke last is on top');
  // No duplicate between the rows and what stands beside them.
  const shown = new Set(part.missions.map((m) => m.id));
  for (const m of [...(part.pinned_missions ?? []), ...(part.ancestors ?? [])]) assert.ok(!shown.has(m.id), m.id);
});

test('a pin and a parent held back by `first` come beside the partial rows', async () => {
  const part = await list(`/api/missions?agent=${AGENT}&limit=20&ancestors=1&pinned=1&first=2`, cookie);
  assert.ok(!part.missions.some((m) => m.id === pinnedLow));
  assert.deepEqual(part.pinned_missions?.map((m) => [m.id, m.pinned]), [[pinnedLow, true]]);
  assert.ok(part.missions.some((m) => m.id === child), 'the newest start is among the first rows');
  assert.ok(part.ancestors?.some((m) => m.id === parentLow), 'its parent heads it from the start');
  // The full page carries both itself.
  const full = await list(`/api/missions?agent=${AGENT}&limit=20&ancestors=1&pinned=1`, cookie);
  assert.deepEqual(full.pinned_missions, []);
  assert.ok(full.missions.some((m) => m.id === pinnedLow) && full.missions.some((m) => m.id === parentLow));
});

test('a `first` that covers the page changes nothing', async () => {
  const full = await list(`/api/missions?agent=${AGENT}&limit=5&pinned=1`, cookie);
  const same = await list(`/api/missions?agent=${AGENT}&limit=5&pinned=1&first=5`, cookie);
  assert.equal(same.partial, undefined);
  assert.deepEqual(same.missions.map((m) => m.id), full.missions.map((m) => m.id));
});

// A second agent with more rows than the rail shows: ties at the frontier of
// the first rows, missions whose stats are not backfilled yet, an old thread
// that spoke last, pending work, a span, a task.
const CROWD = 'cannelle.main';
const crowd: string[] = [];
for (let i = 0; i < 40; i += 1) {
  const id = randomUUID();
  crowd.push(id);
  dbApi.createMission(id, CROWD, `crowd ${i}`, undefined, alexId);
  // Rows 30 to 35 share one start: the sixth row of the rail falls among them.
  const at = i >= 30 && i <= 35 ? 5_000_000 + 30 * 1000 : 5_000_000 + i * 1000;
  db.prepare(`UPDATE missions SET started_at = ? WHERE id = ?`).run(at, id);
}
dbApi.insertEvent(crowd[3]!, 'assistant', { text: 'an old thread speaks again' });
dbApi.insertEvent(crowd[3]!, 'result', { result: 'done', model: 'model-a' });
dbApi.insertEvent(crowd[10]!, 'user', { text: 'a question' });
for (const id of [crowd[3]!, crowd[10]!, crowd[36]!]) {
  db.prepare(`UPDATE mission_stats SET ready = 0 WHERE mission_id = ?`).run(id);
}
db.prepare(`UPDATE missions SET status = 'completed', ended_at = ?, total_cost_usd = 0.25, tokens_in = 120, tokens_out = 40 WHERE id = ?`)
  .run(5_100_000, crowd[38]!);

test('the rows of a partial page are the full page rows, field for field', async () => {
  for (const first of [1, 5, 6, 8, 30]) {
    const full = await list(`/api/missions?agent=${CROWD}&limit=35&ancestors=1&pinned=1`, cookie);
    const part = await list(`/api/missions?agent=${CROWD}&limit=35&ancestors=1&pinned=1&first=${first}`, cookie);
    assert.equal(part.partial, true, `first=${first}`);
    assert.equal(part.has_more, full.has_more);
    assert.equal(part.next_cursor, full.next_cursor);
    const byId = new Map(full.missions.map((m) => [m.id, m]));
    // Same rows, same order (page order), every field equal: totals, badges, liveness.
    const expected = full.missions.filter((m) => part.missions.some((p) => p.id === m.id));
    assert.deepEqual(part.missions, expected, `first=${first}`);
    assert.deepEqual(railOrder(part.missions), railOrder(full.missions).slice(0, first), `first=${first}`);
    for (const m of part.missions) assert.ok(byId.has(m.id));
  }
});

test('a partial page reads full rows only for the rows it returns', async () => {
  const readers = ['listMissions', 'listMissionRowsByIds'] as const;
  const originals = readers.map((name) => dbApi[name]);
  let fullRows = 0;
  dbApi.listMissions = ((...args: Parameters<typeof dbApi.listMissions>) => {
    const out = originals[0]!(...(args as Parameters<typeof dbApi.listMissions>));
    fullRows += out.length;
    return out;
  }) as typeof dbApi.listMissions;
  dbApi.listMissionRowsByIds = ((...args: Parameters<typeof dbApi.listMissionRowsByIds>) => {
    const out = (originals[1] as typeof dbApi.listMissionRowsByIds)(...args);
    fullRows += out.length;
    return out;
  }) as typeof dbApi.listMissionRowsByIds;
  try {
    const part = await list(`/api/missions?agent=${CROWD}&limit=35&first=5`, cookie);
    assert.equal(part.missions.length, 5);
    assert.equal(fullRows, 5, 'the 31 candidates are picked on light columns');
    fullRows = 0;
    const full = await list(`/api/missions?agent=${CROWD}&limit=35`, cookie);
    assert.equal(full.missions.length, 35);
    assert.equal(fullRows, 36, 'a full read is unchanged');
  } finally {
    dbApi.listMissions = originals[0] as typeof dbApi.listMissions;
    dbApi.listMissionRowsByIds = originals[1] as typeof dbApi.listMissionRowsByIds;
  }
});

test('missionsShownFirst keeps page order among the rows it keeps, and ties in page order', () => {
  const rows = [
    { id: 'a', started_at: 50, last_event_at: null },
    { id: 'b', started_at: 40, last_event_at: 90 },
    { id: 'c', started_at: 30, last_event_at: 50 },
    { id: 'd', started_at: 20, last_event_at: null },
  ];
  assert.deepEqual(missionsShownFirst(rows, 2).map((r) => r.id), ['a', 'b']);
  assert.deepEqual(missionsShownFirst(rows, 3).map((r) => r.id), ['a', 'b', 'c'], 'c ties with a and comes after it');
  assert.deepEqual(missionsShownFirst(rows, 9).map((r) => r.id), ['a', 'b', 'c', 'd']);
});
