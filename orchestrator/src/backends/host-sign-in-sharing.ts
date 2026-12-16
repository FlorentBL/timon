/**
 * Whether a member's mission may run on the computer's own sign-in of a
 * provider (audit of 13/12/2026, P1 "shared computer and subscriptions").
 *
 * The provider sign-in of the machine that runs Timon is the subscription of
 * whoever signed it in, usually the operator. Choosing a provider, being
 * allowed to configure it and being billed for it are three different
 * decisions: a member who has no account of their own must not end up on the
 * operator's plan because nobody set anything up. So for the providers that
 * take subscription accounts (Claude, Codex), where a nominative alternative
 * exists, a member with no account is refused unless an administrator turned
 * `TIMON_MEMBERS_USE_HOST_SIGNIN` on.
 *
 * Not concerned: the superadmin (the machine is theirs), the missions nobody
 * owns (routines and jobs of the daemon itself, the operator's), and the
 * providers that take no account (an API key or a local model the
 * administrator configured for everyone: there is no other connection to
 * give a member).
 */
import { db, dbApi } from '../db.js';
import { resolve, setSetting } from '../settings.js';
import { listBackendAccounts } from './accounts.js';
import { backendTakesAccounts } from './registry.js';

export const MEMBERS_USE_HOST_SIGNIN_SETTING = 'TIMON_MEMBERS_USE_HOST_SIGNIN';

/** Settings key holding when the upgrade stamp ran. Present = never again. */
export const HOST_SIGNIN_STAMP_KEY = 'backend_accounts.host_signin.stamped';

/**
 * Whether the computer's sign-in of `backend` is kept from members. A backend
 * that already holds accounts counts as one that takes them even while the
 * providers are still loading: the check must not open while the registry is
 * empty.
 */
export function hostSignInKeptFromMembers(backend: string): boolean {
  if (resolve(MEMBERS_USE_HOST_SIGNIN_SETTING)?.value === true) return false;
  return backendTakesAccounts(backend) || listBackendAccounts(backend).length > 0;
}

/**
 * Once, at the first start of a version that has the setting: an installation
 * where a member already ran a mission on the computer's sign-in keeps doing
 * so (the setting is written on), so an update cuts nobody off. Everywhere
 * else the default applies: refused until an administrator decides. A value
 * already set by the environment, the config file or a person is left alone.
 * Returns what it did.
 */
export function stampHostSignInSharing(): 'shared' | 'default' | 'already' {
  if (dbApi.getAllSettings()[HOST_SIGNIN_STAMP_KEY]) return 'already';
  const current = resolve(MEMBERS_USE_HOST_SIGNIN_SETTING);
  // The freeze table is created by `account-launch.ts`; a daemon that never launched has none.
  const frozen = !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'backend_account_missions'`).get();
  const relied = current?.source === 'default' && frozen && !!db.prepare(`
    SELECT 1 FROM backend_account_missions f
    JOIN missions m ON m.id = f.mission_id
    JOIN users u ON u.id = m.owner_user_id
    WHERE f.account_id IS NULL AND u.is_superadmin = 0
    LIMIT 1`).get();
  if (relied) setSetting(MEMBERS_USE_HOST_SIGNIN_SETTING, 'true');
  dbApi.setSetting(HOST_SIGNIN_STAMP_KEY, String(Date.now()));
  return relied ? 'shared' : 'default';
}
