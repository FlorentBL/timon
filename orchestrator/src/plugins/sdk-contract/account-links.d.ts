// Generated from packages/sdk/src/contract/account-links.ts by packages/sdk/scripts/gen-daemon-contract.mjs: do not edit.
/**
 * Acting for a confirmed local account (API 31): the bounded door a plugin that
 * serves other machines (a fleet, a federation) goes through to answer, stop,
 * talk to and start work on THIS machine for one of its accounts, without that
 * person being signed in here.
 */
import type { PluginMissionSendResult } from './missions.js';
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
 * - `kanban.add` — open a task owned by the account.
 */
export type PluginAccountLinkAction = 'questions.resolve' | 'missions.send' | 'missions.kill' | 'missions.spawn' | 'kanban.add';
/** `ctx.accountLinks.confirm` input. */
export type PluginAccountLinkInput = {
    /** The local account the link acts for. */
    userId: string;
    /**
     * What the link stands for in the plugin, for instance a peer key and a
     * remote account: 1 to 200 printable characters, never a secret. One
     * active link per account and subject: confirming again replaces it with a
     * new id, and the previous one answers `link_revoked`.
     */
    subject: string;
    /** At least one action, each once. */
    actions: readonly PluginAccountLinkAction[];
    /** Lifetime in whole days, 1 to 90. Past it, the link answers `link_expired`. */
    days: number;
};
/**
 * `active` acts; the others refuse with the matching code. `suspended` is an
 * active link whose account can no longer act here (disabled, deleted,
 * suspended by the licence, or no longer allowed to use this plugin): it acts
 * again once the account does, until it expires.
 */
export type PluginAccountLinkStatus = 'active' | 'expired' | 'revoked' | 'suspended';
/** A link as the plugin that holds it reads it back. */
export type PluginAccountLink = {
    id: string;
    userId: string;
    subject: string;
    actions: PluginAccountLinkAction[];
    status: PluginAccountLinkStatus;
    /** The superadmin who confirmed it. */
    confirmedBy: string;
    confirmedAt: number;
    expiresAt: number;
    revokedAt: number | null;
};
/**
 * Why a link refused. `invalid`: the input is not what the contract accepts
 * (an unknown field, such as `model`, included). `forbidden`: the caller may
 * not do this (see `confirm`), or the plugin is not signed. `link_not_found`:
 * no link of this plugin has this id. `link_expired`, `link_revoked`: as named.
 * `account_inactive`: the account cannot act here now. `action_not_granted`:
 * the link does not carry this action. `account_right_missing`: the account
 * itself lacks the right (`missions:spawn`, `kanban:write`).
 */
export type PluginAccountLinkErrorCode = 'invalid' | 'forbidden' | 'link_not_found' | 'link_expired' | 'link_revoked' | 'account_inactive' | 'action_not_granted' | 'account_right_missing';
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
 * checks the link again (not revoked, not expired, carrying the action), the
 * account (active, allowed to use this plugin, holding the right), and the
 * manifest permission the same action needs elsewhere: `questions:answer`,
 * `missions:control` (`send`, `kill`), `missions:spawn`, `kanban:write`.
 *
 * Only the account's OWN rows are reached, whatever else it may read: a
 * mission it does not own answers `not_found`, like one that does not exist.
 * Errors of the action itself are those of the matching facade
 * (`PluginQuestionError`, `PluginMissionError`, `PluginTaskError`).
 */
export type PluginAccountActions = {
    questions: {
        resolve(questionId: string, answer: PluginQuestionAnswer): Promise<PluginQuestionResolution>;
    };
    missions: {
        spawn(input: PluginLinkedMissionInput): Promise<string>;
        send(missionId: string, text: string): Promise<PluginMissionSendResult>;
        kill(missionId: string): Promise<{
            outcome: 'killed' | 'closed';
        }>;
    };
    kanban: {
        add(input: PluginLinkedTaskInput): Promise<PluginTask>;
    };
};
/** `ctx.accountLinks` (see `PluginContext`). */
export type PluginAccountLinks = {
    confirm(input: PluginAccountLinkInput): Promise<PluginAccountLink>;
    /** This plugin's links, newest first, at most 500. */
    list(): Promise<PluginAccountLink[]>;
    get(linkId: string): Promise<PluginAccountLink | undefined>;
    /** `true` when the link was active and is now revoked. */
    revoke(linkId: string): Promise<boolean>;
    actFor(linkId: string): PluginAccountActions;
};
