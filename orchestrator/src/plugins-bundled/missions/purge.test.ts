/**
 * TODO #252 — deleting a mission for good. `POST /api/missions/:id/purge` is
 * not `DELETE /api/missions/:id` (which stops a mission): it takes the
 * conversation, everything derived from it and its folders, in one
 * transaction, and lets what outlives it (tasks, children, learnings, audit
 * trails) go on without the link. Only a signed-in person purges, their own
 * missions unless they are a superadmin, and never a running one.
 */
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { postTestAccount } from '../../../tests/helpers/accounts.js';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-mission-purge-'));
// The CLIs' stores are looked for under the user's home: a throwaway one here.
const HOME = mkdtempSync(join(tmpdir(), 'timon-mission-purge-home-'));
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
await import('../../../tests/helpers/paid-license.js');
process.env.TIMON_RESOURCE_GUARD_ENABLED = '0';

const { createDaemonAuthMiddleware } = await import('../http/auth.js');
const { registerRoutes: registerUserRoutes } = await import('../users/routes.js');
const { registerRoutes: registerMissionRoutes } = await import('./routes.js');
const { db, dbApi } = await import('../../db.js');
const { SESSION_COOKIE } = await import('../../users/session.js');
const {
  MISSION_REFERENCES, NOT_MISSION_REFERENCES, missionFolders, purgeMissionRows, purgeMissionSessions, sessionFileDeletable,
} = await import('../../mission-purge.js');
const { chatAttachmentsRoot } = await import('../../chat-attachments.js');
const { whileTurnPrepares } = await import('../../agent.js');
const { ensureEgressSchema } = await import('../../egress/journal.js');
const { ensureSecretRequestSchema } = await import('../../secrets/requests.js');
await import('../../backends/account-launch.js');
ensureEgressSchema();
ensureSecretRequestSchema();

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

function sessionCookie(res: Response): string | undefined {
  for (const line of res.headers.getSetCookie()) {
    const match = new RegExp(`(?:^|,\\s*)${SESSION_COOKIE}=([^;]+)`).exec(line);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  return undefined;
}

async function call(
  path: string,
  opts: { body?: unknown; cookie?: string; bearer?: string; method?: string } = {},
): Promise<{ status: number; json: unknown; res: Response }> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.cookie) headers.cookie = `${SESSION_COOKIE}=${encodeURIComponent(opts.cookie)}`;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  const res = await fetch(`${base}${path}`, {
    method: opts.method ?? 'POST',
    headers,
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  });
  return { status: res.status, json: await res.json(), res };
}

async function login(email: string, password: string): Promise<string> {
  const res = await call('/api/auth/login', { body: { email, password } });
  const cookie = sessionCookie(res.res);
  assert.ok(cookie, `no session for ${email}`);
  return cookie;
}

const purge = (id: string, opts: { cookie?: string; bearer?: string; body?: unknown } = {}) =>
  call(`/api/missions/${id}/purge`, { body: {}, ...opts });

const setup = await call('/api/auth/setup', {
  body: { email: 'admin@example.com', name: 'Admin', password: 'admin-secret' },
});
assert.equal(setup.status, 201);
const adminId = (setup.json as { user: { id: string } }).user.id;
const created = await postTestAccount(dbApi, { email: 'bea@example.com', name: 'Bea', password: 'bea-secret' });
assert.equal(created.status, 201);
const beaId = (created.json as { user: { id: string } }).user.id;
const admin = await login('admin@example.com', 'admin-secret');
const bea = await login('bea@example.com', 'bea-secret');

function mission(owner: string, agent = 'purge.agent'): string {
  const id = randomUUID();
  dbApi.createMission(id, agent, `brief of ${id}`, undefined, owner);
  db.prepare(`UPDATE missions SET status = 'completed', ended_at = ? WHERE id = ?`).run(Date.now(), id);
  return id;
}
const exists = (id: string) => dbApi.getMission(id) !== undefined;

test('an anonymous request is refused, and nothing is deleted', async () => {
  const id = mission(adminId);
  assert.equal((await purge(id)).status, 401);
  assert.ok(exists(id));
});

test('the daemon token and agents do not purge: only a person does', async () => {
  const id = mission(adminId);
  const r = await purge(id, { bearer: TOKEN });
  assert.equal(r.status, 403);
  assert.equal((r.json as { code?: string }).code, 'purge_person_only');
  assert.ok(exists(id));
});

test('a purge request carries no field', async () => {
  const id = mission(adminId);
  assert.equal((await purge(id, { cookie: admin, body: { force: true } })).status, 400);
  assert.ok(exists(id));
});

