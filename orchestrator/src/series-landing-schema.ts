/**
 * The two tables that hold what the Kanban planner chose for a series.
 *
 * `series_landing` keeps the shape a version without per-branch landings
 * knows, one row per series: that version writes it with
 * `ON CONFLICT (series_id)`, which fails on any other key, so a rollback
 * would break every plan. It holds the series-wide issue answer and a copy of
 * the latest landing. `series_branch_landing` holds one row per series and
 * job branch.
 */
import type Database from 'better-sqlite3';

/** `resolves_issues` -1 = not said for that branch, the series-wide answer
 *  stands. `pipeline` NULL = the branch was planned for the whole series. */
const BRANCH_TABLE_DDL = `
CREATE TABLE IF NOT EXISTS series_branch_landing (
  series_id TEXT NOT NULL,
  branch TEXT NOT NULL,
  resolves_issues INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  project TEXT, repo TEXT, branch_kind TEXT, mode TEXT, base_ref TEXT, finish TEXT, pipeline TEXT,
  PRIMARY KEY (series_id, branch)
);`;

type ColumnInfo = { name: string; pk: number };

const columnsOf = (db: Database.Database): ColumnInfo[] =>
  db.prepare(`PRAGMA table_info(series_landing)`).all() as ColumnInfo[];

/** A development build keyed `series_landing` by series and branch: bring it
 *  back to one row per series, its branch rows moved to their own table. */
function restoreSeriesKey(db: Database.Database): void {
  const cols = columnsOf(db);
  if (!cols.some((c) => c.name === 'branch' && c.pk > 0)) return;
  const pipeline = cols.some((c) => c.name === 'pipeline') ? 'pipeline' : 'NULL';
  db.transaction(() => {
    db.exec(`
      INSERT OR IGNORE INTO series_branch_landing
        (series_id, branch, resolves_issues, updated_at, project, repo, branch_kind, mode, base_ref, finish, pipeline)
        SELECT series_id, branch, resolves_issues, updated_at, project, repo, branch_kind, mode, base_ref, finish, ${pipeline}
        FROM series_landing WHERE branch <> '' ORDER BY rowid;

      CREATE TABLE series_landing_by_series (
        series_id TEXT PRIMARY KEY,
        resolves_issues INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        project TEXT, repo TEXT, branch TEXT, branch_kind TEXT, mode TEXT, base_ref TEXT, finish TEXT
      );
      -- The series-wide answer is the row of branch ''.
      INSERT INTO series_landing_by_series (series_id, resolves_issues, updated_at)
        SELECT series_id, MAX(CASE WHEN branch = '' AND resolves_issues = 1 THEN 1 ELSE 0 END), MAX(updated_at)
        FROM series_landing GROUP BY series_id;
      UPDATE series_landing_by_series
        SET (updated_at, project, repo, branch, branch_kind, mode, base_ref, finish) = (
          SELECT updated_at, project, repo, branch, branch_kind, mode, base_ref, finish FROM series_landing AS s
          WHERE s.series_id = series_landing_by_series.series_id AND s.branch <> ''
          ORDER BY s.updated_at DESC, s.rowid DESC LIMIT 1
        )
        WHERE EXISTS (
          SELECT 1 FROM series_landing AS s
          WHERE s.series_id = series_landing_by_series.series_id AND s.branch <> ''
        );

      DROP TABLE series_landing;
      ALTER TABLE series_landing_by_series RENAME TO series_landing;
    `);
  })();
}

/** Runs at every boot from `db.ts`. */
export function migrateSeriesLanding(db: Database.Database): void {
  db.exec(BRANCH_TABLE_DDL);
  restoreSeriesKey(db);
  db.exec(`
CREATE TABLE IF NOT EXISTS series_landing (
  series_id TEXT PRIMARY KEY,
  resolves_issues INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`);
  const seriesLandingCols = columnsOf(db).map((c) => c.name);
  for (const col of ['project', 'repo', 'branch', 'branch_kind', 'mode', 'base_ref', 'finish']) {
    if (!seriesLandingCols.includes(col)) db.exec(`ALTER TABLE series_landing ADD COLUMN ${col} TEXT`);
  }
  // Takes over the landings `series_landing` holds: those recorded before the
  // branch table existed, and those a rolled back version wrote since. Only a
  // newer record replaces one, so a second boot changes nothing.
  db.exec(`
    INSERT INTO series_branch_landing
      (series_id, branch, resolves_issues, updated_at, project, repo, branch_kind, mode, base_ref, finish)
      SELECT series_id, branch, -1, updated_at, project, repo, branch_kind, mode, base_ref, finish
      FROM series_landing WHERE branch IS NOT NULL AND branch <> ''
      ON CONFLICT (series_id, branch) DO UPDATE SET updated_at = excluded.updated_at, project = excluded.project,
        repo = excluded.repo, branch_kind = excluded.branch_kind, mode = excluded.mode,
        base_ref = excluded.base_ref, finish = excluded.finish
        WHERE excluded.updated_at > series_branch_landing.updated_at;
  `);
}
