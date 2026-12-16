/**
 * Where `TIMON_RELEASES_URL` may come from: the environment and
 * `timon.config.json`, never the settings table, which a browser can write.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HOME = mkdtempSync(join(tmpdir(), 'timon-releases-override-'));
process.env.TIMON_HOME = HOME;
delete process.env.TIMON_RELEASES_URL;
const CONFIG = join(HOME, 'timon.config.json');
writeFileSync(CONFIG, JSON.stringify({}));

const { invalidateSettingsCache, setSetting, SETTINGS } = await import('../../settings.js');
const { resetConfig } = await import('../../config/load.js');
const { dbApi } = await import('../../db.js');
const { RELEASES_URL_SETTING, releasesUrlOverride } = await import('./releases-override.js');

function useConfig(settings: Record<string, string>): void {
  writeFileSync(CONFIG, JSON.stringify({ settings }));
  resetConfig();
  invalidateSettingsCache();
}

test('the settings table is ignored, and the settings API refuses the key', () => {
  assert.equal(RELEASES_URL_SETTING, 'TIMON_RELEASES_URL');
  assert.equal(SETTINGS.find((def) => def.key === RELEASES_URL_SETTING)?.hidden, true);
  const refused = setSetting(RELEASES_URL_SETTING, 'http://127.0.0.1:8765/r.json');
  assert.equal(refused.ok, false, 'PUT /api/ui/settings cannot set it');
  // A row written straight into the table (an older build, an import) is ignored all the same.
  dbApi.setSetting(RELEASES_URL_SETTING, 'http://127.0.0.1:8765/r.json');
  invalidateSettingsCache();
  assert.equal(releasesUrlOverride(), null);
});

test('timon.config.json sets it', () => {
  useConfig({ TIMON_RELEASES_URL: 'http://127.0.0.1:8765/timon-releases.json' });
  assert.equal(releasesUrlOverride(), 'http://127.0.0.1:8765/timon-releases.json');
  useConfig({ TIMON_RELEASES_URL: '   ' });
  assert.equal(releasesUrlOverride(), null, 'blank is no override');
});

test('the environment sets it, over the config file', () => {
  useConfig({ TIMON_RELEASES_URL: 'http://127.0.0.1:8765/from-config.json' });
  process.env.TIMON_RELEASES_URL = 'https://test.example/from-env.json';
  invalidateSettingsCache();
  try {
    assert.equal(releasesUrlOverride(), 'https://test.example/from-env.json');
  } finally {
    delete process.env.TIMON_RELEASES_URL;
    useConfig({});
  }
  assert.equal(releasesUrlOverride(), null);
  dbApi.deleteSetting(RELEASES_URL_SETTING);
});
