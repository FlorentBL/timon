import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RELEASE_MANIFEST_VERSION, digest, productFiles, verifyRelease, verifyReleaseAsync } from '../scripts/release-integrity.mjs';
import { checkWithWindow, describeCheck, verifyReleaseInWorker } from './release-check.js';
import { waitingPage } from './waiting-page.js';

const pair = generateKeyPairSync('ed25519');
const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

/** A signed release as `prepare-daemon-release.mjs` lays it out. */
function release(t: { after: (fn: () => void) => void }): string {
  const root = mkdtempSync(join(tmpdir(), 'timon-release-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['dist', 'bin', 'scripts', 'presets']) mkdirSync(join(root, dir));
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(join(root, 'dist/boot.js'), 'export {};');
  writeFileSync(join(root, 'bin/timon'), '#!/usr/bin/env node');
  const files = Object.fromEntries(productFiles(root).map((name) => [name, digest(join(root, name))]));
  const body = Buffer.from(JSON.stringify({ version: RELEASE_MANIFEST_VERSION, files }));
  writeFileSync(join(root, 'release-manifest.json'), body);
  writeFileSync(join(root, 'release-manifest.sig'), sign(null, body, pair.privateKey));
  return root;
}

function syncMessage(root: string): string {
  try { verifyRelease(root, publicKey); } catch (error) { return (error as Error).message; }
  throw new Error('the synchronous check accepted the release');
}

test('TODO #439: the worker accepts an intact release and returns the signed inventory', async (t) => {
  const root = release(t);
  const { manifest, stats } = await verifyReleaseInWorker(root, publicKey);
  assert.deepEqual(manifest, verifyRelease(root, publicKey));
  // What the check cost reaches the desktop log: the files and bytes it hashed, and where the time went.
  assert.equal(stats.files, 3);
  assert.equal(stats.bytes, Buffer.byteLength('{"type":"module"}export {};#!/usr/bin/env node'));
  for (const key of ['inventoryMs', 'readMs', 'hashMs'] as const) assert.ok((stats[key] ?? -1) >= 0, key);
});

test('the log line says where a slow check spent its time', () => {
  assert.equal(describeCheck(6164.4, null), 'release check: 6164 ms');
  assert.equal(describeCheck(6164, { files: 1203, bytes: 13_748_815, inventoryMs: 62.3, readMs: 6020.6, hashMs: 29.4 }),
    'release check: 6164 ms (1203 files, 13.1 MiB: inventory 62 ms, reads 6021 ms of which hashing 29 ms)');
  assert.equal(describeCheck(2956, { files: 1203, bytes: 13_748_815, inventoryMs: 53, readMs: 2878, hashMs: 31 }, 2610.2),
    'release check: 2956 ms (1203 files, 13.1 MiB: inventory 53 ms, reads 2878 ms of which hashing 31 ms), the startup waited 2610 ms');
  assert.equal(describeCheck(120, null, 0), 'release check: 120 ms, the startup waited 0 ms');
});

test('the concurrent check returns what the synchronous one does, one read or many at a time', async (t) => {
  const root = release(t);
  for (let i = 0; i < 20; i++) writeFileSync(join(root, `dist/chunk-${i}.js`), `export const n = ${i};`);
  const files = Object.fromEntries(productFiles(root).map((name) => [name, digest(join(root, name))]));
  const body = Buffer.from(JSON.stringify({ version: RELEASE_MANIFEST_VERSION, files }));
  writeFileSync(join(root, 'release-manifest.json'), body);
  writeFileSync(join(root, 'release-manifest.sig'), sign(null, body, pair.privateKey));
  const expected = verifyRelease(root, publicKey);
  for (const inFlight of [1, 3, 8, 64]) assert.deepEqual(await verifyReleaseAsync(root, publicKey, inFlight), expected);
});

test('the concurrent check reports the first mismatch in inventory order, as the synchronous one does', async (t) => {
  const root = release(t);
  writeFileSync(join(root, 'dist/boot.js'), 'export const cracked = 1;');
  writeFileSync(join(root, 'bin/timon'), '#!/usr/bin/env cracked');
  writeFileSync(join(root, 'package.json'), '{"type":"commonjs"}');
  const expected = syncMessage(root);
  assert.equal(expected, 'Release integrity failed: bin/timon');
  for (const inFlight of [1, 8]) {
    await assert.rejects(verifyReleaseAsync(root, publicKey, inFlight), (error: Error) => error.message === expected);
  }
});

const tampering: Record<string, (root: string) => void> = {
  'an edited file': (root) => writeFileSync(join(root, 'dist/boot.js'), 'export const cracked = 1;'),
  'an added file': (root) => writeFileSync(join(root, 'dist/injected.js'), ''),
  'a deleted file': (root) => rmSync(join(root, 'bin/timon')),
  'a forged signature': (root) => writeFileSync(join(root, 'release-manifest.sig'), 'fake'),
  'a missing signature': (root) => rmSync(join(root, 'release-manifest.sig')),
};
for (const [name, tamper] of Object.entries(tampering)) {
  test(`TODO #439: the worker refuses ${name} with the message of the synchronous check`, async (t) => {
    const root = release(t);
    tamper(root);
    const expected = syncMessage(root);
    await assert.rejects(verifyReleaseInWorker(root, publicKey), (error: Error) => error.message === expected);
  });
}

test('TODO #439: a worker that dies without a verdict is not a verified release', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'timon-release-worker-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'silent.mjs');
  writeFileSync(script, 'process.exit(0);');
  await assert.rejects(verifyReleaseInWorker(dir, publicKey, pathToFileURL(script)), /stopped before its verdict/);
});

type Timer = { fn: () => void; ms: number; cleared: boolean };
function clock() {
  const timers: Timer[] = [];
  return {
    timers,
    setTimer: (fn: () => void, ms: number) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer; },
    clearTimer: (handle: unknown) => { (handle as Timer).cleared = true; },
  };
}

