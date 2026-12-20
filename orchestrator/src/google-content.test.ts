/**
 * Google tool results in a mission's history: recognised by the server key in
 * the tool name (claude's `-` and codex's `_`), marked with their account and
 * deadline when stored, recorded in the touch ledger, found again after a
 * restart through the trace, and erased in place with the mark kept.
 */
import './test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { db, dbApi } from './db.js';
import {
  eraseGoogleResultsIn, GOOGLE_CONTENT_EXPIRED, googleRetentionDays, googleToolOf, googleTouches,
  markGoogleToolResults, noteGoogleToolUses, registerGoogleAccountResolver, resetGoogleContentForTests,
  type GoogleContentMark,
} from './google-content.js';

const ACCOUNT = '1a2b3c4d5e6f7081';

function mission(): string {
  const id = randomUUID();
  dbApi.createMission(id, 'google-witness', 'test');
  return id;
}

const call = (id: string, name: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: {} }] } });
const result = (id: string, content: unknown) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] }, tool_use_result: content });

function markOf(payload: unknown, index = 0): GoogleContentMark | undefined {
  return ((payload as { message: { content: Record<string, unknown>[] } }).message.content[index] as { timon_google?: GoogleContentMark }).timon_google;
}

test('a Google server is read from the tool name, whatever the CLI did to the key', () => {
  assert.deepEqual(googleToolOf('mcp__google-gmail-1a2b3c4d__search_threads'), { service: 'gmail', prefix: '1a2b3c4d' });
  assert.deepEqual(googleToolOf('mcp__google_drive_1a2b3c4d__read_file_content'), { service: 'drive', prefix: '1a2b3c4d' });
  assert.deepEqual(googleToolOf('mcp__google-gmail-1a2b3c4d5e6f7a8b__search_threads'), { service: 'gmail', prefix: '1a2b3c4d5e6f7a8b' }, 'the long id');
  assert.deepEqual(googleToolOf('mcp__google_drive_1a2b3c4d5e6f7a8b'), { service: 'drive', prefix: '1a2b3c4d5e6f7a8b' });
  assert.equal(googleToolOf('mcp__google-gmail-1a2b3c4d5e6f7a8b9__x'), null, 'neither 8 nor 16 hex');
  assert.equal(googleToolOf('mcp__timon__kanban_add'), null);
  assert.equal(googleToolOf('mcp__my-google-gmail-1a2b3c4d-copy__x'), null);
  assert.equal(googleToolOf(undefined), null);
});

test('the retention never exceeds 30 days, a setting may shorten it', () => {
  delete process.env.TIMON_GOOGLE_RETENTION_DAYS;
  assert.equal(googleRetentionDays(), 30);
  process.env.TIMON_GOOGLE_RETENTION_DAYS = '90';
  assert.equal(googleRetentionDays(), 30);
  process.env.TIMON_GOOGLE_RETENTION_DAYS = '7';
  assert.equal(googleRetentionDays(), 7);
  process.env.TIMON_GOOGLE_RETENTION_DAYS = 'x';
  assert.equal(googleRetentionDays(), 30);
  delete process.env.TIMON_GOOGLE_RETENTION_DAYS;
});

test('a Google result is marked with its account and deadline, and the touch recorded; others are left alone', () => {
  resetGoogleContentForTests();
  const dispose = registerGoogleAccountResolver((prefix) => (ACCOUNT.startsWith(prefix) ? ACCOUNT : null));
  const id = mission();
  const now = Date.now();
  noteGoogleToolUses(id, { type: 'assistant', message: { content: [
    { type: 'tool_use', id: 'g1', name: 'mcp__google-gmail-1a2b3c4d__get_thread', input: {} },
    { type: 'tool_use', id: 'o1', name: 'Read', input: {} },
  ] } });
  const other = result('o1', 'a file');
  assert.equal(markGoogleToolResults(id, other, now), other, 'nothing Google: the same object');
  const marked = markGoogleToolResults(id, result('g1', [{ type: 'text', text: 'Subject: invoice' }]), now);
  const mark = markOf(marked);
  assert.ok(mark);
  assert.equal(mark.source, 'google');
  assert.equal(mark.account, ACCOUNT);
  assert.equal(mark.service, 'gmail');
  assert.equal(mark.expires_at, now + 30 * 86_400_000);
  const touches = googleTouches(ACCOUNT).filter((t) => t.mission_id === id);
  assert.equal(touches.length, 1);
  assert.equal(touches[0]?.first_touch_at, now);
  dispose();
});

