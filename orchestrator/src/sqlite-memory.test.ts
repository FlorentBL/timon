import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  readConfigFileSettings,
  SQLITE_CACHE_SETTING,
  SQLITE_MMAP_SETTING,
  sqliteMemoryPragmas,
} from './sqlite-memory.js';

const MB = 1024 * 1024;

test('defaults: a 64 MB page cache in KiB and a 256 MB memory map', () => {
  assert.deepEqual(sqliteMemoryPragmas({ env: {}, configSettings: {} }), { cacheSize: -65536, mmapSize: 256 * MB });
});

test('the environment wins over timon.config.json, which wins over the default', () => {
  const configSettings = { [SQLITE_CACHE_SETTING]: 128, [SQLITE_MMAP_SETTING]: '512' };
  assert.deepEqual(sqliteMemoryPragmas({ env: {}, configSettings }), { cacheSize: -128 * 1024, mmapSize: 512 * MB });
  const env = { [SQLITE_CACHE_SETTING]: '32', [SQLITE_MMAP_SETTING]: '0' };
  assert.deepEqual(sqliteMemoryPragmas({ env, configSettings }), { cacheSize: -32 * 1024, mmapSize: 0 });
});

test('an unreadable or out-of-range value falls through to the next layer', () => {
  const configSettings = { [SQLITE_CACHE_SETTING]: 96, [SQLITE_MMAP_SETTING]: 4096 };
  const env = { [SQLITE_CACHE_SETTING]: 'lots', [SQLITE_MMAP_SETTING]: '-1' };
  assert.deepEqual(sqliteMemoryPragmas({ env, configSettings }), { cacheSize: -96 * 1024, mmapSize: 256 * MB });
  assert.equal(sqliteMemoryPragmas({ env: { [SQLITE_CACHE_SETTING]: '0' }, configSettings: { [SQLITE_CACHE_SETTING]: true } }).cacheSize, -65536);
  assert.equal(sqliteMemoryPragmas({ env: { [SQLITE_CACHE_SETTING]: '' }, configSettings: {} }).cacheSize, -65536);
});

test('only the settings object of the config file is read, and a bad file is no value', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sqlite-memory-'));
  const file = join(dir, 'timon.config.json');
  assert.deepEqual(readConfigFileSettings(file), {});
  writeFileSync(file, '{ not json');
  assert.deepEqual(readConfigFileSettings(file), {});
  writeFileSync(file, JSON.stringify({ settings: [1] }));
  assert.deepEqual(readConfigFileSettings(file), {});
  writeFileSync(file, JSON.stringify({ version: 1, settings: { [SQLITE_MMAP_SETTING]: 128 } }));
  assert.deepEqual(readConfigFileSettings(file), { [SQLITE_MMAP_SETTING]: 128 });
});

test('the daemon connection opens with the resolved values', async () => {
  process.env[SQLITE_CACHE_SETTING] = '48';
  process.env[SQLITE_MMAP_SETTING] = '96';
  try {
    const { db } = await import('./db.js');
    assert.equal(db.pragma('cache_size', { simple: true }), -48 * 1024);
    assert.equal(db.pragma('mmap_size', { simple: true }), 96 * MB);
    assert.equal(db.pragma('journal_mode', { simple: true }), 'wal');
  } finally {
    delete process.env[SQLITE_CACHE_SETTING];
    delete process.env[SQLITE_MMAP_SETTING];
  }
});