test('TODO #439: a quick check never opens the window', async () => {
  const c = clock();
  let shown = 0;
  assert.equal(await checkWithWindow({ verify: async () => 'ok', show: () => { shown++; return () => {}; }, ...c }), 'ok');
  assert.equal(shown, 0);
  assert.equal(c.timers.length, 1);
  assert.equal(c.timers[0]!.cleared, true);
});

test('TODO #439: a slow check shows the window, then closes it whether it passes or fails', async () => {
  for (const outcome of ['pass', 'fail'] as const) {
    const c = clock();
    const events: string[] = [];
    let finish!: () => void;
    const verdict = new Promise<void>((resolve) => { finish = resolve; });
    const run = checkWithWindow({
      verify: async () => { await verdict; if (outcome === 'fail') throw new Error('Release integrity failed: dist/boot.js'); return 'ok'; },
      show: () => { events.push('show'); return () => events.push('close'); },
      ...c,
    });
    c.timers[0]!.fn();
    assert.deepEqual(events, ['show']);
    finish();
    if (outcome === 'pass') assert.equal(await run, 'ok');
    else await assert.rejects(run, /^Error: Release integrity failed: dist\/boot\.js$/);
    assert.deepEqual(events, ['show', 'close']);
  }
});

test('TODO #439: the check page says the installation is being verified, before the service', () => {
  const html = waitingPage('en', 'dark', 'verifying');
  assert.match(html, /<li class="active">.*Checking the installation…/);
  assert.match(html, /<li class="pending">.*Service/);
  assert.match(html, /antivirus/);
  assert.doesNotMatch(html, /<script|src=|href=/);
  assert.match(waitingPage('fr-FR', 'dark', 'verifying'), /Vérification de l’installation…/); // french-ok: the French locale under test
});
