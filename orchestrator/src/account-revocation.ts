/**
 * Running missions of an account whose access ended.
 *
 * A mission's token is read at every request, so a disabled or suspended
 * account's agent loses Timon's API at once. Its process does not: a CLI in the
 * middle of a turn keeps editing files, running commands and spending the
 * subscription, in the name of an account that may no longer do anything here.
 * So the process is stopped, like a person would stop it — the conversation
 * stays, and resumes once the account may act again.
 *
 *  - a disabled account's missions stop at once (`stopMissionsOfAccount`, on
 *    the account change) and at every sweep;
 *  - a suspended one's (licence, Multi-user plugin) stop once the suspension
 *    has lasted `SUSPENSION_GRACE_MS`: reloading the Multi-user plugin
 *    releases the accounts for a moment, and that must not kill the work of
 *    every member.
 *
 * The first superadmin is never suspended (`free-access.ts`): a single-account
 * install never loses a mission here.
 */
import { dbApi, type MissionRow } from './db.js';
import { killAgent, type KillOrigin } from './agent.js';
import { accountBlock, type AccountBlock } from './users/account-access.js';
import { isPluginOwner } from './users/api-tokens.js';

export const SUSPENSION_GRACE_MS = 60_000;

type Kill = (missionId: string, origin: KillOrigin) => 'killed' | 'closed' | 'not_found';

/** First sweep that found each suspended account with work running. */
const suspendedSince = new Map<string, number>();

/** The account a mission acts for: its own owner, else its lineage's. */
function missionAccount(mission: MissionRow): string | null {
  const owner = mission.owner_user_id ?? dbApi.missionOwnerId(mission.id);
  return owner && !isPluginOwner(owner) ? owner : null;
}

function origin(block: AccountBlock): KillOrigin {
  return {
    source: 'account access ended',
    detail: block === 'inactive' ? 'the account is disabled' : 'the licence no longer serves the account',
  };
}

/** Stops the running missions of one account, now. Returns how many were stopped. */
export function stopMissionsOfAccount(userId: string, block: AccountBlock = 'inactive', kill: Kill = killAgent): number {
  let stopped = 0;
  for (const mission of dbApi.listRunningMissions()) {
    if (missionAccount(mission) !== userId) continue;
    if (kill(mission.id, origin(block)) !== 'not_found') stopped++;
  }
  return stopped;
}

/**
 * Stops the running missions of every account that may no longer act: at
 * once for a disabled one, after the grace for a suspended one.
 */
export function stopMissionsOfBlockedAccounts(now: number = Date.now(), kill: Kill = killAgent): number {
  const verdicts = new Map<string, AccountBlock | null>();
  const suspended = new Set<string>();
  let stopped = 0;
  for (const mission of dbApi.listRunningMissions()) {
    const account = missionAccount(mission);
    if (!account) continue;
    let block = verdicts.get(account);
    if (block === undefined) {
      block = accountBlock(account);
      verdicts.set(account, block);
    }
    if (!block) continue;
    if (block === 'suspended') {
      suspended.add(account);
      const since = suspendedSince.get(account) ?? now;
      suspendedSince.set(account, since);
      if (now - since < SUSPENSION_GRACE_MS) continue;
    }
    if (kill(mission.id, origin(block)) !== 'not_found') stopped++;
  }
  // An account served again, or with nothing left running, starts a new grace next time.
  for (const account of [...suspendedSince.keys()]) if (!suspended.has(account)) suspendedSince.delete(account);
  if (stopped > 0) console.warn(`[access] ${stopped} running mission(s) stopped: their account may no longer act`);
  return stopped;
}
