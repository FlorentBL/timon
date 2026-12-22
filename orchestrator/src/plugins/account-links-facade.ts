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
 *
 * What starts or says something (`missions.spawn`, `missions.send`,
 * `kanban.add`) is bounded three times, and refused with no effect past any
 * of them: the link's own ceilings (`limits`, per sliding hour and live
 * missions), the plugin's spawn approval and quota (`pluginPolicy.spawn`),
 * the account's own subscription. It also takes an idempotency key: a call
 * relayed twice from the network acts once (`plugin_account_link_ops`). A
 * link that serves another machine (`remote`) makes every mission and task it
 * starts a remote one, whatever the caller asks.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { loadConfig } from '../agent-config.js';
import { accountMessageProblem, accountReachesAgent, accountSeesAgent, MessageRecipients } from '../agent-message-account.js';
import { messageLink } from './account-link-messages.js';
import { dbApi, type DbViewer, type UserRow } from '../db.js';
import { parseRemoteOrigin } from '../remote-origin.js';
import { userAllows } from '../users/permissions.js';
import {
  currentPluginCaller, currentPluginOwnerUserId, currentPluginUser, inPluginRequest, pluginCallBySession,
} from './als.js';
import {
  ACCOUNT_LINK_ACTIONS, ACCOUNT_LINK_LIMITS, ACCOUNT_LINK_MAX_DAYS, ACCOUNT_LINK_QUOTA_WINDOW_MS,
  accountLinkAccountProblem, accountLinkActor, assertAccountLinkMaySend, countAccountLinkOps, dropAccountLinkOp,
  findAccountLinkOp, getAccountLinkRow, insertAccountLinkRequest, limitsOf, listAccountLinkRows, liveAccountLinkMissions,
  PluginAccountLinkError, projectAccountLink, remoteOf, reserveAccountLinkOp, revokeAccountLink, settleAccountLinkOp,
  type AccountLinkRow,
} from './account-links-store.js';
import {
  assertMayLaunchOn, assertReadOnlySpawn, assertRemoteSpawn, PluginMissionError,
  type ScopedMissionControl, type MissionControlCallerScope,
} from './missions-facade.js';
import { assertSpawnAllowed, assertSpawnApproved, PluginPolicyError } from './policy.js';
import type { QuestionCallerScope, ScopedQuestions } from './questions-facade.js';
import { PluginTaskError, type ScopedTasks, type TaskCallerScope } from './tasks-facade.js';
import type { PluginPermission } from './manifest.js';
import type { PluginMissionInput } from './sdk-contract/missions.js';
import type { PluginTask } from './sdk-contract/tasks.js';

import type {
  PluginAccountActionOptions, PluginAccountActions, PluginAccountLinkAction, PluginAccountLinks, PluginLinkedMissionInput,
  PluginLinkedTaskInput,
} from './sdk-contract/account-links.js';
export type {
  PluginAccountActionOptions, PluginAccountActions, PluginAccountLink, PluginAccountLinkAction, PluginAccountLinkEndReason,
  PluginAccountLinkErrorCode, PluginAccountLinkLimits, PluginAccountLinkRequest, PluginAccountLinks, PluginAccountLinkStatus,
  PluginLinkedMissionInput, PluginLinkedTaskInput,
} from './sdk-contract/account-links.js';
export { ACCOUNT_LINK_ACTIONS, ACCOUNT_LINK_LIMITS, ACCOUNT_LINK_MAX_DAYS, PluginAccountLinkError } from './account-links-store.js';

