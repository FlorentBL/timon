/**
 * `@timon-ai/plugin-check` (MIT, `packages/plugin-check/`) is the source of
 * the rules `timon plugin check` runs; the daemon compiles a generated copy of
 * it (`plugins/plugin-check/`). This holds the copy equal to the package, and
 * the package free of the daemon: the marketplace verifier installs it alone,
 * with no Timon home and no network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PACKAGE_SRC = join(REPO, 'packages', 'plugin-check', 'src');

type Gen = { staleFiles(): string[] };
const gen = await import(pathToFileURL(join(REPO, 'packages', 'plugin-check', 'scripts', 'gen-daemon-copy.mjs')).href) as Gen;

test('the daemon copy of @timon-ai/plugin-check matches the package', () => {
  assert.deepEqual(gen.staleFiles(), [], 'run `node packages/plugin-check/scripts/gen-daemon-copy.mjs`');
});

test('the package imports nothing but Node built-ins and its own modules', () => {
  const offenders: string[] = [];
  for (const name of readdirSync(PACKAGE_SRC).filter((n) => n.endsWith('.ts'))) {
    const text = readFileSync(join(PACKAGE_SRC, name), 'utf8');
    for (const m of text.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const spec = m[1] ?? m[2] ?? '';
      if (!spec.startsWith('node:') && !/^\.\/[\w.-]+\.js$/.test(spec)) offenders.push(`${name}: ${spec}`);
    }
  }
  assert.deepEqual(offenders, []);
});
