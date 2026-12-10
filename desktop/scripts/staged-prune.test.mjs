import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { planPrune, pruneStagedTree } from './staged-prune.mjs';
import { assertPackagedPruned } from './release-hooks.mjs';

/** A tree with `files` (POSIX paths → content) under a fresh temporary folder. */
function tree(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'timon-prune-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, content] of Object.entries(files)) {
    const path = join(root, ...file.split('/'));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}

const planned = (root) => planPrune(root).map(({ file }) => file);

test('TODO #1273: documentation, types, maps, C sources and CI files leave node_modules, code stays', (t) => {
  const root = tree(t, {
    'node_modules/pkg/package.json': { name: 'pkg', main: 'lib/index.js' },
    'node_modules/pkg/LICENSE': '',
    'node_modules/pkg/README.md': '',
    'node_modules/pkg/CHANGELOG.md': '',
    'node_modules/pkg/lib/index.js': '',
    'node_modules/pkg/lib/index.cjs': '',
    'node_modules/pkg/lib/index.d.ts': '',
    'node_modules/pkg/lib/index.d.cts': '',
    'node_modules/pkg/lib/index.js.map': '',
    'node_modules/pkg/lib/data.json': '',
    'node_modules/pkg/src/index.ts': '',
    'node_modules/pkg/src/addon.cc': '',
    'node_modules/pkg/src/addon.h': '',
    'node_modules/pkg/src/sqlite3.c': '',
    'node_modules/pkg/.eslintrc.json': '',
    'node_modules/pkg/.travis.yml': '',
    'node_modules/pkg/.github/FUNDING.yml': '',
    'node_modules/pkg/node_modules/nested/package.json': { name: 'nested' },
    'node_modules/pkg/node_modules/nested/license': '',
    'node_modules/pkg/node_modules/nested/index.js': '',
    'node_modules/pkg/node_modules/nested/index.d.ts': '',
  });
  assert.deepEqual(planned(root), [
    'node_modules/pkg/.eslintrc.json',
    'node_modules/pkg/.github/FUNDING.yml',
    'node_modules/pkg/.travis.yml',
    'node_modules/pkg/CHANGELOG.md',
    'node_modules/pkg/README.md',
    'node_modules/pkg/lib/index.d.cts',
    'node_modules/pkg/lib/index.d.ts',
    'node_modules/pkg/lib/index.js.map',
    'node_modules/pkg/node_modules/nested/index.d.ts',
    'node_modules/pkg/src/addon.cc',
    'node_modules/pkg/src/addon.h',
    'node_modules/pkg/src/index.ts',
  ], 'not listed by the study, so kept: .c, .json, and every .js');
});

test('TODO #1273: what lies outside node_modules is never pruned, Markdown included', (t) => {
  const root = tree(t, {
    'public-docs/index.md': '',
    'presets/agent/SOUL.md': '',
    'dist/index.js.map': '',
    'src/main.ts': '',
    '.github/ci.yml': '',
    'node_modules/pkg/package.json': { name: 'pkg' },
  });
  assert.deepEqual(planned(root), []);
});

test('TODO #1273: the licences of the dependencies travel, and so does the README of a package without one', (t) => {
  const root = tree(t, {
    'node_modules/a/package.json': { name: 'a' },
    'node_modules/a/LICENSE.md': '',
    'node_modules/a/NOTICE.md': '',
    'node_modules/a/AUTHORS.md': '',
    'node_modules/a/README.md': '',
    'node_modules/cookie-signature/package.json': { name: 'cookie-signature' },
    'node_modules/cookie-signature/Readme.md': 'MIT licence text',
    'node_modules/cookie-signature/History.md': '',
    'node_modules/cookie-signature/docs/README.md': '',
    'node_modules/@scope/b/package.json': { name: '@scope/b' },
    'node_modules/@scope/b/licence.md': '',
  });
  assert.deepEqual(planned(root), [
    'node_modules/a/README.md',
    'node_modules/cookie-signature/History.md',
    'node_modules/cookie-signature/docs/README.md',
  ]);
});

