// Generated from packages/sdk/src/contract/projects.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
import type { ProjectEventOrigin } from './origin.js';
export type TaskRole = 'code' | 'review' | 'merge' | 'research' | 'doc' | 'chore';
/** A project as a plugin sees it. `cwd` is `null` unless the caller may manage projects. */
export type PluginProject = Readonly<{
    slug: string;
    name: string | null;
    color: string | null;
    /** An emoji or short code, or a picture the daemon serves (`/api/uploads/projects/…`). */
    icon: string | null;
    workspace: string | null;
    cwd: string | null;
    speech: string | null;
    kind: string | null;
    status: string;
    /** Epoch ms of the last mission that completed on it, or `null`. */
    lastActivity: number | null;
    /** `plugin:<id>` when a plugin registered it, `null` for any other project. */
    createdBy: string | null;
    /** Registered by THIS plugin: `update` and `setRole` accept it. */
    mine: boolean;
    /**
     * API 31 — the account that registered it, its first manager under project
     * sharing; `null` for a project registered by the operator, a plugin job, or
     * before the field existed. Absent on an older host.
     */
    ownerUserId?: string | null;
}>;
/** API 31 — a member's role on a project, from the narrowest to the widest. */
export type PluginProjectRole = 'reader' | 'contributor' | 'manager';
/**
 * API 31 — what a role lets a member do on its project: `view` (the project, its
 * shared board, ideas and activity), `edit` (create and change shared cards and
 * ideas), `launch` (start missions and tasks on it), `approve` (a review, a
 * merge, a card raised by its missions), `administer` (its metadata, working
 * directory and task roles, its removal), `share` (its members).
 */
export type PluginProjectAction = 'view' | 'edit' | 'launch' | 'approve' | 'administer' | 'share';
/** API 31 — one membership the source names: a project slug and a role there. */
export type PluginProjectGrant = Readonly<{
    project: string;
    role: PluginProjectRole;
}>;
/**
 * API 31 — where an account's access to a project comes from: `open` (the
 * install is not members-only yet), `operator` (no account, or a superadmin),
 * `all` (the account holds `projects:access:all`), `owner` (it registered the
 * project), `member` (the source names it).
 */
export type PluginProjectAccessVia = 'open' | 'operator' | 'all' | 'owner' | 'member';
/** API 31 — how the core decides an account's access to a project, right now. */
export type PluginProjectAccess = Readonly<{
    /** `null` when the account may not even see the project. */
    role: PluginProjectRole | null;
    via: PluginProjectAccessVia | null;
    actions: readonly PluginProjectAction[];
}>;
export type PluginProjectMembershipHandle = {
    /** Forgets the cached memberships of one account, or of every account: call it after a member, a group or a role changed. */
    invalidate(userId?: string): void;
};
/**
 * API 31 — the source of project memberships (`ctx.projectMembership`,
 * sensitive permission `projects:membership-source`, signed plugins only).
 *
 * The core keeps the decision and the refusal at every door; the source only
 * answers "which projects does this account belong to, and in which role",
 * synchronously, from the plugin's own data, with groups already resolved (a
 * project named twice keeps the highest role). A source that throws gives no
 * membership. One source at a time, released when the plugin unloads.
 *
 * The first `register` switches the install to members-only, for good: from
 * then on an account reaches a project only as its owner, a member, a holder of
 * `projects:access:all` or a superadmin, and a source that goes away reopens
 * nothing. A plugin that takes over an install where every account saw every
 * project gives the existing accounts their memberships BEFORE registering.
 */
