/**
 * Timon's Google "agents" OAuth client is injected at build time and never
 * committed (desktop/scripts/google-agent-client.mjs): Google's API terms ask
 * us to keep our client credentials to ourselves. This guard refuses a Google
 * client secret anywhere in the tracked tree, tests included (they use values
 * of another shape), and checks that the file a build writes stays ignored.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GOOGLE_AGENT_CLIENT_SOURCE } from '../desktop/scripts/google-agent-client.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// The prefix Google gives every client secret it issues.
const GOOGLE_CLIENT_SECRET = /\bGOCSPX-[A-Za-z0-9_-]{20,}/;

test('no Google client secret in the tracked tree', () => {
  const run = spawnSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.equal(run.status, 0, run.stderr);
  const tracked = run.stdout.split('\0').filter(Boolean);
  assert.ok(tracked.length > 100, 'git ls-files lists the repository');
  const found = [];
  for (const file of tracked) {
    let buf;
    // A tracked file deleted in the working tree, or a submodule: nothing to read.
    try { buf = readFileSync(join(ROOT, ...file.split('/'))); } catch { continue; }
    if (buf.subarray(0, 8000).includes(0)) continue;
    buf.toString('utf8').split(/\r?\n/).forEach((line, n) => {
      // The location only: the failure message must not publish the value.
      if (GOOGLE_CLIENT_SECRET.test(line)) found.push(`${file}:${n + 1}`);
    });
  }
  assert.deepEqual(found, [], 'a Google client secret is committed; the official pair goes through the build secrets');
});

test('the Google client file a build writes is ignored by git', () => {
  const file = ['orchestrator', ...GOOGLE_AGENT_CLIENT_SOURCE].join('/');
  const run = spawnSync('git', ['check-ignore', '--no-index', '-q', file], { cwd: ROOT });
  assert.equal(run.status, 0, `${file} is not ignored by git`);
});
