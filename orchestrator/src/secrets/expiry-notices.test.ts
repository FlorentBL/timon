// Isolates TIMON_HOME BEFORE any module touching Timon state (see test-home.ts).
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dbApi, type SecretWithGrants } from '../db.js';
import { EXPIRY_NOTICE_PREFIX, checkSecretExpiries, expiryNotice, expiryStage, type ExpiryNotices } from './expiry-notices.js';

const NOW = Date.UTC(2026, 11, 16, 9, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

function secret(id: string, end: number | null): SecretWithGrants {
  return {
    id, name: `S_${id.toUpperCase()}`, value_enc: 'enc:1:x', mode: 'inject', broker_spec: null, note: null,
    created_at: NOW - 90 * DAY, updated_at: NOW - 90 * DAY,
    grants: [{ scope_kind: 'everyone', scope_ref: null }],
    conditions: end === null ? [] : [{ kind: 'expires_at', ref: String(end) }],
  };
}

function recorder(): ExpiryNotices & { raised: string[]; resolved: string[] } {
  const raised: string[] = [];
  const resolved: string[] = [];
  return { raised, resolved, raise: (anchor, title) => { raised.push(`${anchor} ${title}`); }, resolve: (anchor) => { resolved.push(anchor); } };
}

function clear(): void {
  for (const key of Object.keys(dbApi.getAllSettings())) if (key.startsWith(EXPIRY_NOTICE_PREFIX)) dbApi.deleteSetting(key);
}

test('three moments: a week before, the day before, once ended', () => {
  assert.equal(expiryStage(NOW + 30 * DAY, NOW), null);
  assert.equal(expiryStage(NOW + 6 * DAY, NOW), 'week');
  assert.equal(expiryStage(NOW + 20 * 60 * 60 * 1000, NOW), 'day');
  assert.equal(expiryStage(NOW - 1, NOW), 'ended');
  assert.match(expiryNotice('API_KEY', 'week', NOW + 3 * DAY, NOW).title, /API_KEY ends in 3 days/);
  assert.match(expiryNotice('API_KEY', 'ended', NOW - DAY, NOW).title, /API_KEY has ended/);
});

test('each moment is said once, the next one replaces it, a restart says nothing again', () => {
  clear();
  const n = recorder();
  const s = secret('a', NOW + 5 * DAY);
  assert.deepEqual(checkSecretExpiries(n, NOW, [s]), ['S_A:week']);
  assert.deepEqual(checkSecretExpiries(n, NOW + 60_000, [s]), [], 'nothing new an hour later');
  assert.deepEqual(checkSecretExpiries(n, NOW + 4.5 * DAY, [s]), ['S_A:day']);
  assert.deepEqual(n.resolved, ['secret-expiry:a'], 'the week card closes when the day card comes');
  assert.deepEqual(checkSecretExpiries(n, NOW + 6 * DAY, [s]), ['S_A:ended']);
  assert.deepEqual(checkSecretExpiries(n, NOW + 7 * DAY, [s]), []);
});

test('an end date pushed back far closes the card; a new end date starts over', () => {
  clear();
  const n = recorder();
  checkSecretExpiries(n, NOW, [secret('b', NOW + 2 * DAY)]);
  assert.deepEqual(checkSecretExpiries(n, NOW, [secret('b', NOW + 60 * DAY)]), []);
  assert.deepEqual(n.resolved, ['secret-expiry:b']);
  assert.equal(dbApi.getAllSettings()[`${EXPIRY_NOTICE_PREFIX}b`], undefined);
  assert.deepEqual(checkSecretExpiries(n, NOW + 55 * DAY, [secret('b', NOW + 60 * DAY)]), ['S_B:week']);
});

test('a deleted secret closes its card and is forgotten; a secret without end date says nothing', () => {
  clear();
  const n = recorder();
  checkSecretExpiries(n, NOW, [secret('c', NOW + DAY / 2), secret('d', null)]);
  assert.equal(n.raised.length, 1);
  checkSecretExpiries(n, NOW, [secret('d', null)]);
  assert.deepEqual(n.resolved, ['secret-expiry:c']);
  assert.equal(dbApi.getAllSettings()[`${EXPIRY_NOTICE_PREFIX}c`], undefined);
});
