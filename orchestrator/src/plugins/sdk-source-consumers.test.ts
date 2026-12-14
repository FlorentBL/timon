/**
 * The examples and plugins of this repository read the SDK from its sources
 * (`paths` `@timon-ai/sdk` → `packages/sdk/src/index.ts`), so their tsconfig
 * type-checks the contract inside THEIR type environment. Nothing else runs
 * those tsconfigs: when the contract moved into the SDK, `plugins/github-issues`
 * went from 0 to 52 errors and nobody saw it. This test runs `tsc --noEmit` on
 * every one of them.
 *
 * The npm side of the same question (a consumer that loads no global types)
 * is `packages/sdk/scripts/verify-consumer.mjs`, run by `sdk-package.test.ts`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const TSC = join(REPO, 'orchestrator', 'node_modules', 'typescript', 'bin', 'tsc');
/** Eight projects read the SDK sources when this test was written: fewer means the scan went blind. */
const KNOWN_AT_LEAST = 8;

/** Every `examples/*` and `plugins/*` project whose tsconfig points at the SDK sources. */
function sourceConsumers(): string[] {
  const found: string[] = [];
  for (const parent of ['examples', 'plugins']) {
    for (const entry of readdirSync(join(REPO, parent), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const tsconfig = join(REPO, parent, entry.name, 'tsconfig.json');
      if (existsSync(tsconfig) && readFileSync(tsconfig, 'utf8').includes('packages/sdk/src')) found.push(`${parent}/${entry.name}`);
    }
  }
  return found.sort();
}

const consumers = sourceConsumers();

test('the scan finds the projects that read the SDK sources', () => {
  assert.ok(consumers.length >= KNOWN_AT_LEAST, `only ${consumers.length} found: ${consumers.join(', ')}`);
});

for (const project of consumers) {
  test(`${project} type-checks against the SDK sources`, { timeout: 90_000 }, () => {
    const result = spawnSync(process.execPath, [TSC, '--noEmit', '-p', join(REPO, ...project.split('/'))], {
      cwd: REPO, encoding: 'utf8', timeout: 80_000, maxBuffer: 16 * 1024 * 1024,
    });
    assert.equal(result.status, 0, `tsc on ${project}:\n${result.stdout}${result.stderr}`);
  });
}
