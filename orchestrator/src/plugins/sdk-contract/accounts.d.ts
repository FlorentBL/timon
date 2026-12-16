// Generated from packages/sdk/src/contract/accounts.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
export type AccountState = 'active' | 'cooldown' | 'reauth';
export type PluginAccountUser = {
    id: string;
    email: string;
    name: string;
    status: 'active' | 'disabled' | 'invited';
    isSuperadmin: boolean;
    createdAt: number;
    lastLoginAt: number | null;
};
export type PluginBackendAccount = {
    id: string;
    /** What `agents` and tasks name: `<backend>@<account>`. */
    instance: string;
    backend: string;
    name: string;
    ownerUserId: string | null;
    state: AccountState;
    /** Accounts the owner shared it with. */
    grantedTo: string[];
};
/** An account created by the account provider, as the core stored it. */
export type PluginProvisionedAccount = {
    id: string;
    email: string;
    name: string;
    status: 'active' | 'invited';
    /**
     * API 31 — `true` when `provision` finished a creation that an earlier call
     * of the same operation started (see `PluginAccountOperation`), instead of
     * creating the account. Absent otherwise, and on an older host.
     */
    resumed?: boolean;
};
/**
 * API 31 — the administrative gesture a call belongs to. One gesture (an
 * invitation issued then accepted, a member moved between groups) writes
 * several audit lines, in the core and in the plugin's own database: the same
 * `operationId` on each tells which belong together and whether an
 * interrupted gesture finished. 1 to 64 letters, digits, `.`, `_`, `:` or `-`,
 * chosen by the plugin (the id of its invitation, of its job). Never a secret
 * nor something derived from one: the invitation's token or its hash are not
 * an operation id. Ignored by an older host, where the argument does not exist.
 */
export type PluginAccountOperation = {
    operationId?: string;
};
/**
 * API 31 — a value an audit line may keep: a short string (200 characters at
 * most), a finite number, a boolean, `null`, or a list of at most 100 short
 * strings (ids of groups, of roles).
 */
export type PluginAuditValue = string | number | boolean | null | string[];
/**
 * API 31 — what changed, kept on the audit line: `before` and `after`, each at
 * most 32 fields named like identifiers, the whole at most 8 KB. A field whose
 * name says secret (`password`, `token`, `code`, `hash`, `key`, `secret`,
 * `cookie`, `credential`, `salt`, `otp`, `pin`… in any case or spelling) is
 * refused with the call. Never put a credential under another name: every
 * superadmin reads the log, and backups copy it.
 */
export type PluginAuditDetail = PluginAccountOperation & {
    before?: Record<string, PluginAuditValue>;
    after?: Record<string, PluginAuditValue>;
};
/** API 31 — which lines `auditLog` returns, newest first. */
export type PluginAuditQuery = {
    /** 1 to 1000, default 200; applied after the filters. */
    limit?: number;
    /** Only the lines of this operation. */
    operationId?: string;
    /** Only the lines about this target (`user:<id>`), as written. */
    target?: string;
};
export type PluginProvisionInput = {
    email: string;
    name: string;
    /** Hashed by the core; the plugin never handles a password hash. At least 8 characters. */
    password: string;
    /** `active` (default) or `invited`. */
    status?: 'active' | 'invited';
};
/** An account as the account provider reads it: never a credential. */
export type PluginProviderAccount = {
    id: string;
    email: string;
    name: string;
    status: 'active' | 'disabled' | 'invited';
    isSuperadmin: boolean;
    createdAt: number;
    lastLoginAt: number | null;
    /**
     * API 27 — the address still waits for its mailed code: nobody proved they
     * read it. Absent on an older host.
     */
    emailUnverified?: boolean;
};
/**
 * What the account provider may change on an account that is not a superadmin.
 * `password` is hashed by the core and closes the account's other sessions;
 * `status: 'disabled'` closes them all; `active` re-checks the licence.
 */
export type PluginProviderAccountPatch = {
    name?: string;
    password?: string;
    status?: 'active' | 'disabled';
};
export type PluginAccountChange = {
    userId: string;
    status: 'active' | 'disabled' | 'invited';
    previous: 'active' | 'disabled' | 'invited';
};
/** The core's former account tables, which the multi-user plugin migrates into its own database. */
export type PluginLegacyAccountTable = 'roles' | 'role_permissions' | 'user_roles' | 'groups' | 'group_roles' | 'user_groups' | 'invitations';
/** The request of a plugin route, as far as opening a session needs it. */
export type PluginSessionRequest = {
    header(name: string): string | undefined;
};
/** The response of a plugin route, as far as opening a session needs it. */
export type PluginSessionResponse = {
    setHeader(name: string, value: string | number | readonly string[]): unknown;
};
/**
 * API 15 — the account provider (`ctx.accountProvider`, sensitive permission
 * `accounts:provision`, signed or bundled plugins only). The way an account other
 * than the first superadmin comes to exist: the core runs the creation (licence
 * quota, unique e-mail, its own password hash) and opens the session (its own
 * cookie). One plugin at a time holds it: the first to call it, until unloaded.
 */
