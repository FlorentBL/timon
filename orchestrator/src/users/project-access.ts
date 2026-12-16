/**
 * Project sharing: who may do what on one project (`docs/PROJECT-SHARING.md`).
 *
 * The core keeps the decision; the members come from elsewhere. Like the
 * accounts' rights (`permission-source.ts`), the memberships live in the plugin
 * that serves the accounts (accounts and groups are its data): it answers,
 * synchronously, "which projects does this account belong to, and in which
 * role", with groups already resolved. One source at a time, cached until the
 * plugin says a membership changed. A source that throws grants nothing.
 *
 * The decision, for an account on a project:
 *  1. the install is not members-only yet → nothing to decide here (`open`):
 *     only the account's rights apply, as before project sharing existed;
 *  2. no account behind the caller (the operator's daemon token, a plugin job,
 *     the system actor of an unowned mission) or a superadmin account, the
 *     missions of a superadmin included → every project (`operator`);
 *  3. an account holding `projects:access:all` → every project, as a manager;
 *  4. the account that registered the project (`projects.owner_user_id`) → manager;
 *  5. otherwise the role the source names, the highest when it names several;
 *  6. nothing → refused. A member of X never learns that Y exists.
 *
 * The scope belongs to the ACCOUNT, not to the token that carries it: a mission
 * reaches the projects of its launcher, its operations stay capped by the
 * mission token. Rights and project role add up: an action needs both the
 * account's right (`kanban:write`…, checked where it always was) and the role's
 * action here.
 *
 * Members-only is switched on, for good, by the first source that registers:
 * from then on, a source that goes away leaves only owners and superadmins in,
 * it never reopens every project.
 */
import { dbApi, type DbViewer } from '../db.js';
import { setProjectRowScope, type ProjectRowScope } from './owned.js';
import { grantsAllow } from './permissions.js';
import { requestLiveConnectionSweep } from './live-connections.js';

