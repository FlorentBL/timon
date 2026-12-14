/**
 * The provider bench (`@timon-ai/provider-testing`, AGPL, test-only) as a plugin
 * author outside the repository meets it: built with the SDK, both staged under
 * `node_modules/@timon-ai/` of a project with no other link to this checkout,
 * the provider and dictation examples type-checked in `NodeNext` with their tests,
 * and their conformance tests run from there. The steps are `packages/
 * provider-testing/scripts/verify-consumer.mjs`, which a human can also run
 * (`--keep` to look inside).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const SCRIPT = resolve(import.meta.dirname, '..', '..', '..', 'packages', 'provider-testing', 'scripts', 'verify-consumer.mjs');

test('the built provider bench works for a plugin author outside the repository', { timeout: 110_000 }, () => {
  const result = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', timeout: 100_000, maxBuffer: 16 * 1024 * 1024 });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /type-check the examples and their tests[\s\S]*✓ tsc/);
  for (const example of ['plugin-provider', 'plugin-provider-cursor', 'plugin-remote-backend', 'plugin-dictation']) {
    assert.match(result.stdout, new RegExp(`✓ ${example} conformance`));
  }
  assert.match(result.stdout, /✓ `\.claude` refused to a third party, `\.acme` allowed/);
});
