/**
 * `series_landing` keeps the one-row-per-series shape, so a rolled back
 * version still writes it, whatever database the migration starts from.
 *
 * `npm test -- src/series-landing-schema.test.ts`
 */
import Database from 'better-sqlite3';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { migrateSeriesLanding } from './series-landing-schema.js';

const SERIES_COLUMNS = [
  'series_id', 'resolves_issues', 'updated_at', 'project', 'repo', 'branch', 'branch_kind', 'mode', 'base_ref', 'finish',
];

function assertSeriesShape(db: Database.Database): void {
  const cols = db.prepare(`PRAGMA table_info(series_landing)`).all() as { name: string; pk: number }[];
  assert.deepEqual(cols.map((c) => c.name), SERIES_COLUMNS);
  assert.deepEqual(cols.filter((c) => c.pk > 0).map((c) => c.name), ['series_id']);
}

/** The write an earlier version makes, which the key must keep accepting. */
function earlierWrite(db: Database.Database, seriesId: string, branch: string, finish: string, at: number): void {
  db.prepare(
    `INSERT INTO series_landing (series_id, resolves_issues, updated_at, project, repo, branch, branch_kind, mode, base_ref, finish)
     VALUES (?, 0, ?, 'acme', '/repo', ?, 'new', 'branch', 'refs/heads/main', ?)
     ON CONFLICT (series_id) DO UPDATE SET updated_at = excluded.updated_at, project = excluded.project,
       repo = excluded.repo, branch = excluded.branch, branch_kind = excluded.branch_kind, mode = excluded.mode,
       base_ref = excluded.base_ref, finish = excluded.finish`,
  ).run(seriesId, at, branch, finish);
}

const all = (db: Database.Database, sql: string): unknown[] => db.prepare(sql).all();

test('a new database', () => {
  const db = new Database(':memory:');
  migrateSeriesLanding(db);
  migrateSeriesLanding(db);
  assertSeriesShape(db);
  earlierWrite(db, 's', 'feat/a', 'merge', 1);
  earlierWrite(db, 's', 'feat/a', 'keep', 2);
  assert.deepEqual(all(db, `SELECT finish FROM series_landing`), [{ finish: 'keep' }]);
  db.close();
});

test('a database of a version without branch rows, then rolled back and upgraded again', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE series_landing (series_id TEXT PRIMARY KEY, resolves_issues INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    INSERT INTO series_landing VALUES ('said', 1, 1);
  `);
  migrateSeriesLanding(db);
  assertSeriesShape(db);
  assert.deepEqual(all(db, `SELECT * FROM series_branch_landing`), [], 'an issue answer alone is no branch');
  earlierWrite(db, 's', 'feat/a', 'merge', 2);
  migrateSeriesLanding(db);
  migrateSeriesLanding(db);
  const branches = `SELECT branch, finish, resolves_issues, pipeline FROM series_branch_landing ORDER BY branch`;
  assert.deepEqual(all(db, branches), [{ branch: 'feat/a', finish: 'merge', resolves_issues: -1, pipeline: null }]);
  // What the rolled back version changed since is taken over too.
  db.exec(`UPDATE series_branch_landing SET pipeline = 'light', resolves_issues = 1`);
  earlierWrite(db, 's', 'feat/a', 'keep', 3);
  migrateSeriesLanding(db);
  assert.deepEqual(all(db, branches), [{ branch: 'feat/a', finish: 'keep', resolves_issues: 1, pipeline: 'light' }]);
  db.close();
});

test('a database keyed by series and branch loses no row', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE series_landing (
      series_id TEXT NOT NULL, branch TEXT NOT NULL DEFAULT '', resolves_issues INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, project TEXT, repo TEXT, branch_kind TEXT, mode TEXT, base_ref TEXT,
      finish TEXT, pipeline TEXT, PRIMARY KEY (series_id, branch)
    );
    INSERT INTO series_landing (series_id, branch, resolves_issues, updated_at) VALUES ('two', '', 1, 9);
    INSERT INTO series_landing VALUES ('two', 'feat/a', -1, 1, 'acme', '/repo', 'new', 'branch', 'refs/heads/main', 'merge', 'full');
    INSERT INTO series_landing VALUES ('two', 'feat/b', 0, 2, 'acme', '/repo', 'new', 'pr', 'origin/main', 'keep', 'light');
    INSERT INTO series_landing (series_id, branch, resolves_issues, updated_at) VALUES ('answer-only', '', 0, 3);
    INSERT INTO series_landing VALUES ('branch-only', 'feat/c', 1, 4, 'acme', '/repo', 'new', 'branch', 'refs/heads/main', 'merge', NULL);
  `);
  migrateSeriesLanding(db);
  migrateSeriesLanding(db);
  assertSeriesShape(db);
  assert.deepEqual(
    all(db, `SELECT series_id, resolves_issues, updated_at, branch, mode, finish FROM series_landing ORDER BY series_id`),
    [
      { series_id: 'answer-only', resolves_issues: 0, updated_at: 3, branch: null, mode: null, finish: null },
      { series_id: 'branch-only', resolves_issues: 0, updated_at: 4, branch: 'feat/c', mode: 'branch', finish: 'merge' },
      { series_id: 'two', resolves_issues: 1, updated_at: 2, branch: 'feat/b', mode: 'pr', finish: 'keep' },
    ],
  );
  assert.deepEqual(
    all(db, `SELECT series_id, branch, resolves_issues, updated_at, pipeline FROM series_branch_landing ORDER BY series_id, branch`),
    [
      { series_id: 'branch-only', branch: 'feat/c', resolves_issues: 1, updated_at: 4, pipeline: null },
      { series_id: 'two', branch: 'feat/a', resolves_issues: -1, updated_at: 1, pipeline: 'full' },
      { series_id: 'two', branch: 'feat/b', resolves_issues: 0, updated_at: 2, pipeline: 'light' },
    ],
  );
  earlierWrite(db, 'two', 'feat/b', 'merge', 10);
  db.close();
});