test('a person cannot purge a mission they cannot see', async () => {
  const id = mission(adminId);
  assert.equal((await purge(id, { cookie: bea })).status, 404);
  assert.ok(exists(id));
});

test('a mission on its way to a turn is not purged', async () => {
  const id = mission(beaId);
  let release = (): void => {};
  const preparing = whileTurnPrepares(id, () => new Promise<void>((done) => { release = done; }));
  const r = await purge(id, { cookie: bea });
  release();
  await preparing;
  assert.equal(r.status, 409);
  assert.equal((r.json as { code?: string }).code, 'mission_running');
  assert.ok(exists(id));
});

test('DELETE /api/missions/:id still only stops: it deletes nothing', async () => {
  const id = mission(beaId);
  const r = await call(`/api/missions/${id}`, { method: 'DELETE', cookie: bea });
  assert.equal(r.status, 404); // no running agent
  assert.ok(exists(id));
});

test('the owner purges their mission: the conversation goes, what outlives it stays', async () => {
  const id = mission(beaId);
  const other = mission(beaId);
  dbApi.insertEvent(id, 'user', { text: 'hello purge' });
  dbApi.insertEvent(other, 'user', { text: 'kept' });
  // The brief's own search row, made findable by one word.
  db.prepare(`UPDATE mission_search SET text = 'uniquepurgeneedle' WHERE mission_id = ?`).run(id);
  const needle = () => (db.prepare(`SELECT COUNT(*) AS n FROM mission_search_fts WHERE mission_search_fts MATCH 'uniquepurgeneedle'`).get() as { n: number }).n;
  assert.equal(needle(), 1);
  dbApi.createNotification({ id: randomUUID(), type: 'report' as never, title: 'done', missionId: id, ownerUserId: beaId });
  dbApi.insertLearning({ missionId: id, agent: 'purge.agent', kind: 'pitfall', text: 'a lesson' });
  dbApi.setMissionArchived(beaId, id, true);
  const child = mission(beaId, 'child.agent');
  dbApi.setMissionLineage(child, { parentMissionId: id, parentAgent: 'purge.agent' });
  const taskId = randomUUID();
  dbApi.createTask(taskId, 'a task', 'purge.agent', {});
  db.prepare(`UPDATE tasks SET mission_id = ?, creator_mission_id = ? WHERE id = ?`).run(id, id, taskId);
  const attachments = join(chatAttachmentsRoot(), id, randomUUID());
  mkdirSync(attachments, { recursive: true });
  writeFileSync(join(attachments, 'a.txt'), 'x');
  const emptySeries = join(process.env.TIMON_HOME!, 'series-worktrees', id);
  const busySeries = join(process.env.TIMON_HOME!, 'series-worktrees', other);
  mkdirSync(emptySeries, { recursive: true });
  mkdirSync(join(busySeries, 'checkout'), { recursive: true });

  const r = await purge(id, { cookie: bea });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const removed = (r.json as { removed: Record<string, number> }).removed;
  assert.equal(removed['missions.id'], 1);
  assert.equal(removed['events.mission_id'], 1);

  assert.ok(!exists(id));
  const count = (sql: string, ...args: unknown[]) => (db.prepare(sql).get(...args) as { n: number }).n;
  assert.equal(count(`SELECT COUNT(*) AS n FROM events WHERE mission_id = ?`, id), 0);
  assert.equal(count(`SELECT COUNT(*) AS n FROM events WHERE mission_id = ?`, other), 1);
  assert.equal(count(`SELECT COUNT(*) AS n FROM mission_search WHERE mission_id = ?`, id), 0);
  assert.equal(needle(), 0);
  assert.equal(count(`SELECT COUNT(*) AS n FROM notifications WHERE mission_id = ?`, id), 0);
  assert.equal(count(`SELECT COUNT(*) AS n FROM mission_stats WHERE mission_id = ?`, id), 0);
  assert.equal(dbApi.missionArchivedAt(beaId, id), null);
  // Kept, detached.
  assert.equal(count(`SELECT COUNT(*) AS n FROM learnings WHERE text = 'a lesson' AND mission_id IS NULL`), 1);
  assert.equal(dbApi.getMission(child)?.parent_mission_id ?? null, null);
  const task = db.prepare(`SELECT mission_id, creator_mission_id FROM tasks WHERE id = ?`).get(taskId) as { mission_id: string | null; creator_mission_id: string | null };
  assert.deepEqual({ ...task }, { mission_id: null, creator_mission_id: null });
  assert.ok(!existsSync(join(chatAttachmentsRoot(), id)));
  assert.ok(!existsSync(emptySeries), 'the empty folder its fence was given goes');
  assert.equal((await purge(other, { cookie: bea })).status, 200);
  assert.ok(existsSync(join(busySeries, 'checkout')), 'a pilot checkout is never removed with its mission');
  // Recorded, and a second purge finds nothing.
  assert.equal(count(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'mission.purge' AND target = ?`, id), 1);
  assert.equal((await purge(id, { cookie: bea })).status, 404);
});

test('a superadmin purges someone else\'s mission', async () => {
  const id = mission(beaId);
  assert.equal((await purge(id, { cookie: admin })).status, 200);
  assert.ok(!exists(id));
});

test('every column that names a mission has a fate', () => {
  const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%_fts%'`).all() as { name: string }[])
    .map((t) => t.name);
  const known = new Set([
    ...MISSION_REFERENCES.map((r) => `${r.table}.${r.column}`),
    ...NOT_MISSION_REFERENCES,
  ]);
  const missing: string[] = [];
  for (const table of tables) {
    for (const { name } of db.prepare(`SELECT name FROM pragma_table_info(?)`).all(table) as { name: string }[]) {
      if (/mission/i.test(name) && !known.has(`${table}.${name}`)) missing.push(`${table}.${name}`);
    }
    for (const fk of db.prepare(`SELECT "table" AS target, "from" AS col FROM pragma_foreign_key_list(?)`).all(table) as { target: string; col: string }[]) {
      if (fk.target === 'missions' && !known.has(`${table}.${fk.col}`)) missing.push(`${table}.${fk.col}`);
    }
  }
  assert.deepEqual(missing, [], 'give each of these a line in MISSION_REFERENCES (or NOT_MISSION_REFERENCES)');
});

