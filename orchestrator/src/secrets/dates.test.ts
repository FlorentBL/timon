/**
 * Dates on grants and conditions (secrets refonte, 3b): the migration that
 * dates the old rows, the date a new grant gets, a lifted condition counting
 * as an opening, and `granted_at` in "who receives what".
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, dbApi, migrateSecretDates } from '../db.js';
import { computeEffective } from './effective.js';
import { toPublicSecret } from './store.js';

const mk = (name: string, updatedAt?: number) => {
  const id = dbApi.createSecret({ name, value_enc: `enc:1:iv:tag:${name}`, mode: 'inject' }).id;
  if (updatedAt !== undefined) db.prepare('UPDATE secrets SET updated_at = ? WHERE id = ?').run(updatedAt, id);
  return id;
};

test('migration: rows without a date get their secret\'s updated_at, once, and a second run changes nothing', () => {
  const id = mk('DATED_OLD', 1_000);
  db.prepare('INSERT INTO secret_grants (secret_id, scope_kind, scope_ref, created_at) VALUES (?, ?, ?, NULL)').run(id, 'project', 'p1');
  db.prepare('INSERT INTO secret_restrictions (secret_id, kind, ref, created_at) VALUES (?, ?, ?, NULL)').run(id, 'backend', 'claude');
  migrateSecretDates();
  assert.equal(dbApi.listSecretGrants(id)[0]!.created_at, 1_000);
  assert.equal(dbApi.listSecretConditions(id)[0]!.created_at, 1_000);

  db.prepare('UPDATE secrets SET updated_at = 9_000 WHERE id = ?').run(id);
  migrateSecretDates();
  assert.equal(dbApi.listSecretGrants(id)[0]!.created_at, 1_000, 'a dated row is never rewritten');
  dbApi.deleteSecret(id);
});

test('migration: a database from before the column gets it, with its rows dated', () => {
  const id = mk('DATED_LEGACY', 4_000);
  dbApi.addSecretGrant(id, 'agent', 'a1');
  // Rebuild the two tables as an older release had them: no created_at.
  db.exec(`
    CREATE TABLE grants_old AS SELECT secret_id, scope_kind, scope_ref FROM secret_grants;
    DROP INDEX ux_secret_grants;
    DROP TABLE secret_grants;
    CREATE TABLE secret_grants (secret_id TEXT NOT NULL, scope_kind TEXT NOT NULL, scope_ref TEXT,
      PRIMARY KEY (secret_id, scope_kind, scope_ref), FOREIGN KEY (secret_id) REFERENCES secrets(id) ON DELETE CASCADE);
    CREATE UNIQUE INDEX ux_secret_grants ON secret_grants(secret_id, scope_kind, COALESCE(scope_ref, ''));
    INSERT INTO secret_grants SELECT * FROM grants_old;
    DROP TABLE grants_old;
  `);
  migrateSecretDates();
  migrateSecretDates();
  const cols = (db.prepare('PRAGMA table_info(secret_grants)').all() as { name: string }[]).map((c) => c.name);
  assert.equal(cols.filter((c) => c === 'created_at').length, 1);
  assert.deepEqual(dbApi.listSecretGrants(id).map((g) => g.created_at), [4_000]);
  dbApi.deleteSecret(id);
});

test('a new grant and a new condition carry their date, and granting again keeps the first one', async () => {
  const id = mk('DATED_NEW');
  const before = Date.now();
  dbApi.addSecretGrant(id, 'project', 'p1');
  dbApi.addSecretCondition(id, 'backend', 'claude');
  const first = dbApi.listSecretGrants(id)[0]!.created_at!;
  assert.ok(first >= before);
  assert.ok(dbApi.listSecretConditions(id)[0]!.created_at! >= before);
  db.prepare('UPDATE secret_grants SET created_at = 5 WHERE secret_id = ?').run(id);
  dbApi.addSecretGrant(id, 'project', 'p1');
  assert.equal(dbApi.listSecretGrants(id)[0]!.created_at, 5, 're-granting is a no-op');
  const pub = toPublicSecret(dbApi.getSecret(id)!);
  assert.equal(pub.grants[0]!.created_at, 5, 'the public shape carries the date');
  assert.ok(typeof pub.conditions[0]!.created_at === 'number');
  dbApi.deleteSecret(id);
});

test('lifting a condition counts as an opening; adding one or an unrelated edit does not', () => {
  const id = mk('DATED_LIFT');
  dbApi.addSecretGrant(id, 'project', 'p1');
  const setGrantDate = (at: number) => db.prepare('UPDATE secret_grants SET created_at = ? WHERE secret_id = ?').run(at, id);
  const grantDate = () => dbApi.listSecretGrants(id)[0]!.created_at!;

  setGrantDate(10);
  dbApi.addSecretCondition(id, 'backend', 'claude');
  assert.equal(grantDate(), 10, 'a condition narrows access: no opening');

  assert.equal(dbApi.removeSecretCondition(id, 'backend', 'claude'), true);
  assert.ok(grantDate() > 10, 'dropping the backend reservation widens access');

  setGrantDate(10);
  dbApi.removeSecretCondition(id, 'backend', 'claude');
  assert.equal(grantDate(), 10, 'removing nothing opens nothing');

  const soon = Date.now() + 60_000;
  dbApi.setSecretExpiry(id, soon);
  assert.equal(grantDate(), 10, 'a first expiry narrows');
  dbApi.setSecretExpiry(id, soon - 1_000);
  assert.equal(grantDate(), 10, 'an earlier expiry narrows');
  dbApi.setSecretExpiry(id, soon + 1_000);
  assert.ok(grantDate() > 10, 'a later expiry widens');
  setGrantDate(10);
  dbApi.setSecretExpiry(id, null);
  assert.ok(grantDate() > 10, 'lifting the expiry widens');
  dbApi.deleteSecret(id);
});

test('effective: granted_at is the date of the winning grant', () => {
  const rows = [
    { id: 'a', name: 'TOKEN_A', mode: 'inject' as const, updated_at: 0, value_enc: 'x', conditions: [],
      grants: [{ scope_kind: 'everyone' as const, scope_ref: null, created_at: 100 }, { scope_kind: 'project' as const, scope_ref: 'p1', created_at: 300 }] },
    { id: 'b', name: 'TOKEN_B', mode: 'inject' as const, updated_at: 0, value_enc: 'x', conditions: [],
      grants: [{ scope_kind: 'agent' as const, scope_ref: 'a1' }] },
  ];
  const out = computeEffective({ secrets: rows, target: { agent: 'a1', project: 'p1' }, lastUsed: new Map() });
  assert.equal(out.effective.find((e) => e.name === 'TOKEN_A')!.granted_at, 300, 'the project grant wins over everyone, and so does its date');
  assert.equal(out.effective.find((e) => e.name === 'TOKEN_B')!.granted_at, null, 'no date known: null, never invented');
});
