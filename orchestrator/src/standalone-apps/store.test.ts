/**
 * The app list survives what a disk does to it: written whole through a
 * renamed temporary file, and an unreadable file set aside before the next
 * write rather than overwritten.
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StandaloneAppStore, sameAppName } from './store.js';

const fresh = () => join(mkdtempSync(join(tmpdir(), 'timon-standalone-store-')), 'standalone-apps.json');

// Built from code points so the source stays ASCII: one name spelt decomposed
// (e + combining acute), the same one composed.
const DECOMPOSED = `Cafe${String.fromCodePoint(0x301)}`;
const COMPOSED = `Caf${String.fromCodePoint(0xe9)}`;

test('apps are created, updated and removed, and the file holds the list only', () => {
  const file = fresh();
  let now = 1000;
  const store = new StandaloneAppStore(file, () => now);
  const app = store.create({ pluginId: 'acme-mail', ownerUserId: 'u1', name: DECOMPOSED, logo: null });
  assert.equal(app.name, COMPOSED, 'names are stored composed');
  assert.equal(app.createdAt, 1000);
  now = 2000;
  assert.equal(store.update(app.id, { name: 'Mail' })?.updatedAt, 2000);
  assert.equal(store.update('app_0000000000000000', { name: 'x' }), null);
  assert.deepEqual(store.ownedBy('u1').map((a) => a.name), ['Mail']);
  assert.deepEqual(store.ownedBy('u2'), []);
  assert.equal(store.remove(app.id)?.id, app.id);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { version: 1, apps: [] });
  assert.deepEqual(readdirSync(join(file, '..')), ['standalone-apps.json'], 'no temporary file left behind');
});

test('an unreadable file is set aside at the next write, never overwritten', () => {
  const file = fresh();
  writeFileSync(file, '{ not json');
  const store = new StandaloneAppStore(file, () => 42);
  assert.deepEqual(store.list(), []);
  store.create({ pluginId: 'acme-mail', ownerUserId: 'u1', name: 'Mail', logo: null });
  assert.equal(readFileSync(`${file}.corrupt-42`, 'utf8'), '{ not json');
  assert.equal(store.list().length, 1);
  assert.ok(existsSync(file));
});

test('names that a case-blind disk would mix up are the same name', () => {
  assert.ok(sameAppName('Mail', 'mAIL'));
  assert.ok(sameAppName(COMPOSED, DECOMPOSED));
  assert.ok(!sameAppName('Mail', 'Mail 2'));
});
