/**
 * The `messages.send` action of an account link (API 35): a read-only mission of
 * the plugin leaves a message that belongs to the link's account, for the
 * agents its holder accepted and no other (`read-only-messages.ts`).
 *
 * The mission itself keeps its owner, the plugin, and its rights. Only the
 * message changes hands, and only through a link that is checked here twice: at
 * the spawn, so the plugin hears why, and at each send, so a revocation, a
 * disabled account or a withdrawn right stops the next message.
 */
import { randomUUID } from 'node:crypto';
import { accountMessageProblem } from '../agent-message-account.js';
import { dbApi } from '../db.js';
import {
  accountLinkActor, agentsOf, assertAccountLinkMaySend, dropAccountLinkOp, forgetOldAccountLinkOps, getAccountLinkRow,
  PluginAccountLinkError, reserveAccountLinkOp, settleAccountLinkOp, type AccountLinkRow,
} from './account-links-store.js';

/** The link `linkId` of `pluginId`, able to leave a message for every agent of `to` now, or the refusal. */
export function messageLink(pluginId: string, linkId: string, to: readonly string[]): AccountLinkRow {
  const link = getAccountLinkRow(linkId);
  // A link of another plugin answers like one that does not exist.
  if (!link || link.plugin_id !== pluginId) throw new PluginAccountLinkError('link_not_found', 'no link of this plugin has this id');
  const user = accountLinkActor(link, 'messages.send');
  const agents = agentsOf(link);
  const outside = to.filter((name) => !agents.includes(name));
  if (outside.length) throw new PluginAccountLinkError('action_not_granted', `the link does not allow writing to ${outside.join(', ')}`);
  const problem = accountMessageProblem(user.id);
  if (problem) throw new PluginAccountLinkError('account_right_missing', problem);
  return link;
}

/**
 * Runs `send` for `missionId` through the link: under its hourly ceiling, and in the audit log of
 * its account, refused or not. `send` is given the account the message must belong to.
 */
export function sendThroughLink(
  origin: { pluginId: string; missionId: string; linkId: string; to: string }, send: (userId: string) => void,
): void {
  const { pluginId, missionId, linkId, to } = origin;
  const audit = (userId: string, action: string, detail = ''): void => {
    dbApi.insertAuditLog({ userId, actor: `plugin:${pluginId}`, action, target: `link:${linkId} mission:${missionId} agent:${to}${detail}`, ip: null });
  };
  try {
    const link = messageLink(pluginId, linkId, [to]);
    assertAccountLinkMaySend(link);
    forgetOldAccountLinkOps();
    const key = `message:${randomUUID()}`;
    reserveAccountLinkOp({ link_id: link.id, key, action: 'messages.send', input_hash: '', at: Date.now() });
    try {
      send(link.user_id);
    } catch (err) {
      dropAccountLinkOp(link.id, key);
      throw err;
    }
    settleAccountLinkOp(link.id, key, { to });
    audit(link.user_id, 'plugin.account_link.messages.send');
  } catch (err) {
    if (err instanceof PluginAccountLinkError && err.code !== 'link_not_found') {
      const holder = getAccountLinkRow(linkId)?.user_id;
      if (holder) audit(holder, 'plugin.account_link.messages.send.refused', ` code:${err.code}`);
    }
    throw err;
  }
}
