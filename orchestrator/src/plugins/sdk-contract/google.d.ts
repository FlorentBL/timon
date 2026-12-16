// Generated from packages/sdk/src/contract/google.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
/**
 * Public plugin types of `ctx.google` (API 22): Gmail, Calendar and Drive of
 * the Google accounts connected to Timon, reached through Google's own remote
 * MCP servers, the daemon in between.
 *
 * The access token never leaves the daemon: a plugin names an account and a
 * tool, the daemon adds the token, calls Google and hands back what Google
 * answered, marked as Google content with its expiry.
 */
/** A Google service Timon reaches through its remote MCP server. */
export type PluginGoogleService = 'gmail' | 'calendar' | 'drive';
/**
 * Which path of Google's MCP server a call uses. `v1self` serves no tool that
 * needs the person's confirmation (no sending, no deletion); `v1` serves them
 * all, each sensitive one behind a confirmation Google asks for during the call.
 */
export type PluginGoogleEndpoint = 'v1' | 'v1self';
/**
 * A scope a plugin may declare, in Google's short form (the part after
 * `https://www.googleapis.com/auth/`). Only the scopes on Timon's consent
 * screen: never `mail.google.com/`, `gmail.settings.basic` nor `drive`.
 */
export type PluginGoogleScope = 'gmail.readonly' | 'gmail.compose' | 'gmail.modify' | 'calendar.calendarlist.readonly' | 'calendar.events.freebusy' | 'calendar.events.readonly' | 'calendar.events' | 'drive.readonly' | 'drive.file';
/** `reconnect_required`: Google no longer accepts Timon's access; a new consent fixes it. */
export type PluginGoogleAccountState = 'connected' | 'reconnect_required';
/**
 * A Google account this plugin was granted. An account the person never
 * granted to this plugin is not listed: its address stays unknown to it.
 */
export type PluginGoogleAccount = Readonly<{
    /** Opaque and stable. Never Google's own account id. */
    id: string;
    email: string;
    state: PluginGoogleAccountState;
    /** Every scope Google granted Timon on this account. */
    grantedScopes: readonly PluginGoogleScope[];
    /**
     * The scopes this plugin may use now: declared in its manifest, granted to
     * it by the person, and granted by Google. Empty while `reconnect_required`.
     */
    scopes: readonly PluginGoogleScope[];
    /** The services at least one tool of which this plugin may call now. */
    services: readonly PluginGoogleService[];
}>;
/**
 * Asks for a consent: to connect an account, to complete its scopes, or to
 * grant it to this plugin. `scopes` defaults to every scope the manifest
 * declares and may only name declared ones.
 */
export type PluginGoogleScopeRequest = {
    /** The account to connect or complete; Google preselects it. Omitted, the person picks one. */
    email?: string;
    scopes?: PluginGoogleScope[];
};
/**
 * `url`: the consent to open in a browser on the machine that runs Timon
 * (Google only sends the browser back to `127.0.0.1`); `null` when the account
 * already grants this plugin every scope asked, in which case `account` says so.
 * Once the person consents, the account is granted to this plugin for the
 * scopes asked, and `google.account.changed` follows.
 */
export type PluginGoogleConsent = Readonly<{
    url: string | null;
    account: PluginGoogleAccount | null;
}>;
/**
 * A confirmation Google asks the person for during a `v1` call (sending a
 * mail, deleting an event). Its text comes from Google and names recipients,
 * subjects, files: show it as it is, never to anyone but the account's owner.
 */
export type PluginGoogleElicitation = Readonly<{
    id: string;
    account: string;
    server: PluginGoogleService;
    tool: string;
    message: string;
    mode: 'form' | 'url';
    /** The fields Google asks for (JSON Schema of flat properties), `mode: 'form'` only. */
    requestedSchema: Readonly<Record<string, unknown>> | null;
    /** The page to open, `mode: 'url'` only. */
    url: string | null;
    /** After this time (ms) the daemon answers `cancel` by itself. */
    expiresAt: number;
}>;
/**
 * Told of a confirmation Google asks for. Its job is to SHOW it to the person
 * (through the plugin's browser half): what it returns is ignored, and an
 * accept only counts when the person's own session sends it, through
 * `answerElicitation` in one of this plugin's routes.
 */
