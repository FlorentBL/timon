/**
 * Whether an account may still have work done in its name: a mission started,
 * a turn sent, a task dispatched, a routine or a trigger run. The same two
 * reasons stop all of them:
 *  - `inactive`: the account was disabled (or never finished its invitation);
 *    a person has to act before it works again;
 *  - `suspended`: it is active, but the licence or the missing Multi-user
 *    plugin no longer serves it (`free-access.ts`); it comes back by itself
 *    with them, data untouched.
 *
 * A plugin's own identity (`plugin:<id>`), the system and an id that names no
 * account are not accounts: they are not stopped here.
 */
import { dbApi } from '../db.js';
import { assertFreeAccountAccess, freeAccountAllowed } from './free-access.js';
import { isPluginOwner } from './api-tokens.js';

export type AccountBlock = 'inactive' | 'suspended';

export function accountBlock(userId: string | null | undefined): AccountBlock | null {
  if (!userId || isPluginOwner(userId)) return null;
  const user = dbApi.getUserById(userId);
  if (!user) return null;
  if (user.status !== 'active') return 'inactive';
  return freeAccountAllowed(user.id) ? null : 'suspended';
}

/** The account a piece of work runs for was disabled: nothing runs in its name. */
export class AccountInactiveError extends Error {
  readonly code = 'account_inactive';
  constructor() {
    super('The account this work runs for is disabled: nothing runs in its name until it is enabled again.');
    this.name = 'AccountInactiveError';
  }
}

/**
 * Throws when nothing may run for `userId` now: `AccountInactiveError` for a
 * disabled account, the licence's `free_account_restricted` refusal for a
 * suspended one (unchanged from `assertFreeAccountAccess`).
 */
export function assertAccountMayAct(userId: string | null | undefined): void {
  if (accountBlock(userId) === 'inactive') throw new AccountInactiveError();
  assertFreeAccountAccess(userId);
}