/** The manifest permission each action needs, the same one its facade needs elsewhere. */
const MANIFEST_PERMISSION: Record<PluginAccountLinkAction, PluginPermission> = {
  'questions.resolve': 'questions:answer',
  'missions.send': 'missions:control',
  'missions.kill': 'missions:control',
  'missions.spawn': 'missions:spawn',
  'kanban.add': 'kanban:write',
  'messages.send': 'messages:send',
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
  remote: z.strictObject({ machine: z.string() })
    .refine((r) => parseRemoteOrigin(r) !== null, 'must name a printable machine of at most 200 characters').optional(),
  // Only lowers Timon's ceilings: a higher value is refused, never silently cut.
  limits: z.strictObject({
    spawnsPerHour: z.number().int().min(1).max(ACCOUNT_LINK_LIMITS.spawnsPerHour).optional(),
    sendsPerHour: z.number().int().min(1).max(ACCOUNT_LINK_LIMITS.sendsPerHour).optional(),
    runningMissions: z.number().int().min(1).max(ACCOUNT_LINK_LIMITS.runningMissions).optional(),
  }).optional(),
  agents: MessageRecipients.optional(),
}).refine((r) => r.actions.includes('messages.send') === (r.agents !== undefined), {
  path: ['agents'], message: 'goes with the action `messages.send`, which needs it',
}).refine((r) => r.agents === undefined || r.remote === undefined, {
  path: ['agents'], message: 'cannot be combined with `remote`',
});

const optionsSchema = z.strictObject({
  idempotencyKey: z.string().min(8).max(128).regex(PRINTABLE, 'must be printable, on one line'),
});

/** The same input hashes the same whatever the order its fields were given in. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical((value as Record<string, unknown>)[k])]));
  }
  return value;
}
const inputHash = (action: PluginAccountLinkAction, input: unknown): string =>
  createHash('sha256').update(JSON.stringify(canonical({ action, input }))).digest('hex');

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

type LinkingPlugin = {
  pluginId: string;
  /** Signed or shipped with the product: an unsigned plugin never acts for an account. */
  trusted: boolean;
  /** The manifest check every facade starts with (composition included). */
  assert(permission: PluginPermission): void;
};

function assertMayLink(plugin: LinkingPlugin): void {
  plugin.assert('accounts:act-for');
  if (!plugin.trusted) throw new PluginAccountLinkError('forbidden', 'only a signed plugin may act for an account');
}

/** Who acts for whom: the caller lends nothing, but may not turn one account's link against another. */
function assertCallerMayUse(pluginId: string, link: AccountLinkRow): void {
  const caller = currentPluginCaller();
  if (caller?.kind === 'mission' || caller?.kind === 'service') {
    throw new PluginAccountLinkError('forbidden', 'a mission\'s token or the daemon token never acts through an account link');
  }
  const owner = currentPluginOwnerUserId(pluginId);
  if (owner && owner !== `plugin:${pluginId}` && owner !== link.user_id) {
    throw new PluginAccountLinkError('forbidden', 'this call is made for another account');
  }
}

/**
 * The account the messages of a read-only mission will belong to, settled before
 * the mission exists (`readOnly: { agentMessages }`, API 35): the link's, else
 * the caller's. A job without a link is refused: an agent reads the messages of
 * the account it works for, and no account would hold these. `sender` is the
 * agent that runs the mission: an account that may not see it reads nothing of it.
 */
export function assertMessagesHaveReader(
  plugin: LinkingPlugin, sender: string, messages: { to: readonly string[]; accountLink?: string },
): void {
  let account = currentPluginOwnerUserId(plugin.pluginId);
  if (messages.accountLink !== undefined) {
    assertMayLink(plugin);
    const link = messageLink(plugin.pluginId, messages.accountLink, messages.to);
    assertCallerMayUse(plugin.pluginId, link);
    account = link.user_id;
  }
  if (!account || account.startsWith('plugin:')) {
    throw new PluginMissionError('forbidden',
      'no account would hold the messages of this mission: name an `accountLink` that carries `messages.send`, or spawn it from a person\'s request');
  }
  if (!accountSeesAgent(account, sender)) {
    throw new PluginMissionError('forbidden', `the account the messages are for does not see the agent ${sender}`);
  }
}

