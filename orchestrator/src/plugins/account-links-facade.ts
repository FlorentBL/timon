/**
 * `ctx.accountLinks` (API 33, sensitive `accounts:act-for`, signed plugins
 * only): a plugin that serves other machines acts here for ONE local account,
 * with nobody signed in, after that account's holder accepted it.
 *
 * Why a door of its own rather than a delegated session: a session would hand
 * the plugin everything the account may do, for as long as it lives, to anyone
 * the plugin lets through. A link is the opposite on each point:
 *
 *  - it names its account, its subject (what the link stands for in the
 *    plugin) and a closed list of actions, and lasts 1 to 90 days;
 *  - the plugin only ASKS (`request`, a `pending` row). The holder accepts or
 *    declines through the core's own routes (`account-links-routes.ts`), from
 *    a browser session of this machine; an administrator cannot accept for
 *    them, and nothing the plugin serves receives that click;
 *  - each action is checked again at every call: link accepted, live, not
 *    suspended and carrying the action, account active and allowed to use the
 *    plugin, the account's own right where the routes ask for one, the
 *    plugin's manifest permission;
 *  - each action reaches the account's OWN rows only (`scopedDb` with a
 *    viewer that is never a superadmin and never holds an `:all` grant), and
 *    goes through the same facade a request would (`questionsFor`,
 *    `missionControlFor`, `tasksFor`, the spawn of `context.ts`), so every
 *    refusal of those facades holds;
 *  - nothing is substituted: the plugin's `user()` / `caller()` do not change,
 *    writes carry `origin: { kind: 'plugin', id }`, and every action lands in
 *    the audit log under the account, with `plugin:<id>` as actor.
 *
 * The caller of the current call lends nothing. A public route (anonymous to
 * the core: the plugin authenticated its peer itself), a job or an event
 * handler may act; a request carried by a mission's token or the daemon token,
 * or made for another account, may not.
 */
import { z } from 'zod';
import { dbApi, type DbViewer, type UserRow } from '../db.js';
import { userAllows } from '../users/permissions.js';
import {
  currentPluginCaller, currentPluginOwnerUserId, currentPluginUser, inPluginRequest, pluginCallBySession,
} from './als.js';
import {
  ACCOUNT_LINK_ACTIONS, ACCOUNT_LINK_MAX_DAYS, accountLinkAccountProblem, accountLinkStatus, actionsOf,
  getAccountLinkRow, insertAccountLinkRequest, listAccountLinkRows, PluginAccountLinkError, projectAccountLink,
  revokeAccountLink, type AccountLinkRow,
} from './account-links-store.js';
import { assertReadOnlySpawn, type ScopedMissionControl, type MissionControlCallerScope } from './missions-facade.js';
import { assertSpawnAllowed } from './policy.js';
import type { QuestionCallerScope, ScopedQuestions } from './questions-facade.js';
import type { ScopedTasks, TaskCallerScope } from './tasks-facade.js';
import type { PluginPermission } from './manifest.js';
import type { PluginMissionInput } from './sdk-contract/missions.js';
import type { PluginTask } from './sdk-contract/tasks.js';

import type {
  PluginAccountActions, PluginAccountLinkAction, PluginAccountLinks, PluginLinkedMissionInput, PluginLinkedTaskInput,
} from './sdk-contract/account-links.js';
export type {
  PluginAccountActions, PluginAccountLink, PluginAccountLinkAction, PluginAccountLinkEndReason,
  PluginAccountLinkErrorCode, PluginAccountLinkRequest, PluginAccountLinks, PluginAccountLinkStatus,
  PluginLinkedMissionInput, PluginLinkedTaskInput,
} from './sdk-contract/account-links.js';
export { ACCOUNT_LINK_ACTIONS, ACCOUNT_LINK_MAX_DAYS, PluginAccountLinkError } from './account-links-store.js';

/** The manifest permission each action needs, the same one its facade needs elsewhere. */
const MANIFEST_PERMISSION: Record<PluginAccountLinkAction, PluginPermission> = {
  'questions.resolve': 'questions:answer',
  'missions.send': 'missions:control',
  'missions.kill': 'missions:control',
  'missions.spawn': 'missions:spawn',
  'kanban.add': 'kanban:write',
};