export type PluginProjectMembershipSource = {
    register(fn: (userId: string) => readonly PluginProjectGrant[]): PluginProjectMembershipHandle;
    /** What each role allows, read from the core: an editor shows it instead of copying it. */
    roles(): Readonly<Record<PluginProjectRole, readonly PluginProjectAction[]>>;
    /** How the core decides `userId`'s access to `project` now (a superadmin account reads `operator`). */
    access(userId: string, project: string): PluginProjectAccess;
    /** Whether the install is members-only (a source registered once). */
    enforced(): boolean;
};
/** A workspace: a named group of projects. */
export type PluginWorkspace = Readonly<{
    slug: string;
    name: string;
    color: string | null;
    leadAgent: string | null;
    /** Slugs of the projects it holds. */
    projects: readonly string[];
}>;
export type PluginProjectInput = {
    /** Letters, digits, dots, dashes, underscores; ≤ 64 characters. */
    slug: string;
    name?: string;
    /** `#RRGGBB`; derived from the name when omitted. In `update`, an empty string puts it back on that colour. */
    color?: string;
    /** An emoji or short code (32 characters at most), or a picture uploaded to the
     *  daemon (`/api/uploads/projects/…`); a web address is refused (`invalid`). */
    icon?: string;
    /** An EXISTING workspace (matched ignoring case), unless `createWorkspace`. */
    workspace?: string;
    /** Absolute path of an existing directory on the host. */
    cwd?: string;
    speech?: string;
    /** `client` | `perso` — free text, empty clears. */
    kind?: string;
    status?: string;
    /** Create `workspace` when it does not exist yet. Default false. */
    createWorkspace?: boolean;
};
/**
 * Fields of `PluginProjectInput` to change; an empty string clears `workspace`, `speech`, `icon`, `kind`,
 * and puts `color` back on the colour drawn from the name. A field left out keeps its value.
 */
export type PluginProjectPatch = Partial<Omit<PluginProjectInput, 'slug' | 'cwd'>> & {
    /** Accepted only while the project has no working directory yet. */
    cwd?: string;
};
/** What the daemon cannot use of a write, without refusing it (a superadmin's cwd). */
export type PluginProjectWarning = Readonly<{
    field: 'cwd';
    code: string;
    path: string;
    message: string;
}>;
export type PluginProjectWrite = Readonly<{
    project: PluginProject;
    warnings: readonly PluginProjectWarning[];
}>;
/** What a task role is run by: the agent plus its optional LLM choice. */
export type PluginRoleSpec = Readonly<{
    agent: string;
    backend?: string | null;
    model?: string | null;
    permissionMode?: string | null;
}>;
export type PluginRoleInput = {
    agent: string;
    backend?: string;
    model?: string;
    /** `default`, `acceptEdits`, `plan` or `auto`; anything higher is a superadmin's. */
    permissionMode?: string;
};
export type PluginProjectRoles = Readonly<Partial<Record<TaskRole, PluginRoleSpec>>>;
/** `invalid` (input), `not_found` (no such project, or it is not visible),
 *  `forbidden` (not this plugin's project, or a refusal of the caller's rights). */
export type PluginProjectErrorCode = 'invalid' | 'not_found' | 'forbidden';
export type PluginProjectEventKind = 'project_created' | 'project_updated';
/** Who wrote the project: `user` (account id), `agent` (name), `plugin` (plugin id), `system` (`id: null`). */
export type PluginProjectOrigin = ProjectEventOrigin;
export type PluginProjectCreatedEvent = Readonly<{
    kind: 'project_created';
    slug: string;
    project: PluginProject;
    origin: PluginProjectOrigin;
}>;
export type PluginProjectUpdatedEvent = Readonly<{
    kind: 'project_updated';
    slug: string;
    /** The fields written (`name`, `workspace`…), or `roles` for a role pin. */
    changed: readonly string[];
    project: PluginProject;
    origin: PluginProjectOrigin;
}>;
export type PluginProjectEvent = PluginProjectCreatedEvent | PluginProjectUpdatedEvent;
export type PluginProjectEventMap = {
    project_created: PluginProjectCreatedEvent;
    project_updated: PluginProjectUpdatedEvent;
};
export type PluginProjectEventHandler = (ev: PluginProjectEvent) => void | Promise<void>;