test('TODO #1273: a file a package.json names as a runtime entry stays, whatever its extension', (t) => {
  const root = tree(t, {
    'node_modules/ts-main/package.json': { name: 'ts-main', main: './index.ts', bin: { run: 'cli.mts' } },
    'node_modules/ts-main/index.ts': '',
    'node_modules/ts-main/cli.mts': '',
    'node_modules/ts-main/other.ts': '',
    'node_modules/bare/package.json': { name: 'bare', main: 'lib/entry' },
    'node_modules/bare/lib/entry.ts': '',
    // Cordis: `./src/*` exposes its sources; `types` is no runtime condition.
    'node_modules/cordis/package.json': { name: 'cordis', exports: { '.': { types: './lib/index.d.ts', default: './lib/index.js' }, './src/*': './src/*' } },
    'node_modules/cordis/lib/index.js': '',
    'node_modules/cordis/lib/index.d.ts': '',
    'node_modules/cordis/src/fiber.ts': '',
    'node_modules/cordis/src/types.d.ts': '',
    // zod: a custom condition names a source; a pattern exposes a folder of code and declarations.
    'node_modules/zod/package.json': { name: 'zod', exports: { '.': { '@zod/source': './src/index.ts', types: './index.d.cts', require: './index.cjs' }, './v4/locales/*': { types: './v4/locales/*.d.cts', require: './v4/locales/*' } } },
    'node_modules/zod/index.cjs': '',
    'node_modules/zod/index.d.cts': '',
    'node_modules/zod/src/index.ts': '',
    'node_modules/zod/src/helpers.ts': '',
    'node_modules/zod/v4/locales/fr.cjs': '',
    'node_modules/zod/v4/locales/fr.d.cts': '',
  });
  assert.deepEqual(planned(root), [
    'node_modules/cordis/lib/index.d.ts',
    'node_modules/cordis/src/types.d.ts',
    'node_modules/ts-main/other.ts',
    'node_modules/zod/index.d.cts',
    'node_modules/zod/src/helpers.ts',
    'node_modules/zod/v4/locales/fr.d.cts',
  ]);
});

test('TODO #1273: YAML a package could read stays, only dot-files and dot-folders go', (t) => {
  const root = tree(t, {
    'node_modules/jws/package.json': { name: 'jws' },
    'node_modules/jws/opslevel.yml': '',
    'node_modules/ua/regexes.yaml': '',
    'node_modules/ua/.circleci/config.yml': '',
    'node_modules/debug/.coveralls.yml': '',
  });
  assert.deepEqual(planned(root), ['node_modules/debug/.coveralls.yml', 'node_modules/ua/.circleci/config.yml']);
});

test('TODO #1273: pruning removes the files and the folders it emptied, never a folder that was empty', (t) => {
  const root = tree(t, {
    'node_modules/pkg/package.json': { name: 'pkg' },
    'node_modules/pkg/LICENSE': '',
    'node_modules/pkg/index.js': '',
    'node_modules/pkg/.github/workflows/ci.yml': '',
    'node_modules/pkg/types/index.d.ts': '',
  });
  mkdirSync(join(root, 'node_modules', 'pkg', 'empty'));
  const removed = pruneStagedTree(root);
  assert.deepEqual(removed.map(({ kind }) => kind).sort(), ['CI configuration', 'TypeScript']);
  assert.ok(!existsSync(join(root, 'node_modules', 'pkg', '.github')), 'emptied, then removed up to the package');
  assert.ok(!existsSync(join(root, 'node_modules', 'pkg', 'types')));
  assert.ok(existsSync(join(root, 'node_modules', 'pkg', 'empty')), 'empty before: not ours to remove');
  assert.ok(existsSync(join(root, 'node_modules', 'pkg', 'index.js')));
  assert.deepEqual(planPrune(root), [], 'a second pass finds nothing');
});

test('a pruned folder whose pruned subfolder already removed it is skipped, not read', (t) => {
  // The Windows build of 0.1.15-rc.1 died on ENOENT here: `lib/types/sub` climbed and removed `lib/types`, then `lib/types` was read.
  const root = tree(t, {
    'node_modules/pkg/package.json': { name: 'pkg', main: 'lib/index.js' },
    'node_modules/pkg/LICENSE': '',
    'node_modules/pkg/lib/index.js': '',
    'node_modules/pkg/lib/types/a.d.ts': '',
    'node_modules/pkg/lib/types/sub/b.d.ts': '',
  });
  const removed = pruneStagedTree(root);
  assert.deepEqual(removed.map(({ file }) => file), [
    'node_modules/pkg/lib/types/a.d.ts',
    'node_modules/pkg/lib/types/sub/b.d.ts',
  ]);
  assert.ok(!existsSync(join(root, 'node_modules', 'pkg', 'lib', 'types')));
  assert.ok(existsSync(join(root, 'node_modules', 'pkg', 'lib', 'index.js')));
});

test('TODO #1273: a package built from an unpruned build-resources stops the pack, by name', (t) => {
  const resources = tree(t, {
    'app/node_modules/next/package.json': { name: 'next' },
    'app/node_modules/next/LICENSE': '',
    'app/node_modules/next/dist/server.js': '',
    'orchestrator/node_modules/zod/package.json': { name: 'zod' },
    'orchestrator/node_modules/zod/LICENSE': '',
    'orchestrator/node_modules/zod/index.cjs': '',
  });
  assertPackagedPruned(resources);
  writeFileSync(join(resources, 'orchestrator', 'node_modules', 'zod', 'index.d.cts'), '');
  assert.throws(() => assertPackagedPruned(resources), /1 file\(s\) no runtime opens reached .*zod\/index\.d\.cts/s);
});
