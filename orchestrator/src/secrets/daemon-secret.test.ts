/**
 * `daemonSecret`: the environment first, then the vault (a secret with no
 * recipient), then `secrets.env` with a warning that names the key only.
 */
import '../test-home.js';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { daemonSecret, daemonSecretEnv, resetDaemonSecretWarnings } from './daemon-secret.js';
import { createSecret } from './store.js';

const NAME = 'DAEMON_SECRET_PROBE';
const dir = mkdtempSync(join(tmpdir(), 'timon-daemon-secret-'));
const file = join(dir, 'secrets.env');
after(() => { delete process.env[NAME]; });

function captureWarnings(run: () => void): string[] {
  const seen: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => { seen.push(args.join(' ')); };
  try { run(); } finally { console.warn = original; }
  return seen;
}

test('nothing anywhere gives an empty string', () => {
  delete process.env[NAME];
  assert.equal(daemonSecret(NAME, file), '');
});

test('the file is the last resort, and warns once with the name only', () => {
  writeFileSync(file, `${NAME}=file-value\n`);
  resetDaemonSecretWarnings();
  const warnings = captureWarnings(() => {
    assert.equal(daemonSecret(NAME, file), 'file-value');
    assert.equal(daemonSecret(NAME, file), 'file-value');
  });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, new RegExp(NAME));
  assert.ok(!warnings[0]!.includes('file-value'));
});

test('the vault beats the file, with no warning', () => {
  createSecret({ name: NAME, value: 'vault-value' });
  resetDaemonSecretWarnings();
  const warnings = captureWarnings(() => { assert.equal(daemonSecret(NAME, file), 'vault-value'); });
  assert.deepEqual(warnings, []);
});

test('a secret that has a recipient is not the daemon’s', () => {
  const other = 'DAEMON_SECRET_SHARED';
  createSecret({ name: other, value: 'shared-value', grants: ['everyone'] });
  assert.equal(daemonSecret(other, file), '');
});

test('the environment beats the vault', () => {
  process.env[NAME] = 'env-value';
  assert.equal(daemonSecret(NAME, file), 'env-value');
  assert.deepEqual(daemonSecretEnv([NAME, 'DAEMON_SECRET_ABSENT']), { [NAME]: 'env-value' });
});