/** The account's right the matching route asks for; the others are bounded by ownership alone, as on the routes. */
const ACCOUNT_RIGHT: Partial<Record<PluginAccountLinkAction, string>> = {
  'missions.spawn': 'missions:spawn',
  'kanban.add': 'kanban:write',
};

/**
 * The rights the linked viewer may carry, enumerated so that a wildcard or a
 * `:all` grant of the account never widens what a link reaches to other
 * people's rows.
 */
const LINKED_VIEWER_RIGHTS = ['missions:spawn', 'missions:read', 'missions:stop', 'kanban:read', 'kanban:write', 'agents:communicate'] as const;

const LINK_ID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
// Printable, single line: the subject and the reason are shown to the holder and the subject is written in the audit log.
const PRINTABLE = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u;

const requestSchema = z.strictObject({
  userId: z.string().min(1).max(200),
  subject: z.string().trim().min(1).max(200).regex(PRINTABLE, 'must be printable, on one line'),
  actions: z.array(z.enum(ACCOUNT_LINK_ACTIONS)).min(1).max(ACCOUNT_LINK_ACTIONS.length)
    .refine((list) => new Set(list).size === list.length, 'each action at most once'),
  days: z.number().int().min(1).max(ACCOUNT_LINK_MAX_DAYS),
  reason: z.string().trim().min(1).max(300).regex(PRINTABLE, 'must be printable, on one line').optional(),
});

// Strict: a field the contract does not offer (`model`, `backend`, `allow`,
// `permissionMode`, `extraMcp`…) is refused, never silently dropped.
const missionInputSchema = z.strictObject({
  agent: z.string().trim().min(1).max(100),
  mission: z.string().min(1).max(100_000).refine((s) => s.trim().length > 0, 'must not be blank'),
  title: z.string().max(200).optional(),
  readOnly: z.boolean().optional(),
});

const taskInputSchema = z.strictObject({
  title: z.string(),
  agent: z.string(),
  description: z.string().nullable().optional(),
  type: z.string().optional(),
  project: z.string().nullable().optional(),
  priority: z.number().optional(),
  scheduledAt: z.number().nullable().optional(),
  base: z.string().nullable().optional(),
  deps: z.array(z.string()).max(200).optional(),
  groupId: z.string().max(200).nullable().optional(),
});

function parsed<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const detail = result.error.issues.map((i) => `${i.path.join('.') || what} ${i.message}`).join('; ');
  throw new PluginAccountLinkError('invalid', `invalid ${what}: ${detail}`);
}

export type AccountLinkHost = {
  missions: { spawn(input: PluginMissionInput & { channel: string; ownerUserId?: string | null }): Promise<string> };
  tasks?: { open(scope: TaskCallerScope): ScopedTasks };
  questions?: { open(scope: QuestionCallerScope): ScopedQuestions };
  missionControl?: { open(scope: MissionControlCallerScope): ScopedMissionControl };
};