export type PluginGoogleElicitationHandler = (request: PluginGoogleElicitation) => void | Promise<void>;
/** The person's answer to a confirmation; `content` only with `accept` of a form. */
export type PluginGoogleElicitationAnswer = {
    action: 'accept' | 'decline' | 'cancel';
    content?: Record<string, string | number | boolean | string[]>;
};
export type PluginGoogleToolCall = {
    /** `PluginGoogleAccount.id`. */
    account: string;
    server: PluginGoogleService;
    /** Default `v1self`. `v1` needs a person able to confirm (see `callTool`). */
    endpoint?: PluginGoogleEndpoint;
    /** A tool of Google's MCP server, by its name (`search_threads`, `create_draft`…). */
    tool: string;
    args?: Record<string, unknown>;
    /** The mission this call serves, when an agent asked for it: the retention purge follows it. */
    missionId?: string;
    /** Shows Google's confirmations to the person (`v1` only). */
    onElicitation?: PluginGoogleElicitationHandler;
    signal?: AbortSignal;
};
/**
 * What Google's MCP server answered (`CallToolResult`), marked as Google
 * content. A tool-level failure comes back here with `isError: true`, not as
 * a throw. Content derived from it must be dropped by `expires_at` at the
 * latest, and at once when the account is `removed`.
 */
export type PluginGoogleToolResult = Readonly<{
    content: readonly unknown[];
    structuredContent?: Readonly<Record<string, unknown>>;
    isError: boolean;
    source: 'google';
    account: string;
    /** ms since the epoch: Google's data retention limit (30 days at most). */
    expires_at: number;
}>;
/**
 * Codes of the errors `ctx.google` throws (`err.code`):
 *
 * - `invalid`: a malformed argument;
 * - `unavailable`: no Google client in this build, the vault off, or the connector module off;
 * - `not_connected`: unknown or disconnected account, or one this plugin was never granted;
 * - `reconnect_required`: Google no longer accepts Timon's access to the account;
 * - `scope_missing`: a scope the tool needs is declared but not granted
 *   (`details.missing`, `details.consentUrl` to fix it);
 * - `forbidden`: the scope is not in the manifest, or the caller may not use this account;
 * - `tool_not_allowed`: a tool Timon never serves, or one `v1self` does not serve;
 * - `elicitation_unavailable`: `v1` while nobody can confirm (a job or an
 *   unattended mission);
 * - `upstream`: Google failed or could not be reached (`details.status`), never its body.
 */
export type PluginGoogleErrorCode = 'invalid' | 'unavailable' | 'not_connected' | 'reconnect_required' | 'scope_missing' | 'forbidden' | 'tool_not_allowed' | 'elicitation_unavailable' | 'upstream';
/** What a `ctx.google` error carries besides its `code` and English `message`. */
export type PluginGoogleErrorDetails = Readonly<{
    service?: PluginGoogleService;
    /** `scope_missing`: the scopes to obtain. */
    missing?: readonly PluginGoogleScope[];
    /** `scope_missing`: the consent that grants them to this plugin, as `requestScopes` returns it. */
    consentUrl?: string | null;
    /** `upstream`: Google's HTTP status, when it answered. */
    status?: number;
}>;
/** How an account changed: `removed` means its Google data must be dropped now. */
export type PluginGoogleAccountChange = 'connected' | 'scopes_changed' | 'reconnect_required' | 'removed';
export type PluginGoogleAccountChangedEvent = Readonly<{
    kind: 'google.account.changed';
    account: string;
    change: PluginGoogleAccountChange;
}>;
/** Daily: drop what this plugin derived from the account's Google data before `cutoff` (ms). */
export type PluginGoogleRetentionDueEvent = Readonly<{
    kind: 'google.retention.due';
    account: string;
    cutoff: number;
}>;
/** Google events a plugin with `google:use` and `events:subscribe` listens to; only for accounts granted to it. */
export type PluginGoogleEventKind = 'google.account.changed' | 'google.retention.due';
export type PluginGoogleEventMap = {
    'google.account.changed': PluginGoogleAccountChangedEvent;
    'google.retention.due': PluginGoogleRetentionDueEvent;
};
/** `ctx.google`, permission `google:use` (sensitive). */
export type PluginGoogle = {
    /** The accounts granted to this plugin, sorted by email. */
    accounts(): Promise<PluginGoogleAccount[]>;
    /** The granted account with this address (case-insensitive), or `undefined`. */
    account(email: string): Promise<PluginGoogleAccount | undefined>;
    /** A consent that connects, completes or grants an account (see `PluginGoogleConsent`). */
    requestScopes(request?: PluginGoogleScopeRequest): Promise<PluginGoogleConsent>;
    /** Calls a tool of Google's MCP server with the account's token, which the plugin never sees. */
    callTool(call: PluginGoogleToolCall): Promise<PluginGoogleToolResult>;
    /**
     * The person's answer to a confirmation this plugin was shown. `accept`
     * only counts in a request a signed-in person made (a session, never a
     * token, a job or a mission), for a confirmation of their own account;
     * `decline` and `cancel` are always taken. `false` when the confirmation
     * is closed or unknown.
     */
    answerElicitation(id: string, answer: PluginGoogleElicitationAnswer): Promise<boolean>;
};
/** The manifest's `google` block: the scopes the plugin may ask for, and why (shown at install). */
export type PluginGoogleDecl = {
    scopes: PluginGoogleScope[];
    why?: string | undefined;
};
