/**
 * The first shape of `plugin_account_links` knew links a superadmin confirmed
 * for any account, with no state. Opening the store moves them to the shape
 * with states: a link its holder confirmed stays active, one confirmed for
 * somebody else becomes a request that person answers, a revoked one stays
 * revoked. Run twice, the move changes nothing.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.TIMON_HOME = mkdtempSync(join(tmpdir(), 'timon-account-links-migration-'));
const { db } = await import('../db.js');

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
db.exec(`CREATE TABLE plugin_account_links (
  id TEXT PRIMARY KEY, plugin_id TEXT NOT NULL, user_id TEXT NOT NULL, subject TEXT NOT NULL, actions TEXT NOT NULL,
  confirmed_by TEXT NOT NULL, confirmed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER)`);
const insert = db.prepare('INSERT INTO plugin_account_links VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
const actions = JSON.stringify(['missions.kill']);
insert.run('own', 'relay', 'ada', 's1', actions, 'ada', now - DAY, now + 29 * DAY, null);
insert.run('for-bob', 'relay', 'bob', 's2', actions, 'root', now - DAY, now + 29 * DAY, null);
insert.run('gone', 'relay', 'bob', 's3', actions, 'root', now - 2 * DAY, now + 28 * DAY, now - DAY);

const { getAccountLinkRow } = await import('./account-links-store.js');

test('a confirmed link moves to the shape with states, without anyone\'s consent assumed', () => {
  const own = getAccountLinkRow('own')!;
  assert.equal(own.state, 'active', 'its holder confirmed it');
  assert.equal(own.accepted_by, 'ada');
  assert.equal(own.days, 30);
  assert.equal(own.expires_at, now + 29 * DAY);

  const forBob = getAccountLinkRow('for-bob')!;
  assert.equal(forBob.state, 'pending', 'Bob never accepted it: he answers it now');
  assert.equal(forBob.requested_by, 'root');
  assert.equal(forBob.accepted_by, null);
  assert.ok(forBob.expires_at > now && forBob.expires_at <= Date.now() + DAY, 'the request lapses a day after the move');

  const gone = getAccountLinkRow('gone')!;
  assert.equal(gone.state, 'revoked');
  assert.equal(gone.revoked_at, now - DAY);

  const columns = (db.prepare('PRAGMA table_info(plugin_account_links)').all() as { name: string }[]).map((c) => c.name);
  assert.ok(!columns.includes('confirmed_by'));
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'plugin_account_links_first'").get() as { n: number }).n, 0);
});
