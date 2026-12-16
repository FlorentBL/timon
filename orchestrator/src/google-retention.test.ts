/**
 * The Google sweep is the core's: with the connector module never loaded
 * (no account resolver, no account list), content past 30 days is still
 * erased, a revocation still owed is still sent, and a pending purge whose
 * account nobody can vouch for keeps its ledger row until it expires.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db, dbApi } from './db.js';
import { resolveMasterKey } from './secrets/key.js';
import {
  connectedGoogleAccounts, GOOGLE_CONTENT_EXPIRED, googleTouches, markGoogleToolResults, noteGoogleToolUses,
  resetGoogleContentForTests,
} from './google-content.js';
import { GOOGLE_ACCOUNTS_STORE, GOOGLE_REVOKE_ENDPOINT, saveRevocation } from './google-revocations.js';
import { finishPendingGooglePurges, runGoogleSweep } from './google-retention.js';
import type { GooglePurgeDeps } from './google-purge.js';

resolveMasterKey({ keyring: null });

const DAY = 86_400_000;
const ACCOUNT = '0123abcd4567ef89';
const SERVER = `google-gmail-${ACCOUNT.slice(0, 8)}`;
const deps: GooglePurgeDeps = { isRunning: () => false, sessionRoots: () => [] };

const revoked: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith(GOOGLE_REVOKE_ENDPOINT)) {
    revoked.push(new URLSearchParams(String(init?.body ?? '')).get('token') ?? '');
    return new Response('', { status: 200 });
  }
  return realFetch(input, init);
};
test.after(() => { globalThis.fetch = realFetch; });

/** A mission that read one mail `at`, its result marked as the event store marks it. */
function seedMission(at: number): string {
  const mission = randomUUID();
  dbApi.createMission(mission, 'google-retention-witness', 'read my mail');
  const toolUseId = `toolu_${randomUUID().replace(/-/g, '')}`;
  const call = { type: 'assistant', message: { content: [{ type: 'tool_use', id: toolUseId, name: `mcp__${SERVER}__get_thread`, input: {} }] } };
  noteGoogleToolUses(mission, call);
  dbApi.insertEvent(mission, 'assistant', call);
  dbApi.insertEvent(mission, 'user', markGoogleToolResults(mission, {
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'From Paul: the invoice is 4 200 EUR' }] },
  }, at));
  db.prepare(`UPDATE google_touches SET first_touch_at = ?, last_touch_at = ? WHERE mission_id = ?`).run(at, at, mission);
  return mission;
}

const payloads = (mission: string): string => dbApi.listEvents(mission).map((e) => e.payload).join('\n');

test('with the connector off, the sweep erases expired content and sends the revocations owed', async () => {
  resetGoogleContentForTests();
  assert.equal(connectedGoogleAccounts(), null, 'nothing registered the accounts: the module is off');
  const now = Date.now();
  const old = seedMission(now - 40 * DAY);
  const fresh = seedMission(now - 2 * DAY);
  saveRevocation({
    account: ACCOUNT, email: 'rom@example.com', connected_by: null, tokens: ['rt-owed'],
    attempts: 0, created_at: now - DAY, next_at: now - 1,
  });

  await runGoogleSweep({ lastRetentionDay: '' }, now, deps);

  assert.equal(payloads(old).includes('4 200 EUR'), false);
  assert.equal(payloads(old).includes(GOOGLE_CONTENT_EXPIRED), true);
  assert.equal(payloads(fresh).includes('4 200 EUR'), true, 'two days old: kept');
  assert.equal(googleTouches().some((t) => t.mission_id === old), false);
  assert.deepEqual(revoked, ['rt-owed']);
  assert.equal(dbApi.pluginKvList(GOOGLE_ACCOUNTS_STORE, '@settings/revocations/').length, 0);

  // The retention runs once a day; the revocations at every tick.
  revoked.length = 0;
  await runGoogleSweep({ lastRetentionDay: '' }, now + 31 * DAY, deps);
  assert.equal(payloads(fresh).includes('4 200 EUR'), false);
});

test('with the connector off, a finished pending purge keeps its row until it expires', () => {
  resetGoogleContentForTests();
  db.prepare(`DELETE FROM google_touches`).run();
  const now = Date.now();
  const mission = seedMission(now - 2 * DAY);
  db.prepare(`UPDATE google_touches SET purge_pending = 1 WHERE mission_id = ?`).run(mission);

  assert.equal(finishPendingGooglePurges(now, deps), 1);
  const row = googleTouches().find((t) => t.mission_id === mission);
  assert.equal(row?.purge_pending, 0, 'its files are done');
  assert.ok(row, 'nobody can say the account is gone: the row stays for the next expiry');
});
