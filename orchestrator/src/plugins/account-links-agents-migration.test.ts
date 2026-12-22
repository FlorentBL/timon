/**
 * The table of API 33 had no `agents` column. A link accepted then keeps acting
 * after the store adds it, and names no agent: nobody was shown one.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-account-links-agents-'));
const { db } = await import('../db.js');

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
db.exec(`CREATE TABLE plugin_account_links (
  id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, user_id TEXT NOT NULL, subject TEXT NOT NULL, actions TEXT NOT NULL,
  state TEXT NOT NULL, days INTEGER NOT NULL, reason TEXT, requested_by TEXT NOT NULL, requested_at INTEGER NOT NULL,
  accepted_by TEXT, accepted_at INTEGER, expires_at INTEGER NOT NULL, revoked_at INTEGER, end_reason TEXT,
  remote TEXT, limits TEXT)`);
db.prepare(`INSERT INTO plugin_account_links
  VALUES ('kept', 'relay', 'ada', 's1', ?, 'active', 30, NULL, 'ada', ?, 'ada', ?, ?, NULL, NULL, NULL, NULL)`)
  .run(JSON.stringify(['missions.kill']), now - DAY, now - DAY, now + 29 * DAY);

const { agentsOf, getAccountLinkRow } = await import('./account-links-store.js');

test('a link accepted before the agents existed is kept, and may write to none', () => {
  const kept = getAccountLinkRow('kept')!;
  assert.equal(kept.state, 'active');
  assert.equal(kept.accepted_by, 'ada');
  assert.equal(kept.agents, null);
  assert.deepEqual(agentsOf(kept), []);
});
