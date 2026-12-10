import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, sep } from 'node:path';

/**
 * What the app server reads before its first page. On a Windows machine just
 * updated, every file is new to Defender, which scans it at its first
 * opening: the interface came about 30 s after the window, mostly because of
 * the two loads guarded here (docs/WINDOWS-UPDATE-DUREE.md).
 */

const appDir = join(__dirname, '..', '..');
const nextRequire = createRequire(join(appDir, 'package.json'));

type LoadConfig = (phase: string, dir: string, opts?: { silent?: boolean }) => Promise<{ experimental: { preloadEntriesOnStart?: boolean } }>;

test('Next does not load every route before the server listens', async () => {
  const configModule = nextRequire('next/dist/server/config') as { default: LoadConfig };
  const constants = nextRequire('next/dist/shared/lib/constants') as { PHASE_PRODUCTION_SERVER: string };
  const config = await configModule.default(constants.PHASE_PRODUCTION_SERVER, appDir, { silent: true });
  assert.equal(config.experimental.preloadEntriesOnStart, false);
});

const jsdomLoaded = (): boolean => Object.keys(require.cache).some((file) => file.includes(`${sep}jsdom${sep}`));

test('the markdown module loads its server DOM on the first sanitize, not on import', async () => {
  assert.equal(jsdomLoaded(), false, 'jsdom loaded before the test even started');
  const markdown = await import('./markdown');
  assert.equal(jsdomLoaded(), false, 'importing the markdown module loaded jsdom');
  const html = markdown.mdToSafeHtml('**bold** <img src=x onerror=alert(1)> [x](javascript:alert(1))');
  assert.equal(jsdomLoaded(), true);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.doesNotMatch(html, /onerror|javascript:/);
});
