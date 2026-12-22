/**
 * The registry of holders is the one list the rotation and the inventory read.
 */
import '../test-home.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '../db.js';
import { HOLDERS, listHolders, rotatingColumns, rotatingPluginKvPrefixes } from './holders.js';
import { SEALED_COLUMNS, machineTokenIdentity } from './sealed-columns.js';
import { sealWithVault, rekeyVault, openWithVault, pluginKvIdentity } from './store.js';
import { dbApi } from '../db.js';

test('the rotation walks the registry: its prefixes and its columns', () => {
  assert.deepEqual(rotatingPluginKvPrefixes(), ['@settings/', '@connections/', '@secrets/']);
  assert.deepEqual(SEALED_COLUMNS, rotatingColumns());
  assert.deepEqual(
    SEALED_COLUMNS.map((c) => `${c.table}.${c.column}`),
    ['machines.token_enc', 'triggers.secret', 'triggers.outbound_secret', 'mcp_oauth_pending.flow'],
  );
});

test('every holder has a unique id, and only a keychain holder skips the rotation', () => {
  const ids = HOLDERS.map((h) => h.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(HOLDERS.filter((h) => !h.rotates).map((h) => h.id), ['browser-native']);
});

test('the counters follow what is sealed, and a rotation keeps them', () => {
  db.exec(`CREATE TABLE IF NOT EXISTS machines (id TEXT PRIMARY KEY, token_enc TEXT NOT NULL)`);
  db.prepare(`INSERT INTO machines (id, token_enc) VALUES (?, ?)`).run('m-1', sealWithVault('tdev', machineTokenIdentity('m-1')));
  const identity = pluginKvIdentity('acme', '@settings/token');
  dbApi.pluginKvSet('acme', '@settings/token', sealWithVault('plugin-value', identity));
  const browser = pluginKvIdentity('@timon/browser-embedded', '@settings/browser-credentials/p/bc-1');
  dbApi.pluginKvSet('@timon/browser-embedded', '@settings/browser-credentials/p/bc-1', sealWithVault('pw', browser));

  const count = (id: string) => listHolders().find((h) => h.id === id)!.count;
  assert.equal(count('machines'), 1);
  assert.equal(count('plugin-settings'), 1, 'browser passwords are counted apart');
  assert.equal(count('browser-credentials'), 1);
  assert.equal(count('trigger-incoming'), 0, 'a missing table holds nothing');

  rekeyVault();
  assert.equal(count('machines'), 1);
  assert.equal(openWithVault(dbApi.pluginKvGet('acme', '@settings/token')!, identity), 'plugin-value');
  assert.equal(openWithVault(dbApi.pluginKvGet('@timon/browser-embedded', '@settings/browser-credentials/p/bc-1')!, browser), 'pw');
});
