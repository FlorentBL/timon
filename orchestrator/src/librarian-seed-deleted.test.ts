/**
 * A deleted librarian stays deleted across restarts (the seed runs at each
 * boot), while a restore or a new librarian work as before.
 *
 * `npm test -- src/librarian-seed-deleted.test.ts`
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

// Read when `librarian.ts` loads: set before the import.
const vault = join(process.env.TIMON_HOME!, 'vault');
mkdirSync(vault, { recursive: true });
process.env.TIMON_BRAIN_VAULT = vault;

const { deleteAgent, listAgents, renameAgent, restoreAgent, upsertAgent } = await import('./agent.js');
const { listAgentTrash, purgeAgentTrashEntry } = await import('./agent-trash.js');
const { seedLibrarianAgent } = await import('./librarian.js');
const { dbApi } = await import('./db.js');
{
  const { mountOfficialProviders } = await import('../tests/helpers/official-providers.js');
  await mountOfficialProviders();
}

const librarians = () => listAgents().filter((a) => a.role === 'librarian').map((a) => a.name).sort();
const emptyTrash = () => { for (const entry of listAgentTrash()) purgeAgentTrashEntry(entry.id); };

test('a home with no past deletion is seeded, and deleting a project librarian changes nothing', () => {
  // An agent already on disk: the home predates onboarding, no team state.
  upsertAgent({ name: 'someone', system_prompt: 'Someone.', config: { backend: 'claude' } });
  upsertAgent({ name: 'proj.librarian', system_prompt: 'Docs.', config: { role: 'librarian', project: 'proj' } });
  assert.equal(deleteAgent('proj.librarian'), true);
  seedLibrarianAgent();
  assert.deepEqual(librarians(), ['TIMON.librarian']);
});

test('a deleted librarian is not seeded again, even once the trash is emptied', () => {
  assert.equal(deleteAgent('TIMON.librarian'), true);
  seedLibrarianAgent();
  assert.deepEqual(librarians(), []);
  emptyTrash();
  seedLibrarianAgent();
  assert.deepEqual(librarians(), []);
});

test('a librarian recreated on purpose works, and its deletion is remembered again', () => {
  upsertAgent({ name: 'TIMON.librarian', system_prompt: 'Docs.', config: { role: 'librarian' } });
  seedLibrarianAgent();
  assert.deepEqual(librarians(), ['TIMON.librarian']);
  // Deleted for good, as with the trash turned off.
  assert.equal(deleteAgent('TIMON.librarian', { purge: true }), true);
  seedLibrarianAgent();
  assert.deepEqual(librarians(), []);
});

test('a restored librarian stays, and a renamed one deleted is not replaced', () => {
  upsertAgent({ name: 'Librarian', system_prompt: 'Docs.', config: { role: 'librarian' } });
  assert.equal(deleteAgent('Librarian'), true);
  const [entry] = listAgentTrash();
  assert.equal(restoreAgent(entry!.id).ok, true);
  seedLibrarianAgent();
  assert.deepEqual(librarians(), ['Librarian']);

  assert.equal(renameAgent('Librarian', 'Archivist').ok, true);
  assert.equal(deleteAgent('Archivist'), true);
  emptyTrash();
  seedLibrarianAgent();
  assert.deepEqual(librarians(), []);
});

test('a deletion older than the setting is read from the trash', () => {
  upsertAgent({ name: 'TIMON.librarian', system_prompt: 'Docs.', config: { role: 'librarian' } });
  assert.equal(deleteAgent('TIMON.librarian'), true);
  dbApi.setSetting('librarian.deleted', '');
  seedLibrarianAgent();
  assert.deepEqual(librarians(), []);
});
