// Generated from packages/sdk/src/contract/account-links.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
/**
 * Acting for a local account that accepted it (API 33): the bounded door a
 * plugin that serves other machines goes through to answer, stop, talk to and
 * start work on THIS machine for one of its accounts, without that person being
 * signed in here.
 *
 * The plugin asks (`request`), Timon shows the request to the account's holder
 * in its own screens, and only the holder accepts or declines it. The plugin
 * never writes an active link, and never receives the click that accepts one.
 */
import type { PluginMissionSendResult, PluginRemoteOrigin } from './missions.js';
import type { PluginQuestionAnswer, PluginQuestionResolution } from './questions.js';
import type { PluginTask, PluginTaskInput } from './tasks.js';
/**
 * What a link lets the plugin do for its account. Nothing else is reachable
 * through a link: no read, no edit, no deletion, no administration.
 *
 * - `questions.resolve` — answer a question (`question`, `kanban_plan`) one
 *   of the account's own missions waits on;
 * - `missions.send` / `missions.kill` — talk to, or stop, one of the
 *   account's own missions;
 * - `missions.spawn` — start a mission owned by the account;
 * - `kanban.add` — open a task owned by the account;
 * - `messages.send` (API 35) — let a read-only mission leave messages, owned
 *   by the account, in the inbox of the link's `agents` and of no other. It
 *   has no method in `PluginAccountActions`: only a spawn names it
 *   (`readOnly: { agentMessages: { accountLink } }`).
 */
export type PluginAccountLinkAction = 'questions.resolve' | 'missions.send' | 'missions.kill' | 'missions.spawn' | 'kanban.add' | 'messages.send';
/** `ctx.accountLinks.request` input: what the holder is asked to accept. */
export type PluginAccountLinkRequest = {
    /** The local account the link would act for. */
    userId: string;
    /**
     * What the link stands for in the plugin, for instance a peer key and a
     * remote account: 1 to 200 printable characters, never a secret. One active
     * link per account and subject: accepting a new request replaces the active
     * one with a new id, and the previous one answers `link_revoked`.
     */
    subject: string;
    /** At least one action, each once. */
    actions: readonly PluginAccountLinkAction[];
    /**
     * API 35 — with `messages.send`, and only then: the exact names of the agents
     * the link may write to, 1 to 20, without duplicates, each one the account
     * can see. The holder is shown this list; changing it takes a new request.
     * Not combinable with `remote`.
     */
    agents?: readonly string[];
    /** Lifetime in whole days, 1 to 90, counted from the acceptance. */
    days: number;
    /**
     * One sentence shown to the holder, 1 to 300 printable characters. Timon
     * shows it as a quote of the plugin, never as the description of an action:
     * the actions are worded by Timon.
     */
    reason?: string;
    /**
     * The link serves another machine (API 32). Every mission and task it
     * starts is then a remote one: Timon refuses it with
     * `remote_execution_refused` where this machine cannot fence it strictly.
     * The caller of an action can neither drop nor change it.
     */
    remote?: PluginRemoteOrigin;
    /** Ceilings of this link; each may only lower Timon's own (see `PluginAccountLinkLimits`). */
    limits?: PluginAccountLinkLimits;
};
/**
 * What one link may do per sliding hour, and at once. Timon's ceilings are
 * the defaults: 20 starts (`missions.spawn` and `kanban.add` together), 60
 * messages (`missions.send` and `messages.send` together), 3 live missions it started. A request may only
 * lower them; a higher value is `invalid`. Past a ceiling, an action is
 * refused with `quota_exceeded` and has no effect.
 */
export type PluginAccountLinkLimits = {
    spawnsPerHour?: number;
    sendsPerHour?: number;
    runningMissions?: number;
};
/**
 * Options of an action that starts or says something. `idempotencyKey` is
 * required: 8 to 128 printable characters, unique per link and per call the
 * plugin means to make once. Within 24 hours, a call that reuses a key has no
 * effect and is refused with `duplicate`; the error carries the first call's
 * result in `result` when the input was the same (a replay), and none when it
 * differed (a key reused by mistake).
 */
export type PluginAccountActionOptions = {
    idempotencyKey: string;
};
/**
 * `pending`: asked, not answered yet; it acts on nothing and expires after
 * 24 hours. `active` acts. `suspended`: an accepted link that cannot act now
 * because the plugin is inactive (disabled, or no longer covered by the
 * licence) or the account is (disabled, suspended by the licence, no longer
 * allowed to use this plugin); it acts again when the cause goes, until it
 * expires. `expired` and `revoked` are final; a declined request is `revoked`.
 */
