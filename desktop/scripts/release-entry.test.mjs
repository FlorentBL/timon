import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { sealTree } from './prepare-daemon-release.mjs';
import { RELEASE_READS_IN_FLIGHT, productFiles, verifyRelease } from './release-integrity.mjs';

// The two entry points a sealed release starts from: the daemon and the
// terminal host. Each must check the whole release before it imports a line
// of the product, and refuse a tampered one with the message the synchronous
// check gives.
const pair = generateKeyPairSync('ed25519');
const keys = { privateKey: pair.privateKey, publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString() };
const ENTRIES = [
  { name: 'the daemon', file: 'dist/boot.js', output: 'daemon up with its inventory' },
  { name: 'the terminal host', file: 'dist/terminal-host/main.js', output: 'host up' },
];
const CHUNKS = 12;

function sealed(t) {
  const root = mkdtempSync(join(tmpdir(), 'timon-release-entry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['dist/license', 'dist/terminal-host', 'bin', 'scripts', 'presets']) mkdirSync(join(root, dir), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(join(root, 'dist/license/pubkey.js'), `const LICENSE_PUBLIC_KEYS = ['pinned']; let override = null;
export function activeKeyring() { return override ?? LICENSE_PUBLIC_KEYS; }
export function overrideKeyringForTests(keys) { override = keys; }`);
  // The daemon also receives the inventory the check accepted.
  writeFileSync(join(root, 'dist/boot.js'), `const release = globalThis[Symbol.for('timon.verifiedRelease')];
console.log('daemon up', Object.isFrozen(release.files) && release.files['dist/chunk-0.js'] ? 'with its inventory' : 'without');`);
  writeFileSync(join(root, 'dist/terminal-host/main.js'), "console.log('host up');");
  for (let i = 0; i < CHUNKS; i++) writeFileSync(join(root, `dist/chunk-${i}.js`), `export const n = ${i};`);
  sealTree(root, keys);
  return root;
}

function run(root, entry, args = []) {
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  return spawnSync(process.execPath, [...args, join(root, entry)], { encoding: 'utf8', timeout: 15000, env });
}

function syncMessage(root) {
  try { verifyRelease(root, keys.publicKey); } catch (error) { return error.message; }
  throw new Error('the synchronous check accepted the release');
}

const tampering = {
  'an edited file': (root) => writeFileSync(join(root, 'dist/chunk-7.js'), 'export const n = -1;'),
  'two edited files': (root) => {
    writeFileSync(join(root, 'dist/chunk-9.js'), 'export const n = -1;');
    writeFileSync(join(root, 'dist/chunk-2.js'), 'export const n = -1;');
  },
  'an edited entry': (root) => writeFileSync(join(root, 'dist/boot-verified.js'), "console.log('cracked');"),
  'a deleted file': (root) => rmSync(join(root, 'dist/chunk-4.js')),
  'an added file': (root) => writeFileSync(join(root, 'dist/injected.js'), ''),
  'an edited manifest': (root) => writeFileSync(join(root, 'release-manifest.json'), '{}'),
  'a forged signature': (root) => writeFileSync(join(root, 'release-manifest.sig'), 'fake'),
  'a missing signature': (root) => rmSync(join(root, 'release-manifest.sig')),
};

for (const entry of ENTRIES) {
  test(`${entry.name} starts on an intact release`, (t) => {
    const root = sealed(t);
    const result = run(root, entry.file);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), entry.output);
  });

  for (const [name, tamper] of Object.entries(tampering)) {
    test(`${entry.name} refuses ${name} with the synchronous check's message, before any product import`, (t) => {
      const root = sealed(t);
      tamper(root);
      const expected = syncMessage(root);
      const result = run(root, entry.file);
      assert.notEqual(result.status, 0);
      assert.equal(result.stdout, '');
      assert.ok(result.stderr.includes(expected), `expected "${expected}" in:\n${result.stderr}`);
    });
  }

  // Each read is counted as it starts and ends, through a preload that wraps
  // `fs/promises.readFile`. The lanes of the concurrent check each start
  // their first read before any read completes, so the peak is exact, not a
  // timing: one read at a time would leave it at 0 (no async read) or 1.
  test(`${entry.name} reads the release files several at a time`, (t) => {
    const root = sealed(t);
    const probe = join(root, '..', `${root.split(/[\\/]/).pop()}-reads.mjs`);
    t.after(() => rmSync(probe, { force: true }));
    writeFileSync(probe, `import { createRequire, syncBuiltinESMExports } from 'node:module';
const fsp = createRequire(import.meta.url)('node:fs/promises');
const original = fsp.readFile;
let inFlight = 0; let peak = 0; let reads = 0;
fsp.readFile = async (...args) => {
  inFlight++; reads++; peak = Math.max(peak, inFlight);
  try { return await original(...args); } finally { inFlight--; }
};
syncBuiltinESMExports();
process.on('exit', () => process.stderr.write('reads ' + JSON.stringify({ reads, peak }) + '\\n'));
`);
    const result = run(root, entry.file, ['--import', pathToFileURL(probe).href]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), entry.output);
    const counted = JSON.parse(/reads (\{.*\})/.exec(result.stderr)?.[1] ?? 'null');
    assert.deepEqual(counted, { reads: productFiles(root).length, peak: RELEASE_READS_IN_FLIGHT });
  });
}
