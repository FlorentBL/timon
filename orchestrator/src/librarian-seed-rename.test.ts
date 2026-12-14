/**
 * On a home older than team onboarding, the librarian seed used to look for
 * its folder by name: a renamed librarian got a `TIMON.librarian` twin at the
 * next boot. The holder of the role is what the seed must recognise.
 *
 * `npm test -- src/librarian-seed-rename.test.ts`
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

const { listAgents, loadConfig, patchAgentConfig, renameAgent, upsertAgent } = await import('./agent.js');
const { readTeamState } = await import('./onboarding-team-state.js');
const { isLibrarianAgent, librarianAgentName, seedLibrarianAgent } = await import('./librarian.js');
const { missionWorthCapturing } = await import('./memory-capture.js');
const { dbApi } = await import('./db.js');
{
  const { mountOfficialProviders } = await import('../tests/helpers/official-providers.js');
  await mountOfficialProviders();
}

const librarians = () => listAgents().filter((a) => a.role === 'librarian').map((a) => a.name).sort();

test('a renamed librarian is recognised by its role and never re-seeded', () => {
  // An agent already on disk: the home predates onboarding, no team state.
  upsertAgent({ name: 'someone', system_prompt: 'Someone.', config: { backend: 'claude' } });
  seedLibrarianAgent();
  assert.equal(readTeamState(), null);
  assert.deepEqual(librarians(), ['TIMON.librarian']);

  assert.equal(renameAgent('TIMON.librarian', 'Librarian').ok, true);
  patchAgentConfig('Librarian', { disallowed_tools: [] });

  seedLibrarianAgent();
  assert.deepEqual(librarians(), ['Librarian'], 'no twin seeded under the old name');
  assert.equal(librarianAgentName(), 'Librarian');
  assert.deepEqual(loadConfig('Librarian').disallowed_tools, ['Bash'], 'the renamed librarian is still reconciled');

  seedLibrarianAgent();
  assert.deepEqual(librarians(), ['Librarian']);
});

test('the renamed librarian stays a system agent for the post-mission loops', () => {
  assert.equal(isLibrarianAgent('Librarian'), true);
  assert.equal(isLibrarianAgent('someone'), false);
  const id = 'mission-of-the-renamed-librarian';
  dbApi.createMission(id, 'Librarian', 'message 0');
  for (let m = 0; m < 5; m += 1) {
    dbApi.insertEvent(id, 'user', { type: 'user', message: { role: 'user', content: `message ${m}` } });
  }
  dbApi.finishMission(id, 'completed', 0);
  assert.equal(missionWorthCapturing(id), false);
});
