/**
 * Ownership filter for the tables listed in `docs/MULTI-USER.md` §5.
 *
 * The WHERE lives here (and is applied by `dbApi` / `scopedDb`), not in
 * each route: a plugin that opens its own path cannot skip it. NULL
 * `owner_user_id` is a system row, visible only with `:read:all`.
 */
import { grantsAllow } from './permissions.js';

export type DbViewer = {
  id: string;
  isSuperadmin: boolean;
  /** Flattened role grants. Absent / empty + not superadmin = own rows only. */
  permissions?: readonly string[];
  /**
   * `plugin:<id>` when the viewer is a mission of that plugin's job: it acts
   * with the rights of the person who allowed the plugin (`id`), and its own
   * mission, its children and its task belong to the plugin. Their rows are its
   * own too; the right to read them stays the person's.
   */
  pluginOwner?: string;
};

export const OWNED_TABLES = [
  'missions',
  'tasks',
  'notifications',
  'project_todo',
  'agent_messages',
  'browser_sessions',
  'browser_profiles',
  'memory_proposals',
  'dream_proposals',
  'workflows',
  'workflow_runs',
  'pipelines',
] as const;

export type OwnedTable = (typeof OWNED_TABLES)[number];

/**
 * Tables whose NULL-owner rows are shared system rows, not unattributed
 * history: first-run setup leaves them NULL instead of giving them to the
 * first account. A pipeline seeded at boot (`feature-flow`) is readable and
 * runnable by every account; the predicates live in `pipelines.ts`, never in
 * `rowVisible` / `ownerSql`, which keep NULL to `:read:all` for every table.
 */
export const SHARED_SYSTEM_ROW_TABLES: readonly OwnedTable[] = ['pipelines'];

/** Permission asked for the `:all` scope — the table name is the domain. */
export function ownedReadAllPermission(table: OwnedTable): string {
  return `${table}:read:all`;
}

export function viewerSeesAll(viewer: DbViewer, table: OwnedTable): boolean {
  if (viewer.isSuperadmin) return true;
  return grantsAllow(viewer.permissions ?? [], ownedReadAllPermission(table));
}

/**
 * Missing viewer = historical unscoped read (jobs, dispatcher, empty
 * users table). A scoped viewer without `:all` never sees `owner_user_id
 * NULL`.
 */
export function rowVisible<T extends { owner_user_id: string | null }>(
  row: T | undefined,
  viewer: DbViewer | null | undefined,
  table: OwnedTable,
): T | undefined {
  if (!row) return undefined;
  if (!viewer) return row;
  if (viewerSeesAll(viewer, table)) return row;
  if (row.owner_user_id === null) return undefined;
  return row.owner_user_id === viewer.id || row.owner_user_id === viewer.pluginOwner ? row : undefined;
}

/**
 * Tables whose rows belong to a project and are shared with its members once
 * the install is members-only (`docs/PROJECT-SHARING.md`): the Kanban board and
 * the TO DO notebook. Their scoped reads go through `projectRowVisible` and
 * `projectRowSql`, never `rowVisible` / `ownerSql` alone.
 */
export const PROJECT_SHARED_TABLES = ['tasks', 'project_todo'] as const satisfies readonly OwnedTable[];
export type ProjectSharedTable = (typeof PROJECT_SHARED_TABLES)[number];

/**
 * How project sharing scopes one viewer: `null` when it does not apply (an
 * install that is not members-only, the operator, a superadmin), the owner
 * rule then decides alone, as before. Otherwise the registered projects, and
 * the ones the viewer may see (`'every'` for a `projects:access:all` holder).
 */
export type ProjectRowScope = {
  registered: ReadonlySet<string>;
  visible: ReadonlySet<string> | 'every';
};

let projectRowScopeFn: ((viewer: DbViewer) => ProjectRowScope | null) | null = null;

/**
 * Installed by `project-access.ts`, which holds the decision: this module sits
 * under `db.ts` and may not import it back. Until it is installed, the owner
 * rule decides alone.
 */
export function setProjectRowScope(fn: ((viewer: DbViewer) => ProjectRowScope | null) | null): void {
  projectRowScopeFn = fn;
}

export function projectRowScopeOf(viewer: DbViewer | null | undefined): ProjectRowScope | null {
  if (!viewer || !projectRowScopeFn) return null;
  return projectRowScopeFn(viewer);
}

/**
 * A row of a project-shared table, for `viewer`. Once sharing applies, a row of
 * a registered project is visible exactly when the viewer may see that project,
 * whoever owns it: the members of X share its board, and nobody reads a card of
 * Y through ownership or a `:read:all` right without being a member of Y (an
 * account removed from X loses its own cards of X, which stay in X's history).
 * A row with no project, or one naming a slug that is not registered, keeps the
 * owner rule: it stays private.
 */
export function projectRowVisible<T extends { owner_user_id: string | null }>(
  row: T | undefined,
  viewer: DbViewer | null | undefined,
  table: ProjectSharedTable,
  project: string | null,
): T | undefined {
  if (!row) return undefined;
  const scope = projectRowScopeOf(viewer);
  if (!scope || !project || !scope.registered.has(project)) return rowVisible(row, viewer, table);
  return scope.visible === 'every' || scope.visible.has(project) ? row : undefined;
}

/**
 * The SQL twin of `projectRowVisible`. `projectExpr` is the SQL expression of
 * the row's project (a column, or `timon_task_project(…)` for a task, whose
 * project may come from its agent).
 */
export function projectRowSql(
  viewer: DbViewer | null | undefined,
  table: ProjectSharedTable,
  projectExpr: string,
  ownerColumn = 'owner_user_id',
): { sql: string; params: unknown[] } {
  const owner = ownerSql(viewer, table, ownerColumn);
  const scope = projectRowScopeOf(viewer);
  if (!scope) return owner;
  const registered = JSON.stringify([...scope.registered]);
  const shared = scope.visible === 'every'
    ? { sql: '1', params: [] as unknown[] }
    : { sql: `${projectExpr} IN (SELECT value FROM json_each(?))`, params: [JSON.stringify([...scope.visible])] as unknown[] };
  return {
    sql: `(CASE WHEN ${projectExpr} IN (SELECT value FROM json_each(?)) THEN ${shared.sql} ELSE (${owner.sql}) END)`,
    params: [registered, ...shared.params, ...owner.params],
  };
}

/**
 * SQL fragment for a WHERE clause. `1=1` when unscoped / `:all`, so the
 * caller can always AND it with other predicates.
 */
export function ownerSql(
  viewer: DbViewer | null | undefined,
  table: OwnedTable,
  column = 'owner_user_id',
): { sql: string; params: unknown[] } {
  if (!viewer || viewerSeesAll(viewer, table)) return { sql: '1=1', params: [] };
  if (viewer.pluginOwner) return { sql: `${column} IN (?, ?)`, params: [viewer.id, viewer.pluginOwner] };
  return { sql: `${column} = ?`, params: [viewer.id] };
}
