/**
 * What one person left in this browser's storage, forgotten when another
 * person signs in here (audit of 13/12/2026, P1 "shared computer").
 *
 * Several people can use one browser in turn: a shared desk, a family
 * computer, a kiosk. The in-memory caches already empty on a change of account
 * (`chat-mission-cache.ts`, `account-change.ts`), but `localStorage` and
 * `sessionStorage` outlive the session cookie: a composer draft, the prompts
 * recalled with the arrow key, files waiting to be sent, a queued turn, an
 * answer being typed in a form, or the subscription account picked for an
 * agent would be there for the next person, in the devtools if not on screen.
 *
 * Two moments forget them:
 *   - signing out forgets them on every machine of the fleet: the person is
 *     leaving this browser (`forgetAccountPrivateStorage`);
 *   - an account signing in where another one left its things (a session that
 *     expired, a reload after someone else signed in) forgets the active
 *     machine's (`claimAccountStorage`). Each machine namespace remembers a tag
 *     of the account its private keys belong to; the tag is a hash, not the id.
 *
 * Preferences of the device (theme, microphone, layout, filters) are kept: they
 * say nothing a person wrote.
 */
import { onAccountChange } from './account-change';
import { machineLocalStorage, machineSessionStorage } from './machines/machine-storage';

/** `localStorage` keys holding a person's own words or choices, by prefix. */
export const LOCAL_PRIVATE_PREFIXES: readonly string[] = [
  'timon.composer-draft.v1:',
  'timon.prompt-history.v1:',
  'timon.pending-attachments.v1:',
  'timon.queuedTurns.',
  // The model and the subscription account picked for an agent: who pays is not handed over.
  'timon:model-override:',
  'timon:backend-override:',
  // The page last read names a mission or an agent of that person.
  'timon:last-route',
];

/** `sessionStorage` keys of the same kind. */
export const SESSION_PRIVATE_PREFIXES: readonly string[] = [
  'timon.askDraft:',
  'timon.setup.chat',
];

/** Tag of the account the private keys of a machine namespace belong to. */
export const STORAGE_OWNER_KEY = 'timon.storage-owner';

/** A key as stored, without its machine prefix (`m:<id>:`, `machine-storage.ts`). */
function bareKey(raw: string): string {
  const match = /^m:[^:]+:/.exec(raw);
  return match ? raw.slice(match[0].length) : raw;
}

function isPrivate(raw: string, prefixes: readonly string[]): boolean {
  const key = bareKey(raw);
  return key === STORAGE_OWNER_KEY || prefixes.some((prefix) => key.startsWith(prefix));
}

type KeyedStorage = Pick<Storage, 'length' | 'key' | 'removeItem'>;

/** Removes the private keys of `storage`; returns how many. */
function sweep(storage: KeyedStorage | null, prefixes: readonly string[]): number {
  if (!storage) return 0;
  const doomed: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const raw = storage.key(i);
    if (raw !== null && isPrivate(raw, prefixes)) doomed.push(raw);
  }
  for (const raw of doomed) storage.removeItem(raw);
  return doomed.length;
}

function browserStorage(name: 'localStorage' | 'sessionStorage'): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window[name];
  } catch {
    // Some private modes throw on mere access.
    return null;
  }
}

/**
 * Signing out: every private key of every machine namespace, in both
 * storages. Never throws: a blocked storage kept nothing.
 */
export function forgetAccountPrivateStorage(): number {
  let removed = 0;
  try { removed += sweep(browserStorage('localStorage'), LOCAL_PRIVATE_PREFIXES); } catch { /* blocked */ }
  try { removed += sweep(browserStorage('sessionStorage'), SESSION_PRIVATE_PREFIXES); } catch { /* blocked */ }
  return removed;
}

/** FNV-1a: enough to tell two accounts apart without writing an id down. */
export function accountStorageTag(owner: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < owner.length; i += 1) {
    hash ^= owner.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * `owner` is now the account of the active machine in this browser. If the
 * namespace's private keys belong to another account, they are forgotten
 * first. Keys found without a tag (written before this version) are adopted:
 * dropping them would cost every single-account user their drafts once, and a
 * sign-out has always been the way to leave a shared browser. Returns whether
 * anything was forgotten.
 */
export function claimAccountStorage(owner: string, storages: {
  local?: Storage | null;
  session?: Storage | null;
} = {}): boolean {
  const tag = accountStorageTag(owner);
  try {
    const local = storages.local === undefined ? machineLocalStorage() : storages.local;
    if (!local) return false;
    const previous = local.getItem(STORAGE_OWNER_KEY);
    let forgot = false;
    if (previous !== null && previous !== tag) {
      // The machine-scoped views enumerate and remove the active machine's keys only.
      sweep(local, LOCAL_PRIVATE_PREFIXES);
      sweep(storages.session === undefined ? machineSessionStorage() : storages.session, SESSION_PRIVATE_PREFIXES);
      forgot = true;
    }
    if (previous !== tag) local.setItem(STORAGE_OWNER_KEY, tag);
    return forgot;
  } catch {
    return false;
  }
}

let watching = false;

/** Follows the account announced by the workspace (`account-change.ts`). Idempotent. */
export function watchAccountStorage(): void {
  if (watching) return;
  watching = true;
  onAccountChange((owner) => {
    if (owner) claimAccountStorage(owner);
  });
}