export type PluginAccountProvider = {
    /**
     * Creates an account. Never a superadmin. Refused beyond what the licence allows.
     * Audited as `user.create`, with the person behind the request when there is one.
     *
     * API 31 — `options.operationId` ties the creation to its gesture. Called
     * again with the same operation for the same e-mail, while nobody ever signed
     * in to that account, it finishes the creation instead of refusing a
     * duplicate: the name, password and status given now replace the first ones,
     * the account's sessions close, the line is `user.create.resume`, and the
     * result says `resumed: true`. That is how a gesture cut after the account
     * existed (the plugin's own write failed) is retried. Any other existing
     * e-mail is still a `duplicate`.
     */
    provision(input: PluginProvisionInput, options?: PluginAccountOperation): PluginProvisionedAccount;
    /** Every account of the install, superadmins included, oldest first. */
    list(): PluginProviderAccount[];
    get(userId: string): PluginProviderAccount | undefined;
    /** The e-mail is compared the way the core stores it: trimmed, lower case. */
    findByEmail(email: string): PluginProviderAccount | undefined;
    /**
     * Changes an account that is not a superadmin; a superadmin is refused whole.
     * Each change is one audit line: `user.rename` and `user.enable` / `user.disable`
     * keep the value before and after (API 31), `user.set_password` only says it changed.
     * API 31 — `options.operationId` is written on those lines.
     */
    update(userId: string, patch: PluginProviderAccountPatch, options?: PluginAccountOperation): PluginProviderAccount;
    /**
     * Opens a browser session for an active account that is not a superadmin, as a login would.
     * An account whose address was never confirmed by its mailed code (every account
     * `provision` creates) gets a session limited to confirming it: until the code is in,
     * that account reaches only the core's email-verification routes, even after a new sign-in.
     * Audited as `session.open`; from API 31 the line says whether the session is
     * limited (`after.emailConfirmationRequired`) and carries `options.operationId`.
     */
    openSession(userId: string, req: PluginSessionRequest, res: PluginSessionResponse, options?: PluginAccountOperation): void;
    /**
     * Reads one of the core's former account tables, whole, to migrate it into the
     * plugin's own database: a closed list, read only, for the holder only. The rows
     * come from the file the core wrote them to when they left its schema; `[]` on
     * an install that never had them.
     */
    readLegacy(table: PluginLegacyAccountTable): Record<string, unknown>[];
    /**
     * Writes an audit line in the plugin's name (`plugin:<id>`), for the account of
     * the current request when there is one. An action and a target.
     *
     * API 31 — `detail` adds the gesture's `operationId` and what changed
     * (`before` / `after`, e.g. `{ groups: [...] }`), never a secret: see
     * `PluginAuditDetail`. A detail that breaks its rules refuses the whole call
     * (`invalid`), so nothing half-written reaches the log.
     */
    audit(action: string, target?: string | null, detail?: PluginAuditDetail): void;
    /**
     * The latest lines of the install's audit log, newest first (1 to 1000, default 200).
     * API 31 — a `PluginAuditQuery` narrows them to one operation or one target;
     * a number is still the limit.
     */
    auditLog(query?: number | PluginAuditQuery): PluginAuditEntry[];
    /** Called when an account's status changes (disabled, enabled again). Returns the unsubscribe. */
    onAccountChanged(fn: (change: PluginAccountChange) => void): () => void;
    /**
     * API 20 — serves the people directory (`GET /api/users/directory`): who a
     * superadmin can name as the owner of a shared subscription account, or share
     * it with. Absent on an older host: test `typeof` or declare 20.
     *
     * The core keeps the route and its access check (a superadmin, or the daemon
     * token), calls `fn` synchronously on each request, then keeps only the entries
     * whose `id` is an existing account, once each, as `{ id, name }`: a name that
     * is not a non-empty string of at most 200 characters is replaced by the
     * account's own. The core answers from its accounts table when `fn` throws,
     * returns something other than an array, or when no directory is served.
     * A new call replaces the previous one; the returned function stops serving it.
     * Released with the provider when the plugin unloads.
     */
    serveDirectory(fn: (viewer: PluginDirectoryViewer) => readonly PluginDirectoryEntry[]): () => void;
    /**
     * API 27 — confirms the address of an account that is not a superadmin, for when its
     * mailed code cannot arrive (an offline install, the mail service down): the
     * account's sessions stop being limited to confirming it. Offer it to a
     * superadmin only, as a person's gesture. Already confirmed: nothing changes.
     * Timon's mail service is not told, so a password reset by email stays refused
     * for that address until its owner confirms it with a code. Audited as
     * `user.email_confirmed_by_admin`. Absent on an older host: test `typeof` or declare 27.
     * API 31 — `options.operationId` is written on that line.
     */
    confirmEmail(userId: string, options?: PluginAccountOperation): PluginProviderAccount;
};
/** Who reads the directory: the account behind the request, `null` when the request carries none. */
export type PluginDirectoryViewer = {
    userId: string | null;
};
/** One person of the directory: an id and a display name, nothing else. */
export type PluginDirectoryEntry = {
    id: string;
    name: string;
};
/** One line of the install's audit log. `actor` names a non-human caller (`plugin:<id>`, `daemon`). */
export type PluginAuditEntry = {
    id: string;
    at: number;
    userId: string | null;
    actor: string | null;
    action: string;
    target: string | null;
    /** API 31 — the gesture the line belongs to; `null` when none was given. Absent on an older host. */
    operationId?: string | null;
    /** API 31 — the values before the change, when the line kept them. */
    before?: Record<string, PluginAuditValue>;
    /** API 31 — the values after the change, when the line kept them. */
    after?: Record<string, PluginAuditValue>;
};
/** A right the core checks somewhere, as a role editor offers it. */
export type PluginPermissionAction = {
    /** First segment of `permission`: how an editor groups the checkboxes. */
    domain: string;
    permission: string;
    label: string;
    /** Set only for a module that can be switched off: the editor cards it under that plugin. */
    pluginId?: string;
};
/**
 * API 16 — actions that are levels of one thing (the Providers screen): an
 * editor offers ONE choice instead of a checkbox per action. Options go from
 * the widest to the narrowest; the current one is the first whose `grants`
 * the role holds, the last (no grant) otherwise. Picking one removes the
 * grants of the others and adds its own. Its actions are in `actions` too.
 */
