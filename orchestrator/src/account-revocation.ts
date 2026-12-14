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
import { projectSharingEnforced } from './users/project-access.js';
import { projectWorkRefusal } from './users/project-work.js';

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

/** First sweep that found each mission on a project its account may no longer launch on, with no source to ask. */
const outOfProjectSince = new Map<string, number>();

/**
 * Stops the running missions whose account may no longer launch work on the
 * mission's project (`users/project-work.ts`): removed from it, or lowered to
 * reader. At once when the membership source says so; after the same grace as
 * a suspension while no plugin names the members (a reload of the Multi-user
 * plugin must not kill every member's work). `userId` limits the sweep to one
 * account, after a change of its memberships. The conversation stays, in the
 * project's history.
 */
export function stopMissionsOutOfProject(now: number = Date.now(), kill: Kill = killAgent, userId?: string): number {
  if (!projectSharingEnforced()) {
    outOfProjectSince.clear();
    return 0;
  }
  const waiting = new Set<string>();
  let stopped = 0;
  for (const mission of dbApi.listRunningMissions()) {
    const account = missionAccount(mission);
    if (!account || (userId !== undefined && account !== userId)) continue;
    const refusal = projectWorkRefusal(account, dbApi.missionProjectOf(mission));
    if (!refusal) continue;
    if (refusal === 'wait') {
      waiting.add(mission.id);
      const since = outOfProjectSince.get(mission.id) ?? now;
      outOfProjectSince.set(mission.id, since);
      if (now - since < SUSPENSION_GRACE_MS) continue;
    }
    const outcome = kill(mission.id, { source: 'project access ended', detail: 'the account may no longer launch work on this project' });
    if (outcome !== 'not_found') stopped++;
  }
  if (userId === undefined) {
    for (const id of [...outOfProjectSince.keys()]) if (!waiting.has(id)) outOfProjectSince.delete(id);
  }
  if (stopped > 0) console.warn(`[access] ${stopped} running mission(s) stopped: their account left the mission's project`);
  return stopped;
}
