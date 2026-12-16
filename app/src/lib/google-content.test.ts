/**
 * The mark of a Google tool result, as the thread reads it: validated, shown
 * only while its date is ahead and its account connected, and a conversation
 * that holds one kept out of the cache of recent ones.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  accountOfMark, googleContentGone, googleContentState, holdsGoogleContent, parseGoogleAccountNames, readGoogleContentMark,
  type GoogleContentMark,
} from './google-content';

const NOW = Date.UTC(2026, 11, 4, 12);
const DAY = 86_400_000;
const ACCOUNT = '0123456789abcdef';
const mark = (over: Record<string, unknown> = {}): GoogleContentMark =>
  readGoogleContentMark({ source: 'google', account: ACCOUNT, service: 'gmail', expires_at: NOW + 30 * DAY, ...over })!;

test('a mark is read only when it is a Google mark of a readable account', () => {
  assert.deepEqual(mark(), { source: 'google', account: ACCOUNT, service: 'gmail', expires_at: NOW + 30 * DAY });
  assert.equal(mark({ account: '01234567' }).account, '01234567', 'the 8-hex prefix of an unresolved account');
  assert.equal(mark({ service: 'photos' }).service, null);
  assert.equal(readGoogleContentMark({ source: 'slack', account: ACCOUNT, expires_at: NOW }), null);
  assert.equal(readGoogleContentMark({ source: 'google', account: ACCOUNT }), null);
  assert.equal(readGoogleContentMark({ source: 'google', account: '<img src=x>', expires_at: NOW }), null);
  assert.equal(readGoogleContentMark(null), null);
  assert.equal(readGoogleContentMark('google'), null);
});

test('an erased mark keeps its cause, retention when the daemon said nothing', () => {
  assert.deepEqual(mark({ erased_at: NOW, erased_reason: 'disconnected' }).erased_reason, 'disconnected');
  assert.deepEqual(mark({ erased_at: NOW }).erased_reason, 'retention');
  assert.deepEqual(mark({ erased_at: NOW, erased_reason: 'whatever' }).erased_reason, 'retention');
});

test('live until its date, expired from it, and erased whatever the date', () => {
  assert.deepEqual(googleContentState(mark(), NOW), { kind: 'live', expiresAt: NOW + 30 * DAY });
  assert.deepEqual(googleContentState(mark(), NOW + 30 * DAY), { kind: 'expired', reason: 'retention', at: NOW + 30 * DAY });
  assert.deepEqual(
    googleContentState(mark({ erased_at: NOW - DAY, erased_reason: 'disconnected' }), NOW),
    { kind: 'expired', reason: 'disconnected', at: NOW - DAY },
  );
});

test('an account missing from a list that could be read is a disconnected one; an unknown list hides nothing', () => {
  const connected = [{ id: ACCOUNT, email: 'rom@example.com' }];
  assert.equal(googleContentState(mark(), NOW, connected).kind, 'live');
  assert.equal(googleContentState(mark({ account: '01234567' }), NOW, connected).kind, 'live', 'a prefix matches its account');
  assert.deepEqual(googleContentState(mark(), NOW, []), { kind: 'expired', reason: 'disconnected', at: null });
  assert.equal(googleContentState(mark(), NOW, null).kind, 'live');
  assert.equal(accountOfMark(mark(), connected)?.email, 'rom@example.com');
  assert.equal(accountOfMark(mark({ account: '' }), connected), null, 'an empty account names nobody');
});

test('content past its date is not kept in the thread', () => {
  assert.equal(googleContentGone(mark(), NOW), false);
  assert.equal(googleContentGone(mark(), NOW + 31 * DAY), true);
  assert.equal(googleContentGone(mark({ erased_at: NOW }), NOW), true);
  assert.equal(googleContentGone(null, NOW), false);
});

test('a thread with Google content not erased yet stays out of the cache', () => {
  assert.equal(holdsGoogleContent([{ tools: [{}] }, {}]), false);
  assert.equal(holdsGoogleContent([{ tools: [{ google: mark({ erased_at: NOW }) }] }]), false);
  assert.equal(holdsGoogleContent([{}, { tools: [{}, { google: mark() }] }]), true);
});

test('the accounts answer is reduced to ids and emails', () => {
  assert.deepEqual(
    parseGoogleAccountNames({ connector: {}, accounts: [{ id: ACCOUNT, email: 'rom@example.com', state: 'ok' }, { id: 1 }] }),
    [{ id: ACCOUNT, email: 'rom@example.com' }],
  );
  assert.equal(parseGoogleAccountNames({ error: 'forbidden' }), null);
  assert.equal(parseGoogleAccountNames(null), null);
});