export type PluginPermissionChoice = {
    /** Stable: an editor may key its translations on it (`providers`). */
    key: string;
    label: string;
    description: string;
    options: {
        key: string;
        label: string;
        description: string;
        grants: string[];
    }[];
};
/** Every right of this install: the core's checks, then the surfaces and plugins that are active. */
export type PluginPermissionCatalog = {
    actions: PluginPermissionAction[];
    plugins: {
        id: string;
        name: string;
        kind: string[];
        tier: string | null;
    }[];
    /** API 16. Absent from an older host: an editor then shows the actions as checkboxes. */
    choices: PluginPermissionChoice[];
};
export type PluginPermissionSourceHandle = {
    /** Forgets the cached rights of one account, or of every account: call it after a role or a group changed. */
    invalidate(userId?: string): void;
};
/**
 * API 31 — why a list of rights allows a request or not, as the core's own
 * evaluator reads it (`ctx.permissionSource.explain`).
 */
export type PluginPermissionExplanation = {
    /** The request, as given. */
    request: string;
    /** What the core answers for an account that holds exactly this list (not a superadmin). */
    allowed: boolean;
    /** Grants of the list that cover the request (`*`, `plugins:*`, `missions:read:all` for `missions:read`), trimmed, once each, in list order. */
    grantedBy: string[];
    /** Denies of the list that block it, with their leading `-`, once each, in list order. Any one of them refuses the request. */
    deniedBy: string[];
    /** Entries of the list the core skips because they are not rights. */
    ignored: string[];
};
/**
 * API 15 — the source of the accounts' rights (`ctx.permissionSource`, sensitive
 * permission `accounts:permissions-source`, signed plugins only). The core keeps
 * the evaluation; the source only answers "which rights does this account
 * hold", synchronously, from the plugin's own data. A source that throws grants
 * nothing. One source at a time; it is released when the plugin unloads.
 */
export type PluginPermissionSource = {
    register(fn: (userId: string) => readonly string[]): PluginPermissionSourceHandle;
    /** The rights a role may grant on this install, read live: a module switched off drops out. */
    catalog(): PluginPermissionCatalog;
    /**
     * API 31 — explains how the core's evaluator answers `request` for an
     * account holding `grants` (the list flattened from its roles and groups):
     * wildcards, `own` and `:all` scopes, a deny that wins. Pure: it reads no
     * account and no database, only the list it is given, so a role editor shows
     * effective rights without copying the evaluator. A superadmin holds every
     * right without going through it. Needs no registered source.
     *
     * At most 5000 grants of at most 200 characters each; a request that is not
     * a right (empty, spaces, a deny `-x`) and any other input are refused with
     * an `invalid` error. Absent on an older host: test `typeof` or declare 31.
     */
    explain(grants: readonly string[], request: string): PluginPermissionExplanation;
    /** API 31 — `explain` for up to 1000 requests at once, in their order: one reading of the list. */
    explainAll(grants: readonly string[], requests: readonly string[]): PluginPermissionExplanation[];
};
