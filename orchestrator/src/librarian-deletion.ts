/**
 * Remembers that the user deleted the cross-project librarian, so that the boot
 * seed does not bring it back.
 *
 * A setting and not the agent trash: the trash can be off, emptied by hand or
 * purged by its retention. Its own module because `agent.ts` records the
 * deletion and `librarian.ts`, which imports it, reads it.
 */
import { listAgentTrash } from './agent-trash.js';
import { dbApi } from './db.js';

/** The name the product seeds its librarian under. Only a default: the user
 *  may rename it, and the role is what identifies it from then on. */
export const LIBRARIAN_NAME = 'TIMON.librarian';

const DELETED_KEY = 'librarian.deleted';

/** To call for every deleted agent: only the cross-project librarian counts,
 *  a project's own librarian never stopped the seed. */
export function noteDeletedAgent(name: string, config: { role?: string; project?: string | null }): void {
  const global = (config.role ?? '').toLowerCase() === 'librarian' && !config.project;
  if (name === LIBRARIAN_NAME || global) dbApi.setSetting(DELETED_KEY, '1');
}

/** The trash is read too, for a deletion older than the setting. */
export function librarianWasDeleted(): boolean {
  return dbApi.getAllSettings()[DELETED_KEY] === '1'
    || listAgentTrash().some((entry) => entry.name === LIBRARIAN_NAME);
}

/** A librarian is back (restored or recreated): the past deletion is settled. */
export function forgetLibrarianDeletion(): void {
  if (dbApi.getAllSettings()[DELETED_KEY] === '1') dbApi.setSetting(DELETED_KEY, '');
}