export type PluginAccountLinkStatus = 'pending' | 'active' | 'suspended' | 'expired' | 'revoked';
/**
 * Why a link is `revoked` or `suspended`, for a clear message on the plugin's
 * side.
 *
 * Revoked: `declined` (the holder refused the request), `holder` (the holder
 * revoked it), `superadmin` (an administrator revoked it), `plugin` (the plugin
 * revoked it, or replaced a request it had not seen answered), `replaced` (the
 * holder accepted a newer link for the same subject), `plugin_removed`.
 *
 * Suspended: `plugin_inactive`, `account_inactive`, `plugin_access_withdrawn`.
 */
export type PluginAccountLinkEndReason = 'declined' | 'holder' | 'superadmin' | 'plugin' | 'replaced' | 'plugin_removed' | 'plugin_inactive' | 'account_inactive' | 'plugin_access_withdrawn';
/** A link as the plugin that holds it reads it back. */
export type PluginAccountLink = {
    id: string;
    userId: string;
    subject: string;
    actions: PluginAccountLinkAction[];
    /** API 35 — the agents `messages.send` may write to; empty without that action. */
    agents: string[];
    status: PluginAccountLinkStatus;
    /** Lifetime asked, in days, counted from the acceptance. */
    days: number;
    /** The sentence the plugin gave with its request, or `null`. */
    reason: string | null;
    /** The account that made the request: the holder, or an administrator for them. */
    requestedBy: string;
    requestedAt: number;
    /** The holder, once they accepted; `null` before. */
    acceptedBy: string | null;
    acceptedAt: number | null;
    /** When a `pending` request lapses, or when an accepted link ends. */
    expiresAt: number;
    revokedAt: number | null;
    /** Why the link is `revoked` or `suspended`; `null` otherwise. */
    reasonCode: PluginAccountLinkEndReason | null;
    /** The machine the link serves, or `null` for local work. */
    remote: PluginRemoteOrigin | null;
    /** The ceilings in force, Timon's defaults filled in. */
    limits: Required<PluginAccountLinkLimits>;
};
/**
 * Why a link refused. `invalid`: the input is not what the contract accepts
 * (an unknown field, such as `model`, included). `forbidden`: the caller may
 * not do this (see `request`), the plugin is not signed, or the operator has
 * not approved the plugin's spawns (`missions.spawn`, `kanban.add`).
 * `link_not_found`: no link of this plugin has this id; a link of another
 * plugin answers the same. `link_pending`: the holder has not accepted it.
 * `link_expired`, `link_revoked`: as named, final. `link_suspended`: the
 * plugin is inactive. `account_inactive`: the account cannot act here now
 * (disabled, suspended by the licence, or no longer allowed to use this
 * plugin): the link reads `suspended` meanwhile. `action_not_granted`: the
 * link does not carry this action, or not for this agent.
 * `account_right_missing`: the account itself lacks the right
 * (`missions:spawn`, `kanban:write`, writing to agents), or has no
 * subscription to run the agent on (a link never borrows someone else's).
 * `quota_exceeded`: too many requests wait for an answer, a ceiling of the
 * link is reached, or the plugin's own spawn quota is; nothing happened.
 * `duplicate`: the idempotency key was already used on this link (see
 * `PluginAccountActionOptions`); nothing happened.
 */
export type PluginAccountLinkErrorCode = 'invalid' | 'forbidden' | 'link_not_found' | 'link_pending' | 'link_expired' | 'link_revoked' | 'link_suspended' | 'account_inactive' | 'action_not_granted' | 'account_right_missing' | 'quota_exceeded' | 'duplicate';
/**
 * The error a link refuses with. The class lives in the daemon, so a plugin
 * cannot `instanceof` it: it tells it by `name`, then reads `code`.
 *
 * ```ts
 * try {
 *   await ctx.accountLinks.actFor(linkId).missions.spawn(input, { idempotencyKey });
 * } catch (err) {
 *   const e = err as PluginAccountLinkError;
 *   if (e.name === 'PluginAccountLinkError' && e.code === 'duplicate' && 'result' in e) return e.result as string;
 *   throw err;
 * }
 * ```
 */
export interface PluginAccountLinkError extends Error {
    readonly name: 'PluginAccountLinkError';
    readonly code: PluginAccountLinkErrorCode;
    /**
     * `duplicate` only: what the first call with the same key and the same
     * input returned. Absent when that input differed, or the first call is
     * still running.
     */
    readonly result?: unknown;
}
/**
 * A mission started for the account. The agent runs with its own
 * configuration: the caller chooses no model, backend, permission mode, tool,
 * skill or MCP server (an extra field is `invalid`). `readOnly` only narrows.
 */
