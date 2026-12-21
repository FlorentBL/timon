/**
 * `Dialect.hostedConnectorsFor`: a dialect may answer "hosted connectors?" per profile, from the
 * variables the profile declares. The core only binds the answer; it names no provider here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { removeHomeOnExit } from '../../tests/helpers/test-home.js';

const TMP_HOME = mkdtempSync(join(tmpdir(), 'timon-hosted-connectors-'));
process.env.TIMON_HOME = TMP_HOME;
removeHomeOnExit(TMP_HOME);

const { registerDialect, registerProfile } = await import('./registry.js');
const { getBackend } = await import('./index.js');
type Dialect = import('./types.js').Dialect;

const base: Dialect = {
  defaultCmd: 'echo',
  persistentProcess: false,
  finishMissionOnExit: false,
  sessionResumable: true,
  sessionStore: 'global',
  permissionModel: 'none',
  rateLimitReporting: 'none',
  hostedConnectors: true,
  async buildSpawn(opts, profile) {
    return { cmd: profile.cmd, args: [opts.message], env: profile.env, cwd: opts.cfg.cwd, initialStdin: null };
  },
  writeUserInput() { /* one-shot */ },
  parseLine: () => [],
  extractSessionId: () => null,
};

const seen: Array<Record<string, string>> = [];
const refining: Dialect = {
  ...base,
  hostedConnectorsFor(env) {
    seen.push({ ...env });
    return !env.ACME_BASE_URL;
  },
};
const throwing: Dialect = { ...base, hostedConnectorsFor() { throw new Error('boom'); } };

function profile(id: string, dialect: string, env: Record<string, string>) {
  return { id, dialect, label: id, vendor: 'ACME', custom: true, defaultModel: 'm-1', models: [{ slug: 'm-1', label: 'm-1' }], env };
}

test('a dialect that gives no per-profile answer keeps its flat flag on every profile', () => {
  const removeDialect = registerDialect('acme-plugin', 'acme-flat', base);
  const removeProfile = registerProfile('acme-plugin', profile('flat-a', 'acme-flat', { ACME_BASE_URL: 'https://llm.example' }));
  try {
    assert.equal(getBackend('flat-a').hostedConnectors, true);
  } finally {
    removeProfile();
    removeDialect();
  }
});

test('hostedConnectorsFor answers per profile, from the variables the profile declares', () => {
  const removeDialect = registerDialect('acme-plugin', 'acme-refining', refining);
  const removeOwn = registerProfile('acme-plugin', profile('own-endpoint', 'acme-refining', { ACME_BASE_URL: 'https://llm.example' }));
  const removeDefault = registerProfile('acme-plugin', profile('vendor-endpoint', 'acme-refining', { ACME_API_KEY: 'k' }));
  try {
    assert.equal(getBackend('own-endpoint').hostedConnectors, false);
    assert.equal(getBackend('vendor-endpoint').hostedConnectors, true);
    assert.deepEqual(seen.find((env) => env.ACME_BASE_URL), { ACME_BASE_URL: 'https://llm.example' });
  } finally {
    removeDefault();
    removeOwn();
    removeDialect();
  }
});

test('a hostedConnectorsFor that throws costs the profile its refinement, not its binding', () => {
  const removeDialect = registerDialect('acme-plugin', 'acme-throwing', throwing);
  const removeProfile = registerProfile('acme-plugin', profile('throwing-a', 'acme-throwing', {}));
  try {
    assert.equal(getBackend('throwing-a').hostedConnectors, true);
  } finally {
    removeProfile();
    removeDialect();
  }
});