test('each reference gets its fate, in one transaction', () => {
  const id = mission(adminId);
  // One row per reference, other NOT NULL columns filled with placeholders;
  // foreign keys are off while seeding, the purge itself runs with them on.
  db.pragma('foreign_keys = OFF');
  let n = 0;
  for (const ref of MISSION_REFERENCES) {
    const cols = db.prepare(`SELECT name, type, "notnull" AS required, dflt_value AS dflt, pk FROM pragma_table_info(?)`).all(ref.table) as
      { name: string; type: string; required: number; dflt: string | null; pk: number }[];
    if (!cols.length) continue;
    const names: string[] = [];
    const values: unknown[] = [];
    // Only a sole INTEGER primary key is the rowid, filled by SQLite; a column
    // of a composite key (series_plan_rounds.round) needs a value.
    const rowidAlias = (c: { type: string; pk: number }) => c.pk > 0 && /INT/i.test(c.type) && cols.filter((k) => k.pk > 0).length === 1;
    for (const c of cols) {
      if (c.name === ref.column) { names.push(c.name); values.push(id); continue; }
      if ((c.required || c.pk) && c.dflt === null && !rowidAlias(c)) {
        names.push(c.name);
        n += 1;
        values.push(/INT|REAL/i.test(c.type) ? n : `seed-${n}-${randomUUID()}`);
      }
    }
    // OR IGNORE: the mission already holds some (its stats row, its brief in the search).
    db.prepare(`INSERT OR IGNORE INTO ${ref.table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...values);
  }
  db.pragma('foreign_keys = ON');

  const counts = purgeMissionRows(id);
  assert.ok(counts);
  for (const ref of MISSION_REFERENCES) {
    const left = (db.prepare(`SELECT COUNT(*) AS n FROM ${ref.table} WHERE ${ref.column} = ?`).get(id) as { n: number }).n;
    assert.equal(left, 0, `${ref.table}.${ref.column} still names the mission`);
    if (ref.fate !== 'delete') assert.ok((counts[`${ref.table}.${ref.column}`] ?? 0) >= 1, `${ref.table}.${ref.column} was not detached`);
  }
  assert.ok(!exists(id));
});

test('a failure inside the purge rolls everything back', () => {
  const id = mission(adminId);
  dbApi.insertEvent(id, 'user', { text: 'kept on failure' });
  db.exec(`CREATE TEMP TRIGGER purge_fails BEFORE DELETE ON missions BEGIN SELECT RAISE(ABORT, 'boom'); END`);
  try {
    assert.throws(() => purgeMissionRows(id), /boom/);
  } finally {
    db.exec(`DROP TRIGGER purge_fails`);
  }
  assert.ok(exists(id));
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM events WHERE mission_id = ?`).get(id) as { n: number }).n, 1);
});

test('the purge never names a folder outside the mission\'s own', () => {
  assert.deepEqual(missionFolders('../etc', 'purge.agent'), []);
  assert.deepEqual(missionFolders('a/b', 'purge.agent'), []);
  const folders = missionFolders(randomUUID(), '../escape');
  assert.ok(folders.every((f) => f.startsWith(process.env.TIMON_HOME as string)));
  assert.ok(!folders.some((f) => f.includes('escape')));
});