export type PluginLinkedMissionInput = {
    agent: string;
    mission: string;
    /** Display name, at most 200 characters. */
    title?: string;
    /** See `PluginMissionSpawnOverrides.readOnly`. */
    readOnly?: boolean;
};
/**
 * A task opened for the account, owned by it and run with the configuration
 * of its agent and project role: no model, backend, permission mode, tool,
 * skill, MCP server, fallback, pipeline or mirror (an extra field is
 * `invalid`). It goes through the project's review chain like any task.
 */
export type PluginLinkedTaskInput = Pick<PluginTaskInput, 'title' | 'description' | 'type' | 'project' | 'priority' | 'scheduledAt' | 'base' | 'deps' | 'groupId'> & {
    agent: string;
};
/**
 * The actions of one link, from `ctx.accountLinks.actFor(linkId)`. Every call
 * checks the link again (accepted, not revoked, expired or suspended, carrying
 * the action), the account (active, allowed to use this plugin, holding the
 * right), and the manifest permission the same action needs elsewhere:
 * `questions:answer`, `missions:control` (`send`, `kill`), `missions:spawn`,
 * `kanban:write`.
 *
 * Only the account's OWN rows are reached, whatever else it may read: a
 * mission it does not own answers `not_found`, like one that does not exist.
 * Errors of the action itself are those of the matching facade
 * (`PluginQuestionError`, `PluginMissionError`, `PluginTaskError`), among them
 * `remote_execution_refused` for the work of a `remote` link.
 *
 * A mission or task started here belongs to the account, carries
 * `account_link: <linkId>` in its source, and stops (mission) or is held
 * (task) while the plugin is inactive, like the plugin's own work.
 */
export type PluginAccountActions = {
    questions: {
        resolve(questionId: string, answer: PluginQuestionAnswer): Promise<PluginQuestionResolution>;
    };
    missions: {
        spawn(input: PluginLinkedMissionInput, opts: PluginAccountActionOptions): Promise<string>;
        send(missionId: string, text: string, opts: PluginAccountActionOptions): Promise<PluginMissionSendResult>;
        kill(missionId: string): Promise<{
            outcome: 'killed' | 'closed';
        }>;
    };
    kanban: {
        add(input: PluginLinkedTaskInput, opts: PluginAccountActionOptions): Promise<PluginTask>;
    };
};
/** `ctx.accountLinks` (see `PluginContext`). */
export type PluginAccountLinks = {
    /**
     * Asks the holder of `userId` to accept a link; returns it `pending`. Only
     * in a request a person made from a browser session of this machine, for
     * their own account, or by an administrator for another account (the holder
     * still accepts). A job, a public route, a paired device, a mission's token
     * and the daemon token are refused with `forbidden`. At most 20 requests of
     * a plugin, and 3 for one account, wait at once (`quota_exceeded`); a new
     * request for the same account and subject replaces the one still waiting.
     */
    request(input: PluginAccountLinkRequest): Promise<PluginAccountLink>;
    /** This plugin's links, newest first, at most 500. */
    list(): Promise<PluginAccountLink[]>;
    get(linkId: string): Promise<PluginAccountLink | undefined>;
    /** `true` when the link was pending or accepted and is now revoked. */
    revoke(linkId: string): Promise<boolean>;
    actFor(linkId: string): PluginAccountActions;
};
/**
 * The lifecycle of this plugin's links (`ctx.events.on`, `events:subscribe`
 * and `accounts:act-for`): accepted or declined by the holder, revoked, and
 * suspended or resumed when the plugin stops or starts being active. Only the
 * plugin that holds the link hears of it, so it need not poll.
 */
export type PluginAccountLinkEventKind = 'account_link_accepted' | 'account_link_declined' | 'account_link_revoked' | 'account_link_suspended' | 'account_link_resumed';
export type PluginAccountLinkEvent = {
    kind: PluginAccountLinkEventKind;
    linkId: string;
    userId: string;
    subject: string;
    /** Why it was revoked or suspended; `null` for an acceptance or a resumption. */
    reasonCode: PluginAccountLinkEndReason | null;
};
export type PluginAccountLinkEventMap = {
    [K in PluginAccountLinkEventKind]: PluginAccountLinkEvent & {
        kind: K;
    };
};
