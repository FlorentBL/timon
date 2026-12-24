/**
 * The SQL behind `GET /api/tasks`. The board polls it, and better-sqlite3 is
 * synchronous: reading every row (10 000 tasks, 26 MB of texts) to keep thirty
 * of them froze the whole daemon for half a second at each read. Filters,
 * order and the DONE window run in SQL; only the rows the reply carries are
 * read whole, and the pass over every task (dependents, the keyword) reads a
 * few short columns.
 *
 * The rules are the list's own (`routes.ts`): a stored status the board has
 * no column for counts as DONE (`boardStatusRow`), unfinished tasks come in
 * the list order, closed ones latest first.
 */
import { db, taskScopeSql, type DbViewer, type TaskRow, type TaskStatus } from '../../db.js';

type Clause = { sql: string; params: unknown[] };

/** The board's columns besides DONE; any other stored status lists as DONE. */
const OPEN = `status IN ('PENDING', 'IN_PROGRESS', 'BLOCKED')`;
const CLOSED = `status NOT IN ('PENDING', 'IN_PROGRESS', 'BLOCKED')`;
/** `listTasks`' order; `rowid` settles ties the way its full scan does. */
const LIST_ORDER = 'priority DESC, created_at ASC, rowid ASC';
const CLOSED_ORDER = `updated_at DESC, ${LIST_ORDER}`;

/**
 * A project as the board files a task: its own `project`, else its agent's.
 * `agents` are the agents whose project is `slug` (`/api/agents`' rule).
 */
export type ProjectMatch = { slug: string; agents: readonly string[] };

/** What scopes the whole list: the viewer's rights, then the query's filters. */
export type TaskListScope = {
  viewer: DbViewer | null;
  /** The stored status, as `listTasks(status)` reads it. */
  status?: TaskStatus;
  todoId?: number | null;
  project?: ProjectMatch | null;
};

/** The DONE window's own filters (`done_agent`, `done_project`, `done_q`). */
export type DoneWindowFilter = {
  agent: string | null;
  project: ProjectMatch | null;
  /**
   * The keyword, applied in JS: it must match exactly what the board matches
   * on its side (Unicode case folding, the description's preview), which
   * SQLite's `LIKE` does not. It reads the cut description only.
   */
  query: ((task: QueryRow) => boolean) | null;
  /** How much of the description `query` reads (the preview's length). */
  descriptionChars: number;
};

/** The columns the keyword reads, the description cut past its preview. */
export type QueryRow = Pick<TaskRow, 'id' | 'title' | 'agent_name' | 'project' | 'description'>;

/** What `withDependents` reads of every task. */
export type LinkRow = Pick<TaskRow, 'id' | 'deps' | 'verification_root_id'>;

type IdRow = { id: string; series_id: string | null };

function and(clauses: readonly Clause[]): Clause {
  return {
    sql: clauses.map((c) => `(${c.sql})`).join(' AND ') || '1=1',
    params: clauses.flatMap((c) => c.params),
  };
}

function projectClause(match: ProjectMatch): Clause {
  return {
    sql: `CASE WHEN project IS NOT NULL AND project <> '' THEN project = ?
      ELSE agent_name IN (SELECT value FROM json_each(?)) END`,
    params: [match.slug, JSON.stringify(match.agents)],
  };
}

function scopeClause(scope: TaskListScope): Clause {
  const clauses: Clause[] = [taskScopeSql(scope.viewer)];
  if (scope.status) clauses.push({ sql: 'status = ?', params: [scope.status] });
  if (scope.todoId != null) clauses.push({ sql: 'todo_id = ?', params: [scope.todoId] });
  if (scope.project) clauses.push(projectClause(scope.project));
  return and(clauses);
}

function selectAll<T>(sql: string, params: readonly unknown[]): T[] {
  return db.prepare(sql).all(...params) as T[];
}

function rowsByIds(ids: readonly string[]): TaskRow[] {
  if (ids.length === 0) return [];
  return selectAll<TaskRow>(
    `SELECT * FROM tasks WHERE id IN (SELECT value FROM json_each(?)) ORDER BY ${LIST_ORDER}`,
    [JSON.stringify(ids)],
  );
}

/** Every task of the scope, in the list order. */
export function listScopedTasks(scope: TaskListScope): TaskRow[] {
  const where = scopeClause(scope);
  return selectAll<TaskRow>(`SELECT * FROM tasks WHERE ${where.sql} ORDER BY ${LIST_ORDER}`, where.params);
}

/** What the task form offers as dependencies: every task of the scope, in the
 *  list order, three short columns. Its stored status, as the list reads it. */
export type TaskHead = Pick<TaskRow, 'id' | 'title' | 'status'>;

export function listScopedTaskHeads(scope: TaskListScope): TaskHead[] {
  const where = scopeClause(scope);
  return selectAll<TaskHead>(`SELECT id, title, status FROM tasks WHERE ${where.sql} ORDER BY ${LIST_ORDER}`, where.params);
}

/** The queue rail's tasks: those waiting or running, in the list order. */
export function listQueuedTasks(scope: TaskListScope): TaskRow[] {
  const where = scopeClause(scope);
  return selectAll<TaskRow>(
    `SELECT * FROM tasks WHERE ${where.sql} AND status IN ('PENDING', 'IN_PROGRESS') ORDER BY ${LIST_ORDER}`,
    where.params,
  );
}