function touch(path: string): string {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, '{}\n');
  return path;
}

test('the purge deletes the transcripts the CLI kept of the mission\'s sessions, and nothing else', async () => {
  const id = mission(beaId);
  const current = randomUUID();
  const earlier = randomUUID();
  db.prepare(`UPDATE missions SET session_id = ? WHERE id = ?`).run(current, id);
  dbApi.insertEvent(id, 'system', { subtype: 'init', session_id: earlier });
  const project = join(HOME, '.claude', 'projects', 'home-bea-app');
  const transcript = touch(join(project, `${current}.jsonl`));
  const subagents = touch(join(project, current, 'subagents', 'agent-1.jsonl'));
  const neighbour = touch(join(project, `${randomUUID()}.jsonl`));
  const rollout = touch(join(process.env.TIMON_HOME!, 'backend-accounts', 'acc1', 'sessions', '2026', '12', '06', `rollout-2026-12-06T01-00-00-${earlier}.jsonl`));

  const r = await purge(id, { cookie: bea });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal((r.json as { session_files: number }).session_files, 3);
  assert.equal((r.json as { files_left: number }).files_left, 0);
  assert.ok(!existsSync(transcript));
  assert.ok(!existsSync(join(project, current)), 'its own folder of sub-agents goes');
  assert.ok(!existsSync(subagents));
  assert.ok(!existsSync(rollout), 'a session it ran on earlier goes too');
  assert.ok(existsSync(neighbour), 'another session of the same project stays');
  assert.ok(existsSync(project), 'the store folder itself stays');
});

test('a session another mission still holds is kept with it', async () => {
  const first = mission(beaId);
  const second = mission(beaId);
  const shared = randomUUID();
  db.prepare(`UPDATE missions SET session_id = ? WHERE id IN (?, ?)`).run(shared, first, second);
  const transcript = touch(join(HOME, '.claude', 'projects', 'home-bea-shared', `${shared}.jsonl`));

  assert.equal((await purge(first, { cookie: bea })).status, 200);
  assert.ok(existsSync(transcript), 'the mission that resumed it still runs on it');
  const r = await purge(second, { cookie: bea });
  assert.equal(r.status, 200);
  assert.equal((r.json as { session_files: number }).session_files, 1);
  assert.ok(!existsSync(transcript));
});

test('a session file is deleted only inside a store, never through a link nor a store folder whole', () => {
  const root = mkdtempSync(join(tmpdir(), 'purge-store-'));
  const outside = mkdtempSync(join(tmpdir(), 'purge-outside-'));
  const sid = randomUUID();
  const inside = touch(join(root, 'projects', 'p', `${sid}.jsonl`));
  const away = touch(join(outside, `${sid}.jsonl`));
  assert.equal(sessionFileDeletable(inside, sid, [root]), true);
  assert.equal(sessionFileDeletable(away, sid, [root]), false, 'outside every store');
  assert.equal(sessionFileDeletable(join(root, 'projects', '..', '..', basename(outside), `${sid}.jsonl`), sid, [root]), false, 'a `..` out of the store');
  assert.equal(sessionFileDeletable(inside, randomUUID(), [root]), false, 'another session\'s file');
  mkdirSync(join(root, 'projects', `${sid}-and-more`), { recursive: true });
  assert.equal(sessionFileDeletable(join(root, 'projects', `${sid}-and-more`), sid, [root]), false, 'a folder not named after the session');
  mkdirSync(join(root, 'file-history', sid), { recursive: true });
  assert.equal(sessionFileDeletable(join(root, 'file-history', sid), sid, [root]), true);
  const storeNamedAfter = join(outside, sid);
  mkdirSync(storeNamedAfter);
  assert.equal(sessionFileDeletable(storeNamedAfter, sid, [storeNamedAfter]), false, 'the store itself');
  let linked = false;
  try {
    symlinkSync(away, join(root, 'projects', 'p', `link-${sid}.jsonl`));
    symlinkSync(outside, join(root, 'projects', 'via'), 'junction');
    linked = true;
  } catch { /* links need a privilege on some Windows setups */ }
  if (linked) {
    assert.equal(sessionFileDeletable(join(root, 'projects', 'p', `link-${sid}.jsonl`), sid, [root]), false, 'a link');
    assert.equal(sessionFileDeletable(join(root, 'projects', 'via', `${sid}.jsonl`), sid, [root]), false, 'a folder reached through a link');
  }

  const result = purgeMissionSessions([sid], [root]);
  assert.equal(result.removed, 2);
  assert.ok(!existsSync(inside));
  assert.ok(existsSync(away), 'nothing outside the store is touched');
});
