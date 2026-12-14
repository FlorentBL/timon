/**
 * `@timon-ai/sdk` is published under MIT and carries nothing of the daemon, which
 * is AGPL: what a plugin author installs must be theirs to ship under any
 * licence. The package is `dist/`, so this test builds it into a temporary folder
 * and reads what came out:
 *
 *   - every file is the output of a source of `packages/sdk/src/` (the package's
 *     MIT tree), or the copied `ui.d.ts`; nothing else is published;
 *   - no file sits under, imports from or names an `orchestrator/` path;
 *   - no file carries an AGPL notice, and the package says MIT.
 *
 * The conformance bench, which does run the daemon's code, is the separate
 * AGPL package `@timon-ai/provider-testing` (`packages/provider-testing`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const SDK = resolve(import.meta.dirname, '..', '..', '..', 'packages', 'sdk');

type Builder = { build(outDir?: string): string };

test('the built SDK holds only MIT files of its own, and nothing of the daemon', { timeout: 120_000 }, async () => {
  const manifest = JSON.parse(readFileSync(join(SDK, 'package.json'), 'utf8')) as { license?: string; files?: string[] };
  assert.equal(manifest.license, 'MIT');
  assert.deepEqual(manifest.files, ['dist'], 'the package publishes dist/ and nothing else');
  assert.match(readFileSync(join(SDK, 'LICENSE'), 'utf8'), /^MIT License/);

  const { build } = await import(pathToFileURL(join(SDK, 'scripts', 'build.mjs')).href) as Builder;
  const work = mkdtempSync(join(tmpdir(), 'timon-sdk-dist-'));
  try {
    const dist = build(join(work, 'dist'));
    const files = readdirSync(dist, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => relative(dist, join(e.parentPath ?? e.path, e.name)).split(sep).join('/'))
      .sort();
    assert.ok(files.length > 100, `only ${files.length} files: the build no longer emits the package`);

    const foreign = files.filter((file) => {
      if (file === 'ui.d.ts') return false;
      const source = file.replace(/\.d\.ts$|\.js$/, '.ts');
      return source === file || !existsSync(join(SDK, 'src', source));
    });
    assert.deepEqual(foreign, [], 'files of dist/ that no source of packages/sdk/src/ produced');

    const daemonPaths = files.filter((file) => file.split('/').includes('orchestrator'));
    assert.deepEqual(daemonPaths, [], 'dist/ holds a module of the daemon');

    const naming: string[] = [];
    const agpl: string[] = [];
    for (const file of files) {
      const text = readFileSync(join(dist, file), 'utf8');
      if (/orchestrator\//.test(text)) naming.push(file);
      if (/\bAGPL\b|Affero/i.test(text)) agpl.push(file);
    }
    assert.deepEqual(naming, [], 'files of dist/ that name a path of the daemon');
    assert.deepEqual(agpl, [], 'files of dist/ that carry an AGPL notice');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