export function createAccountLinksFacade(opts: LinkingPlugin & { host: AccountLinkHost }): PluginAccountLinks {
  const { pluginId, host } = opts;
  const actor = `plugin:${pluginId}`;

  const enter = (): void => assertMayLink(opts);

  const row = (linkId: unknown): AccountLinkRow | undefined => {
    if (!LINK_ID.safeParse(linkId).success) return undefined;
    const found = getAccountLinkRow(linkId as string);
    return found?.plugin_id === pluginId ? found : undefined;
  };

  const callerMayUse = (link: AccountLinkRow): void => assertCallerMayUse(pluginId, link);

  /** The link, accepted, live and carrying `action`, and the account behind it as the facades must see it. */
  const resolve = (linkId: string, action: PluginAccountLinkAction): { link: AccountLinkRow; user: UserRow; viewer: DbViewer } => {
    enter();
    opts.assert(MANIFEST_PERMISSION[action]);
    const link = row(linkId);
    if (!link) throw new PluginAccountLinkError('link_not_found', 'no link of this plugin has this id');
    callerMayUse(link);
    const user = accountLinkActor(link, action);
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

  /**
   * A business refusal of a link this plugin holds is written down under its
   * account, like a success: the holder sees what was tried in their name. An
   * unknown id names nobody and writes nothing.
   */
  const audited = async <T>(linkId: string, action: PluginAccountLinkAction, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      const link = err instanceof PluginAccountLinkError && err.code !== 'link_not_found' ? row(linkId) : undefined;
      if (link) audit(link.user_id, `plugin.account_link.${action}.refused`, `link:${link.id} code:${(err as PluginAccountLinkError).code}`);
      throw err;
    }
  };

  /** Nobody here answers for the work: the plugin's spawn approval, then its quota, each refused with its own code. */
  const spawnApproved = (via: string): void => {
    try {
      assertSpawnApproved(pluginId, via);
    } catch (err) {
      if (err instanceof PluginPolicyError) throw new PluginAccountLinkError('forbidden', err.message);
      throw err;
    }
  };

  const overCeiling = (link: AccountLinkRow, action: PluginAccountLinkAction, now: number): void => {
    const limits = limitsOf(link);
    const since = now - ACCOUNT_LINK_QUOTA_WINDOW_MS;
    if (action === 'missions.send') return assertAccountLinkMaySend(link, now);
    if (countAccountLinkOps(link.id, ['missions.spawn', 'kanban.add'], since) >= limits.spawnsPerHour) {
      throw new PluginAccountLinkError('quota_exceeded', `this link starts at most ${limits.spawnsPerHour} missions or tasks per hour`);
    }
    if (action === 'missions.spawn' && liveAccountLinkMissions(link.id) >= limits.runningMissions) {
      throw new PluginAccountLinkError('quota_exceeded', `this link runs at most ${limits.runningMissions} missions at once`);
    }
  };

  /**
   * Runs `effect` once per idempotency key. From the lookup of the key to its
   * reservation nothing awaits, so a replay arriving meanwhile finds the key
   * taken; a failed effect frees it and leaves no count behind.
   */
  const once = async <T>(link: AccountLinkRow, action: PluginAccountLinkAction, opts: unknown, input: unknown, effect: () => Promise<T>): Promise<T> => {
    const { idempotencyKey: key } = parsed(optionsSchema, opts, 'options');
    const hash = inputHash(action, input);
    const now = Date.now();
    const seen = findAccountLinkOp(link.id, key, now);
    if (seen) {
      if (seen.result_json === null) throw new PluginAccountLinkError('duplicate', 'a call with this key is still running on this link');
      if (seen.action !== action || seen.input_hash !== hash) {
        throw new PluginAccountLinkError('duplicate', 'this key was already used on this link for another call');
      }
      throw new PluginAccountLinkError('duplicate', 'this call was already made with this key: `result` is what it returned',
        { result: JSON.parse(seen.result_json) as unknown });
    }
    overCeiling(link, action, now);
    reserveAccountLinkOp({ link_id: link.id, key, action, input_hash: hash, at: now });
    try {
      const out = await effect();
      settleAccountLinkOp(link.id, key, out);
      return out;
    } catch (err) {
      dropAccountLinkOp(link.id, key);
      throw err;
    }
  };

  /**
   * The mission runs on the ACCOUNT's subscription (`backends/account-launch.ts`
   * resolves by owner, never by the plugin's spawn approver): refused here,
   * before any row, when it has none, rather than at its first turn.
   */
  const accountMayRun = async (agent: string, userId: string): Promise<void> => {
    let backend: string | undefined;
    try { backend = loadConfig(agent).backend; } catch { return; /* unknown agent: the spawn itself refuses it */ }
    const { resolveLaunchBackend, BackendAccountError } = await import('../backends/account-launch.js');
    if (!backend) {
      const { defaultBackendName } = await import('../backends/index.js');
      try { backend = defaultBackendName(); } catch { return; /* no backend at all: the launch says why */ }
    }
    try {
      resolveLaunchBackend(backend, userId);
    } catch (err) {
      if (err instanceof BackendAccountError) throw new PluginAccountLinkError('account_right_missing', err.message);
      throw err;
    }
  };

  /** A remote link's work is refused up front where this machine cannot fence it strictly. */
  const remoteTaskAllowed = async (link: AccountLinkRow): Promise<void> => {
    if (!remoteOf(link)) return;
    const { remoteExecutionNow } = await import('../resources.js');
    const capability = remoteExecutionNow();
    if (capability.state === 'refused') {
      throw new PluginTaskError('remote_execution_refused', `this machine runs no work another machine causes (${capability.reason}): ${capability.detail}`);
    }
  };

  const actFor = (linkId: string): PluginAccountActions => Object.freeze({
    questions: Object.freeze({
      async resolve(questionId: string, answer: Parameters<ScopedQuestions['resolve']>[1]) {
        return audited(linkId, 'questions.resolve', async () => {
          const { link, user, viewer } = resolve(linkId, 'questions.resolve');
          const questions = opened(host.questions, 'Questions').open({ pluginId, viewer }) as ScopedQuestions;
          const out = questions.resolve(questionId, answer);
          audit(user.id, 'plugin.account_link.questions.resolve', `link:${link.id} question:${out.id}`);
          return out;
        });
      },
    }),
    missions: Object.freeze({
      async spawn(input: PluginLinkedMissionInput, opts: PluginAccountActionOptions) {
        return audited(linkId, 'missions.spawn', async () => {
          const { link, user, viewer } = resolve(linkId, 'missions.spawn');
          const clean = parsed(missionInputSchema, input, 'mission');
          parsed(optionsSchema, opts, 'options');
          await assertReadOnlySpawn(clean.agent, { readOnly: clean.readOnly });
          assertMayLaunchOn(clean.agent, viewer);
          // From the link, never from the caller: the schema refuses a `remote` field.
          const remote = await assertRemoteSpawn(remoteOf(link) ? { remote: remoteOf(link) } : {});
          await accountMayRun(clean.agent, user.id);
          spawnApproved('ctx.accountLinks.missions.spawn');
          return once(link, 'missions.spawn', opts, clean, async () => {
            try {
              assertSpawnAllowed(pluginId, Date.now(), 'ctx.accountLinks.missions.spawn');
            } catch (err) {
              if (err instanceof PluginPolicyError) throw new PluginAccountLinkError('quota_exceeded', err.message);
              throw err;
            }
            let missionId: string;
            try {
              missionId = await host.missions.spawn({
                agent: clean.agent,
                mission: clean.mission,
                ...(clean.title !== undefined ? { title: clean.title } : {}),
                ...(clean.readOnly !== undefined ? { readOnly: clean.readOnly } : {}),
                ...(remote ? { remote } : {}),
                meta: { account_link: link.id },
                channel: actor,
                ownerUserId: user.id,
              });
            } catch (err) {
              const { MissionRemoteExecutionRefusedError } = await import('../resources.js');
              if (err instanceof MissionRemoteExecutionRefusedError) throw new PluginMissionError('remote_execution_refused', err.message);
              throw err;
            }
            audit(user.id, 'plugin.account_link.missions.spawn', `link:${link.id} mission:${missionId}`);
            return missionId;
          });
        });
      },
      async send(missionId: string, text: string, opts: PluginAccountActionOptions) {
        return audited(linkId, 'missions.send', async () => {
          const { link, user, viewer } = resolve(linkId, 'missions.send');
          return once(link, 'missions.send', opts, { missionId, text }, async () => {
            const control = opened(host.missionControl, 'Mission control').open({ pluginId, viewer, transcript: false }) as ScopedMissionControl;
            const out = await control.send(missionId, text);
            audit(user.id, 'plugin.account_link.missions.send', `link:${link.id} mission:${missionId}`);
            return out;
          });
        });
      },
      async kill(missionId: string) {
        return audited(linkId, 'missions.kill', async () => {
          const { link, user, viewer } = resolve(linkId, 'missions.kill');
          const control = opened(host.missionControl, 'Mission control').open({ pluginId, viewer, transcript: false }) as ScopedMissionControl;
          const out = await control.kill(missionId);
          audit(user.id, 'plugin.account_link.missions.kill', `link:${link.id} mission:${missionId}`);
          return out;
        });
      },
    }),
    kanban: Object.freeze({
      async add(input: PluginLinkedTaskInput, opts: PluginAccountActionOptions): Promise<PluginTask> {
        return audited(linkId, 'kanban.add', async () => {
          const { link, user, viewer } = resolve(linkId, 'kanban.add');
          const clean = parsed(taskInputSchema, input, 'task');
          parsed(optionsSchema, opts, 'options');
          await remoteTaskAllowed(link);
          spawnApproved('ctx.accountLinks.kanban.add');
          const remote = remoteOf(link);
          return once(link, 'kanban.add', opts, clean, async () => {
            const tasks = opened(host.tasks, 'Task').open({
              pluginId, viewer, ownerUserId: user.id, job: false,
              // Nobody here answers for the task: it is a deferred spawn, under the plugin's approval and quota.
              unattended: true, superadmin: false, projects: [], accountLink: link.id,
            }) as ScopedTasks;
            let task: PluginTask;
            try {
              task = tasks.create({ ...clean, ...(remote ? { remote: { machine: remote.machine } } : {}) });
            } catch (err) {
              // Approved just above: what the policy still refuses is its quota.
              if (err instanceof PluginTaskError && err.reason === 'spawn_policy') throw new PluginAccountLinkError('quota_exceeded', err.message);
              throw err;
            }
            audit(user.id, 'plugin.account_link.kanban.add', `link:${link.id} task:${task.id}`);
            return task;
          });
        });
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
      if (clean.agents) {
        // The holder must be shown agents that exist and that they know, never a name to be filled later.
        const unreachable = clean.agents.filter((name) => !accountReachesAgent(clean.userId, name));
        if (unreachable.length) throw new PluginAccountLinkError('invalid', `the account reaches no agent named ${unreachable.join(', ')}`);
        const barred = accountMessageProblem(clean.userId);
        if (barred) throw new PluginAccountLinkError('account_right_missing', barred);
      }
      const created = insertAccountLinkRequest({
        pluginId, userId: clean.userId, subject: clean.subject, actions: clean.actions, days: clean.days,
        reason: clean.reason ?? null, requestedBy: requester.id,
        remote: clean.remote ? parseRemoteOrigin(clean.remote) : null, limits: clean.limits ?? null,
        agents: clean.agents ?? null,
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