export const PROJECT_ROLES = ['reader', 'contributor', 'manager'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

/**
 * What a role lets a member do on its project:
 *  - `view`: see the project, its shared board, ideas and activity;
 *  - `edit`: create and change shared cards and ideas;
 *  - `launch`: start missions and tasks on it;
 *  - `approve`: approve a review, a merge or a card raised by its missions;
 *  - `administer`: change its metadata, working directory and task roles, or delete it;
 *  - `share`: add, remove or change its members.
 */
export const PROJECT_ACTIONS = ['view', 'edit', 'launch', 'approve', 'administer', 'share'] as const;
export type ProjectAction = (typeof PROJECT_ACTIONS)[number];

export const PROJECT_ROLE_ACTIONS: Readonly<Record<ProjectRole, readonly ProjectAction[]>> = Object.freeze({
  reader: Object.freeze(['view'] as const),
  contributor: Object.freeze(['view', 'edit', 'launch'] as const),
  manager: Object.freeze([...PROJECT_ACTIONS]),
});

/** Every project, whatever its members: an auditor's or a team administrator's right. */
export const PROJECTS_ACCESS_ALL = 'projects:access:all';

/** Where an access comes from; `null` when there is none. */
export type ProjectAccessVia = 'open' | 'operator' | 'all' | 'owner' | 'member';

export type ProjectAccess = {
  /** `null` when the account may not even see the project. */
  role: ProjectRole | null;
  via: ProjectAccessVia | null;
  actions: readonly ProjectAction[];
};

export type ProjectGrant = { project: string; role: ProjectRole };
export type ProjectMembershipSourceFn = (userId: string) => readonly ProjectGrant[];

/** Settings key that records, once, that the install went members-only. */
export const PROJECT_SHARING_SETTING = 'projects.sharing.members_only';

type Held = { pluginId: string; fn: ProjectMembershipSourceFn; cache: Map<string, Map<string, ProjectRole>> };

let held: Held | null = null;
let membersOnlyCache: boolean | null = null;

export class ProjectMembershipSourceHeldError extends Error {}

type MembershipListener = (userId: string | undefined) => void;
const membershipListeners = new Set<MembershipListener>();

/**
 * Called after the memberships may have changed: for one account (`userId`),
 * or for every account (a source registered, released, or invalidated as a
 * whole). What lasts in an account's name (running missions, open streams)
 * listens here to end on a project the account left. Returns the unsubscribe.
 */
export function onProjectMembershipChange(fn: MembershipListener): () => void {
  membershipListeners.add(fn);
  return () => { membershipListeners.delete(fn); };
}

function membershipChanged(userId?: string): void {
  // An open stream of a mission of that project ends at the sweep (`sse.ts`).
  requestLiveConnectionSweep();
  for (const fn of membershipListeners) {
    try { fn(userId); }
    catch (err) { console.warn(`[project-access] membership listener failed: ${(err as Error).message}`); }
  }
}

export function isProjectRole(value: unknown): value is ProjectRole {
  return typeof value === 'string' && (PROJECT_ROLES as readonly string[]).includes(value);
}

function rank(role: ProjectRole): number {
  return PROJECT_ROLES.indexOf(role);
}

/** The plugin that names the members, `null` when none does. */
export function projectMembershipSourceHolder(): string | null {
  return held?.pluginId ?? null;
}

/** Whether a project is reached only by its members (and its owner, and the operator). */
export function projectSharingEnforced(): boolean {
  if (held) return true;
  if (membersOnlyCache === null) membersOnlyCache = dbApi.getAllSettings()[PROJECT_SHARING_SETTING] === '1';
  return membersOnlyCache;
}

function switchToMembersOnly(): void {
  if (membersOnlyCache === true) return;
  if (dbApi.getAllSettings()[PROJECT_SHARING_SETTING] !== '1') dbApi.setSetting(PROJECT_SHARING_SETTING, '1');
  membersOnlyCache = true;
}

/**
 * Registers the source of the memberships. The first registration switches the
 * install to members-only for good; the handle forgets cached answers after a
 * change and lets the source go when the plugin unloads.
 */
export function registerProjectMembershipSource(pluginId: string, fn: ProjectMembershipSourceFn): {
  invalidate(userId?: string): void;
  release(): void;
} {
  if (held && held.pluginId !== pluginId) {
    throw new ProjectMembershipSourceHeldError(`the project membership source is held by plugin \`${held.pluginId}\``);
  }
  switchToMembersOnly();
  const mine: Held = { pluginId, fn, cache: new Map() };
  held = mine;
  membershipChanged();
  return {
    invalidate(userId?: string) {
      if (held !== mine) return;
      if (userId === undefined) mine.cache.clear();
      else mine.cache.delete(userId);
      membershipChanged(userId);
    },
    release() {
      if (held !== mine) return;
      held = null;
      membershipChanged();
    },
  };
}

/** The roles the source gives an account, per project slug (highest role kept). */
function membershipsOf(userId: string): ReadonlyMap<string, ProjectRole> {
  const current = held;
  if (!current) return new Map();
  const cached = current.cache.get(userId);
  if (cached) return cached;
  const roles = new Map<string, ProjectRole>();
  try {
    const answer = current.fn(userId);
    if (Array.isArray(answer)) {
      for (const grant of answer as readonly unknown[]) {
        if (!grant || typeof grant !== 'object') continue;
        const { project, role } = grant as { project?: unknown; role?: unknown };
        if (typeof project !== 'string' || !project || !isProjectRole(role)) continue;
        const previous = roles.get(project);
        if (!previous || rank(role) > rank(previous)) roles.set(project, role);
      }
    }
  } catch (err) {
    console.warn(`[project-access] source of plugin \`${current.pluginId}\` failed, no membership granted: ${(err as Error).message}`);
    return new Map();
  }
  current.cache.set(userId, roles);
  return roles;
}

const NONE: ProjectAccess = Object.freeze({ role: null, via: null, actions: Object.freeze([]) });

function granted(role: ProjectRole, via: ProjectAccessVia): ProjectAccess {
  return { role, via, actions: PROJECT_ROLE_ACTIONS[role] };
}

/** The account a viewer acts for, or `null` for the operator, a plugin job, the system. */
function accountOf(viewer: DbViewer) {
  return dbApi.getUserById(viewer.id) ?? null;
}

/**
 * How `viewer` reaches project `slug`. A `null` viewer is an internal read with
 * no caller (dispatcher, jobs): it is not scoped, like `rowVisible`.
 */
export function projectAccess(viewer: DbViewer | null | undefined, slug: string): ProjectAccess {
  if (!projectSharingEnforced()) return granted('manager', 'open');
  if (!viewer || viewer.isSuperadmin) return granted('manager', 'operator');
  const account = accountOf(viewer);
  if (!account) return granted('manager', 'operator');
  if (account.is_superadmin) return granted('manager', 'operator');
  if (grantsAllow(dbApi.listPermissionsForUser(account.id), PROJECTS_ACCESS_ALL)) return granted('manager', 'all');
  if (dbApi.getProjectRow(slug)?.owner_user_id === account.id) return granted('manager', 'owner');
  const role = membershipsOf(account.id).get(slug);
  return role ? granted(role, 'member') : NONE;
}

/** Whether `viewer` may do `action` on project `slug`, as far as its role there goes. */
export function projectAllows(viewer: DbViewer | null | undefined, slug: string, action: ProjectAction): boolean {
  return projectAccess(viewer, slug).actions.includes(action);
}

/**
 * The projects `viewer` may see, for a list to filter: `null` means every one
 * (nothing to filter), a set means only these slugs.
 */
export function visibleProjectSlugs(viewer: DbViewer | null | undefined): ReadonlySet<string> | null {
  if (!projectSharingEnforced()) return null;
  if (!viewer || viewer.isSuperadmin) return null;
  const account = accountOf(viewer);
  if (!account || account.is_superadmin) return null;
  if (grantsAllow(dbApi.listPermissionsForUser(account.id), PROJECTS_ACCESS_ALL)) return null;
  const slugs = new Set<string>();
  for (const row of dbApi.listProjectRows()) {
    if (row.owner_user_id === account.id) slugs.add(row.slug);
  }
  for (const slug of membershipsOf(account.id).keys()) {
    if (dbApi.getProjectRow(slug)) slugs.add(slug);
  }
  return slugs;
}

/**
 * The project scope of a viewer's rows of a shared table (the board, the TO DO
 * notebook), for `users/owned.ts`: `null` when sharing does not apply to it, so
 * the owner rule keeps deciding exactly as before.
 */
export function projectRowScope(viewer: DbViewer): ProjectRowScope | null {
  if (!projectSharingEnforced() || viewer.isSuperadmin) return null;
  const account = accountOf(viewer);
  if (!account || account.is_superadmin) return null;
  const registered = new Set(dbApi.listProjectRows().map((row) => row.slug));
  if (grantsAllow(dbApi.listPermissionsForUser(account.id), PROJECTS_ACCESS_ALL)) return { registered, visible: 'every' };
  return { registered, visible: visibleProjectSlugs(viewer) ?? 'every' };
}

setProjectRowScope(projectRowScope);

/** Tests only: forgets the members-only switch read from the settings. */
export function resetProjectSharingCacheForTests(): void {
  membersOnlyCache = null;
}