export function createAccountLinksFacade(opts: {
  pluginId: string;
  /** Signed or shipped with the product: an unsigned plugin never acts for an account. */
  trusted: boolean;
  /** The manifest check every facade starts with (composition included). */
  assert(permission: PluginPermission): void;
  host: AccountLinkHost;
}): PluginAccountLinks {
  const { pluginId, host } = opts;
  const actor = `plugin:${pluginId}`;

  const enter = (): void => {
    opts.assert('accounts:act-for');
    if (!opts.trusted) throw new PluginAccountLinkError('forbidden', 'only a signed plugin may act for an account');
  };

  const row = (linkId: unknown): AccountLinkRow | undefined => {
    if (!LINK_ID.safeParse(linkId).success) return undefined;
    const found = getAccountLinkRow(linkId as string);
    return found?.plugin_id === pluginId ? found : undefined;
  };

  /** Who acts for whom: the caller lends nothing, but may not turn one account's link against another. */
  const callerMayUse = (link: AccountLinkRow): void => {
    const caller = currentPluginCaller();
    if (caller?.kind === 'mission' || caller?.kind === 'service') {
      throw new PluginAccountLinkError('forbidden', 'a mission\'s token or the daemon token never acts through an account link');
    }
    const owner = currentPluginOwnerUserId(pluginId);
    if (owner && owner !== actor && owner !== link.user_id) {
      throw new PluginAccountLinkError('forbidden', 'this call is made for another account');
    }
  };

  /** The link, accepted, live and carrying `action`, and the account behind it as the facades must see it. */
  const resolve = (linkId: string, action: PluginAccountLinkAction): { link: AccountLinkRow; user: UserRow; viewer: DbViewer } => {
    enter();
    opts.assert(MANIFEST_PERMISSION[action]);
    const link = row(linkId);
    if (!link) throw new PluginAccountLinkError('link_not_found', 'no link of this plugin has this id');
    callerMayUse(link);
    const { status, reasonCode } = accountLinkStatus(link);
    if (status === 'revoked') throw new PluginAccountLinkError('link_revoked', 'the link was revoked');
    if (status === 'expired') throw new PluginAccountLinkError('link_expired', 'the link expired: the plugin must ask again');
    if (status === 'pending') throw new PluginAccountLinkError('link_pending', 'the account\'s holder has not accepted the link');
    if (status === 'suspended' && reasonCode === 'plugin_inactive') {
      throw new PluginAccountLinkError('link_suspended', 'the link is suspended while the plugin is inactive');
    }
    if (!actionsOf(link).includes(action)) throw new PluginAccountLinkError('action_not_granted', `the link does not allow \`${action}\``);
    const user = dbApi.getUserById(link.user_id);
    const problem = accountLinkAccountProblem(user, pluginId);
    if (problem || !user) throw new PluginAccountLinkError('account_inactive', problem?.text ?? 'the account no longer exists');
    const grants = dbApi.listPermissionsForUser(user.id);
    const right = ACCOUNT_RIGHT[action];
    if (right && !userAllows(user, grants, right)) {
      throw new PluginAccountLinkError('account_right_missing', `the account lacks \`${right}\``);
    }
    return {
      link, user,
      viewer: { id: user.id, isSuperadmin: false, permissions: LINKED_VIEWER_RIGHTS.filter((r) => userAllows(user, grants, r)) },
    };
  };

  const audit = (userId: string | null, action: string, target: string): void => {
    dbApi.insertAuditLog({ userId, actor, action, target, ip: null });
  };

  const opened = <T>(opener: { open(scope: T): unknown } | undefined, what: string): { open(scope: T): unknown } => {
    if (!opener) throw new Error(`${what} host unavailable`);
    return opener;
  };

  const actFor = (linkId: string): PluginAccountActions => Object.freeze({
    questions: Object.freeze({
      async resolve(questionId: string, answer: Parameters<ScopedQuestions['resolve']>[1]) {
        const { link, user, viewer } = resolve(linkId, 'questions.resolve');
        const questions = opened(host.questions, 'Questions').open({ pluginId, viewer }) as ScopedQuestions;
        const out = questions.resolve(questionId, answer);
        audit(user.id, 'plugin.account_link.questions.resolve', `link:${link.id} question:${out.id}`);
        return out;
      },
    }),
    missions: Object.freeze({
      async spawn(input: PluginLinkedMissionInput) {
        const { link, user } = resolve(linkId, 'missions.spawn');
        const clean = parsed(missionInputSchema, input, 'mission');
        await assertReadOnlySpawn(clean.agent, { readOnly: clean.readOnly });
        // Nobody here answers for the mission: the plugin's spawn approval and quota, like a job.
        assertSpawnAllowed(pluginId, Date.now(), 'ctx.accountLinks.missions.spawn');
        const missionId = await host.missions.spawn({
          agent: clean.agent,
          mission: clean.mission,
          ...(clean.title !== undefined ? { title: clean.title } : {}),
          ...(clean.readOnly !== undefined ? { readOnly: clean.readOnly } : {}),
          meta: { account_link: link.id },
          channel: actor,
          ownerUserId: user.id,
        });
        audit(user.id, 'plugin.account_link.missions.spawn', `link:${link.id} mission:${missionId}`);
        return missionId;
      },
      async send(missionId: string, text: string) {
        const { link, user, viewer } = resolve(linkId, 'missions.send');
        const control = opened(host.missionControl, 'Mission control').open({ pluginId, viewer, transcript: false }) as ScopedMissionControl;
        const out = await control.send(missionId, text);
        audit(user.id, 'plugin.account_link.missions.send', `link:${link.id} mission:${missionId}`);
        return out;
      },
      async kill(missionId: string) {
        const { link, user, viewer } = resolve(linkId, 'missions.kill');
        const control = opened(host.missionControl, 'Mission control').open({ pluginId, viewer, transcript: false }) as ScopedMissionControl;
        const out = await control.kill(missionId);
        audit(user.id, 'plugin.account_link.missions.kill', `link:${link.id} mission:${missionId}`);
        return out;
      },
    }),
    kanban: Object.freeze({
      async add(input: PluginLinkedTaskInput): Promise<PluginTask> {
        const { link, user, viewer } = resolve(linkId, 'kanban.add');
        const clean = parsed(taskInputSchema, input, 'task');
        const tasks = opened(host.tasks, 'Task').open({
          pluginId, viewer, ownerUserId: user.id, job: false,
          // Nobody here answers for the task: it is a deferred spawn, under the plugin's approval and quota.
          unattended: true, superadmin: false, projects: [],
        }) as ScopedTasks;
        const task = tasks.create(clean);
        audit(user.id, 'plugin.account_link.kanban.add', `link:${link.id} task:${task.id}`);
        return task;
      },
    }),
  });

  return {
    async request(input) {
      enter();
      // A person in front of this machine's browser: the holder sees the card
      // at once, and no job, peer or token fills someone's inbox with requests.
      const by = currentPluginUser();
      const caller = currentPluginCaller();
      if (!inPluginRequest() || !pluginCallBySession() || !by || caller?.kind === 'mission' || caller?.kind === 'service') {
        throw new PluginAccountLinkError('forbidden', 'a link is requested in a request a person made from a browser session of this machine');
      }
      const requester = dbApi.getUserById(by.id);
      if (!requester || requester.status !== 'active') throw new PluginAccountLinkError('forbidden', 'the requesting account is not active');
      const clean = parsed(requestSchema, input, 'link request');
      if (clean.userId !== requester.id && !requester.is_superadmin) {
        throw new PluginAccountLinkError('forbidden', 'a person requests a link for their own account; only an administrator asks for another');
      }
      const problem = accountLinkAccountProblem(dbApi.getUserById(clean.userId), pluginId);
      if (problem) throw new PluginAccountLinkError('account_inactive', problem.text);
      const created = insertAccountLinkRequest({
        pluginId, userId: clean.userId, subject: clean.subject, actions: clean.actions, days: clean.days,
        reason: clean.reason ?? null, requestedBy: requester.id,
      });
      audit(requester.id, 'plugin.account_link.request', `link:${created.id} user:${clean.userId}`);
      return projectAccountLink(created);
    },

    async list() {
      enter();
      const now = Date.now();
      return listAccountLinkRows({ pluginId }).map((r) => projectAccountLink(r, now));
    },

    async get(linkId) {
      enter();
      const found = row(linkId);
      return found ? projectAccountLink(found) : undefined;
    },

    async revoke(linkId) {
      enter();
      const found = row(linkId);
      if (!found) return false;
      const changed = revokeAccountLink(found, 'plugin');
      if (changed) {
        const owner = currentPluginOwnerUserId(pluginId);
        audit(owner && owner !== actor ? owner : null, 'plugin.account_link.revoke', `link:${found.id} user:${found.user_id}`);
      }
      return changed;
    },

    actFor(linkId) {
      // Checked here for an early, clear refusal; every action checks everything again.
      enter();
      return actFor(linkId);
    },
  };
}