test('without the connector the prefix is kept, and the purge of the full account still matches it', () => {
  resetGoogleContentForTests();
  const id = mission();
  noteGoogleToolUses(id, call('g2', 'mcp__google_calendar_1a2b3c4d__list_events'));
  const marked = markGoogleToolResults(id, result('g2', 'Lunch with Paul'));
  assert.equal(markOf(marked)?.account, '1a2b3c4d');
  assert.equal(googleTouches(ACCOUNT).some((t) => t.mission_id === id), true);
  const erased = eraseGoogleResultsIn(marked, { account: ACCOUNT, reason: 'disconnected', now: Date.now() });
  assert.ok(erased);
  assert.deepEqual(erased.toolUseIds, ['g2']);
});

test('a result whose call was lost by a restart is found through the trace span of the call', () => {
  resetGoogleContentForTests();
  const id = mission();
  db.prepare(
    `INSERT INTO trace_spans (id, trace_id, mission_id, seq, kind, name, status, started_at) VALUES (?, ?, ?, 1, 'tool', ?, 'running', ?)`,
  ).run('g3', id, id, 'mcp__google-drive-1a2b3c4d__read_file_content', Date.now());
  const marked = markGoogleToolResults(id, result('g3', 'quote.pdf contents'));
  assert.equal(markOf(marked)?.service, 'drive');
});

test('erasing replaces the content, the raw copy beside it too, and keeps a stamped mark; only what the filter names', () => {
  resetGoogleContentForTests();
  const id = mission();
  const now = Date.now();
  noteGoogleToolUses(id, { type: 'assistant', message: { content: [
    { type: 'tool_use', id: 'a', name: 'mcp__google-gmail-1a2b3c4d__get_thread', input: {} },
    { type: 'tool_use', id: 'b', name: 'mcp__google-gmail-99999999__get_thread', input: {} },
  ] } });
  const payload = markGoogleToolResults(id, { type: 'user', message: { content: [
    { type: 'tool_result', tool_use_id: 'a', content: [{ type: 'text', text: 'secret mail A' }] },
    { type: 'tool_result', tool_use_id: 'b', content: 'secret mail B' },
  ] }, tool_use_result: 'secret mail A' }, now);
  // Not expired yet: nothing goes.
  assert.equal(eraseGoogleResultsIn(payload, { expiredBy: now, reason: 'retention', now }), null);
  const out = eraseGoogleResultsIn(payload, { account: ACCOUNT, reason: 'disconnected', now: now + 1 });
  assert.ok(out);
  const text = JSON.stringify(out.payload);
  assert.equal(text.includes('secret mail A'), false);
  assert.equal(text.includes('secret mail B'), true, 'another account stays');
  const blocks = (out.payload as { message: { content: Record<string, unknown>[] } }).message.content;
  assert.deepEqual(blocks[0]?.content, [{ type: 'text', text: GOOGLE_CONTENT_EXPIRED }]);
  assert.equal(markOf(out.payload)?.erased_reason, 'disconnected');
  assert.equal(markOf(out.payload)?.erased_at, now + 1);
  assert.equal((out.payload as { tool_use_result: unknown }).tool_use_result, GOOGLE_CONTENT_EXPIRED);
  // Already erased: nothing more to do.
  assert.equal(eraseGoogleResultsIn(out.payload, { account: ACCOUNT, reason: 'disconnected', now }), null);
  // Past its deadline, the retention takes it.
  const expired = eraseGoogleResultsIn(payload, { expiredBy: now + 31 * 86_400_000, reason: 'retention', now });
  assert.deepEqual(expired?.toolUseIds, ['a', 'b']);
});
