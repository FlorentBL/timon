/**
 * The boot replay of the newest `system:init`: it must find the same event the
 * single query of before found (the highest id that is an init), read the
 * whole table only once, and stay correct when that event is gone.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'timon-init-replay-test-'));
process.env.TIMON_HOME = home;

const { db, dbApi } = await import('./db.js');
const { latestInitSteps, replayLatestInit } = await import('./init-replay.js');

const MISSION = 'init-replay-sable';
dbApi.createMission(MISSION, 'sable', 'Go through the studio plan with Alex.');

const init = (server: string) => dbApi.insertEvent(MISSION, 'system', {
  type: 'system', subtype: 'init', tools: [`mcp__${server}__read`], mcp_servers: [{ name: server, status: 'connected' }],
}).id;
const chatter = db.transaction((n: number) => {
  for (let i = 0; i < n; i++) dbApi.insertEvent(MISSION, 'assistant', { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `note ${i}` }] } });
});
/** Runs the search to the end; returns what it found and how many steps it took. */
function search(): { server: string | null; steps: number } {
  const steps = latestInitSteps();
  let n = 0;
  for (;;) {
    const r = steps.next();
    if (r.done) {
      const p = r.value.payload as { mcp_servers?: { name: string }[] } | null;
      return { server: p?.mcp_servers?.[0]?.name ?? null, steps: n };
    }
    n++;
  }
}

test('no init at all: nothing to replay, and the table is not read again', () => {
  chatter(3000);
  const first = search();
  assert.equal(first.server, null);
  assert.ok(first.steps >= 10, `the first search reads the whole table (${first.steps} steps)`);
  chatter(10);
  assert.deepEqual(search(), { server: null, steps: 1 });
});

test('the newest init wins, even far below the newest events', () => {
  init('cannelle-notes');
  init('indigo-notes');
  chatter(900); // several chunks above it
  assert.equal(search().server, 'indigo-notes');
});

test('later boots read only what was written since, and a newer init replaces the known one', () => {
  chatter(600);
  // Only the 600 new events: three steps of 256 ids, not the whole table again.
  assert.deepEqual(search(), { server: 'indigo-notes', steps: 3 });
  init('mousse-notes');
  assert.equal(search().server, 'mousse-notes');
});

test('the known init gone (retention): the one before it is found again', () => {
  const newest = (db.prepare(`SELECT MAX(id) AS id FROM events WHERE type = 'system'`).get() as { id: number }).id;
  db.prepare(`DELETE FROM events WHERE id = ?`).run(newest);
  assert.equal(search().server, 'indigo-notes');
});

test('the replay feeds the MCP cache, and does nothing once stopped', async () => {
  init('prune-notes');
  await replayLatestInit(() => true);
  assert.equal(existsSync(join(home, 'mcp', 'ext-prune-notes.json')), false);
  await replayLatestInit();
  assert.equal(existsSync(join(home, 'mcp', 'ext-prune-notes.json')), true);
});
