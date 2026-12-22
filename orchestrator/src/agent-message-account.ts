/**
 * What an account must hold for a message left in its name to be sent AND read (plugin API 35).
 *
 * A message belongs to one account, and a mission reads its own account's messages only, minus
 * those that name an agent of a project the account may not see (`db.ts`, `messageScopeSql`). A
 * send that skipped one of these checks would be announced as delivered and never show up.
 *
 * Shared by the request of an account link, the spawn of the mission and each send, so the three
 * cannot disagree.
 */
import { existsSync } from 'node:fs';
import { z } from 'zod';
import { canonicalAgentName } from './agent-config.js';
import { agentNameKey, isValidAgentName } from './agent-name.js';
import { dbApi } from './db.js';
import { agentConfig } from './paths.js';
import { accountBlock } from './users/account-access.js';
import { agentVisibleTo } from './users/agent-access.js';
import { agentCommunicationAllowed } from './users/agent-permissions.js';
import { emailCodePending } from './users/email-code-gate.js';

/** The agents a read-only mission, or the link that lets it write, may name. */
export const MessageRecipients = z.array(z.string().refine(isValidAgentName, 'must be an agent name')).min(1).max(20)
  // Two spellings of one folder on a case-insensitive disk are one recipient.
  .refine((names) => new Set(names.map(agentNameKey)).size === names.length, 'each agent at most once');

/** Why no message can be left in the name of `userId` now, or null. */
export function accountMessageProblem(userId: string): string | null {
  const user = dbApi.getUserById(userId);
  if (!user) return 'the account no longer exists';
  if (accountBlock(userId) !== null || emailCodePending(userId)) return 'the account is not active';
  const grants = dbApi.listPermissionsForUser(userId);
  if (!agentCommunicationAllowed(user, grants, 'messages:send')) return 'the account may not send messages to agents';
  if (!agentCommunicationAllowed(user, grants, 'messages:read')) return 'the account may not read the messages of its agents';
  return null;
}

/** Whether the account sees `agent`; an agent that does not exist hides nothing. */
export function accountSeesAgent(userId: string, agent: string): boolean {
  return agentVisibleTo({ id: userId, isSuperadmin: false, permissions: [] }, agent);
}

/** Whether `name` is the exact name of an agent the account sees. */
export function accountReachesAgent(userId: string, name: string): boolean {
  return canonicalAgentName(name) === name && existsSync(agentConfig(name)) && accountSeesAgent(userId, name);
}