/**
 * The board's window: every unfinished task, the closed ones whose chain still
 * waits for a person's approval (whatever their age: the board asks for it),
 * the `limit` most recently closed ones the filter keeps, and every closed task
 * of a series one of those belongs to (a series graph opened from a card must
 * see all its nodes).
 * `doneTotal` counts what the filter keeps, window or not. One read
 * transaction, so the count and the rows describe the same moment.
 */
export function listTaskWindow(
  scope: TaskListScope,
  limit: number,
  filter: DoneWindowFilter,
): { tasks: TaskRow[]; doneTotal: number } {
  return db.transaction(() => {
    const where = scopeClause(scope);
    const open = selectAll<IdRow>(`SELECT id, series_id FROM tasks WHERE ${where.sql} AND ${OPEN}`, where.params);
    const doneWhere = and([
      where,
      { sql: CLOSED, params: [] },
      ...(filter.agent ? [{ sql: 'agent_name = ?', params: [filter.agent] }] : []),
      ...(filter.project ? [projectClause(filter.project)] : []),
    ]);
    let kept: IdRow[];
    let doneTotal: number;
    if (filter.query) {
      const matches = filter.query;
      // One past the preview, so that the preview still knows the text goes on.
      const candidates = selectAll<IdRow & QueryRow>(
        `SELECT id, series_id, title, agent_name, project, substr(description, 1, ?) AS description
           FROM tasks WHERE ${doneWhere.sql} ORDER BY ${CLOSED_ORDER}`,
        [filter.descriptionChars + 1, ...doneWhere.params],
      ).filter((row) => matches(row));
      doneTotal = candidates.length;
      kept = candidates.slice(0, limit);
    } else {
      doneTotal = (db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE ${doneWhere.sql}`)
        .get(...doneWhere.params) as { n: number }).n;
      kept = selectAll<IdRow>(
        `SELECT id, series_id FROM tasks WHERE ${doneWhere.sql} ORDER BY ${CLOSED_ORDER} LIMIT ?`,
        [...doneWhere.params, limit],
      );
    }
    const awaited = selectAll<IdRow & QueryRow>(
      `SELECT id, series_id, title, agent_name, project, substr(description, 1, ?) AS description
         FROM tasks WHERE ${doneWhere.sql}
          AND id IN (SELECT task_id FROM chain_approvals WHERE status = 'pending')`,
      [filter.descriptionChars + 1, ...doneWhere.params],
    ).filter((row) => filter.query?.(row) ?? true);
    const series = [...new Set([...open, ...awaited, ...kept].flatMap((r) => (r.series_id ? [r.series_id] : [])))];
    const inSeries = series.length === 0 ? [] : selectAll<{ id: string }>(
      `SELECT id FROM tasks WHERE ${where.sql} AND ${CLOSED} AND series_id IN (SELECT value FROM json_each(?))`,
      [...where.params, JSON.stringify(series)],
    );
    const ids = new Set([...open, ...awaited, ...kept, ...inSeries].map((r) => r.id));
    return { tasks: rowsByIds([...ids]), doneTotal };
  })();
}

/**
 * The `limit` cut of the list: every unfinished task first, in the list
 * order, then the most recently closed ones. `total` is how many tasks the
 * scope holds before the cut; at or under `limit`, the list order is kept.
 */
export function listTasksCut(scope: TaskListScope, limit: number): { tasks: TaskRow[]; total: number } {
  return db.transaction(() => {
    const where = scopeClause(scope);
    const total = (db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE ${where.sql}`)
      .get(...where.params) as { n: number }).n;
    if (total <= limit) return { tasks: listScopedTasks(scope), total };
    const open = selectAll<TaskRow>(
      `SELECT * FROM tasks WHERE ${where.sql} AND ${OPEN} ORDER BY ${LIST_ORDER} LIMIT ?`,
      [...where.params, limit],
    );
    const done = open.length >= limit ? [] : selectAll<TaskRow>(
      `SELECT * FROM tasks WHERE ${where.sql} AND ${CLOSED} ORDER BY ${CLOSED_ORDER} LIMIT ?`,
      [...where.params, limit - open.length],
    );
    return { tasks: [...open, ...done], total };
  })();
}

/**
 * The tasks that may link to one of `ids`, through `deps` or a verification
 * chain, in the list order: what `withDependents` needs instead of the whole
 * table. A superset, which `withDependents` narrows with its own rules; a
 * malformed `deps` links nothing, as there. Scoped like the list the links
 * were computed over (`listed`): rights and stored status only.
 */
export function listLinkRows(viewer: DbViewer | null, status: TaskStatus | undefined, ids: readonly string[]): LinkRow[] {
  if (ids.length === 0) return [];
  const where = scopeClause({ viewer, ...(status ? { status } : {}) });
  return selectAll<LinkRow>(
    `WITH target(id) AS (SELECT value FROM json_each(?))
     SELECT id, deps, verification_root_id FROM tasks
      WHERE ${where.sql} AND (
        verification_root_id IN (SELECT id FROM target)
        OR (deps <> '[]' AND EXISTS (
          SELECT 1 FROM json_each(CASE WHEN json_valid(tasks.deps) THEN tasks.deps ELSE '[]' END) dep
           WHERE dep.value IN (SELECT id FROM target)))
      )
      ORDER BY ${LIST_ORDER}`,
    [JSON.stringify(ids), ...where.params],
  );
}
