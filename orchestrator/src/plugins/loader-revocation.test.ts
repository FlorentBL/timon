/**
 * The marketplace kill switch inside the loader (CDC F-UPD-6, F-UPD-7): a
 * package the revocation list names is `skipped:revoked`, its routes and its
 * browser half fall like a disabled plugin's, its data stays, and lifting the
 * revocation mounts it again without a restart. Played on a real HTTP server
 * and a real Cordis tree, as `loader.test.ts` does.
 */
import '../test-home.js';
import '../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync, sign as signCrypto, type KeyObject } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Context } from '@deepseek-ai/cordis';
import { revocationsPayload } from '../../tests/helpers/marketplace-documents.js';
import type { PluginPublicKey } from './pubkey.js';
import type { RevocationsPayload } from './marketplace/contract.js';

const { createHttpPlugin } = await import('../kernel/http-service.js');
const { PluginLoader, fromMarketplace, revocationSubject } = await import('./loader.js');
const { daemonHost } = await import('./context.js');
const { hashPluginDirectory } = await import('./signature.js');
const { RevocationIndex } = await import('./marketplace/revocation.js');

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const PKG = '@fixtures/plugin-ok';
const ID = 'fixture-ok';

type Signer = { key: PluginPublicKey; privateKey: KeyObject };

function signer(keyId: string, marketplace: boolean): Signer {
  const pair = generateKeyPairSync('ed25519');
  const publicKey = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  return { key: { keyId, publicKey, ...(marketplace ? { marketplace: true as const } : {}) }, privateKey: pair.privateKey };
}

const MARKETPLACE = signer('timon-marketplace-test', true);
const MAINTAINERS = signer('timon-plugins-test', false);
const KEYS = [MARKETPLACE.key, MAINTAINERS.key];

/** The `ok` fixture copied into a throwaway plugins tree, signed as asked; returns its root and content hash. */
function installed(by: Signer | null, publisherKeyId?: string): { root: string; hash: string } {
  const root = mkdtempSync(join(tmpdir(), 'timon-revoked-plugin-'));
  const dir = join(root, 'node_modules', PKG);
  mkdirSync(dirname(dir), { recursive: true });
  cpSync(join(FIXTURES, 'ok'), dir, { recursive: true });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { [PKG]: 'file:fixture' } }));
  const hash = hashPluginDirectory(dir);
  if (by) {
    const sig = signCrypto(null, Buffer.from(hash, 'hex'), by.privateKey).toString('base64');
    const publisher = publisherKeyId ? { publisher: { keyId: publisherKeyId, sig: 'unused-by-the-daemon' } } : {};
    writeFileSync(join(dir, 'SIGNATURE'), JSON.stringify({ alg: 'ed25519', keyId: by.key.keyId, hash, sig, ...publisher }));
  }
  return { root, hash };
}

function list(...targets: Record<string, unknown>[]) {
  const entries = targets.map((target, index) => ({
    id: `rev-${String(index).padStart(12, '0')}`,
    target,
    reason: 'malware',
    message: `revoked for test ${index}`,
    revokedAt: '2026-12-11T00:00:00Z',
  }));
  return RevocationIndex.fromPayload(revocationsPayload({ entries }) as unknown as RevocationsPayload);
}

async function daemon(): Promise<{ ctx: Context; url: (p: string) => string; close: () => Promise<void> }> {
  const app = express();
  const ctx = new Context();
  await ctx.plugin(createHttpPlugin(app));
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as { port: number }).port;
  return {
    ctx,
    url: (p) => `http://127.0.0.1:${port}${p}`,
    close: async () => { server.close(); await ctx.fiber.dispose(); },
  };
}

async function status(url: string): Promise<number> {
  return (await fetch(url)).status;
}

test('a revoked plugin is unmounted with its routes and browser half, keeps its data, and comes back when lifted', async () => {
  const d = await daemon();
  const { root } = installed(MARKETPLACE);
  let current = RevocationIndex.empty();
  const host = daemonHost(d.ctx);
  const loader = new PluginLoader(d.ctx, { dir: root, host, publicKeys: KEYS, revocations: () => current });
  const ping = d.url(`/api/plugins/${ID}/ping`);

  const [before] = await loader.update();
  assert.equal(before?.state, 'active');
  assert.equal(await status(ping), 200);
  assert.ok(loader.bundles.get(ID), 'the browser half is served while it runs');
  const dataDir = host.dataDir(ID);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, 'notes.json'), '{"kept":true}');

  current = list({ type: 'plugin', pluginId: ID, version: '*' });
  const [revoked] = await loader.update();
  assert.equal(revoked?.state, 'skipped');
  assert.equal(revoked?.reason, 'skipped:revoked');
  assert.equal(revoked?.error, 'revoked for test 0');
  assert.equal(revoked?.signed, true, 'still a signed package: the card keeps its provenance');
  assert.equal(await status(ping), 404, 'its routes fall at once');
  assert.equal(loader.bundles.get(ID), null, 'its browser half is no longer served');
  assert.ok(existsSync(join(dataDir, 'notes.json')), 'its data stays');

  current = RevocationIndex.empty();
  const [lifted] = await loader.update();
  assert.equal(lifted?.state, 'active', 'a lifted revocation mounts it again, without a restart');
  assert.equal(await status(ping), 200);

  await loader.dispose(); await d.close(); rmSync(root, { recursive: true, force: true });
});

test('a revocation of another version leaves this one running', async () => {
  const d = await daemon();
  const { root } = installed(MARKETPLACE);
  const loader = new PluginLoader(d.ctx, {
    dir: root, host: daemonHost(d.ctx), publicKeys: KEYS,
    revocations: () => list({ type: 'plugin', pluginId: ID, version: '0.9.0' }),
  });
  const [record] = await loader.update();
  assert.equal(record?.state, 'active');
  await loader.dispose(); await d.close(); rmSync(root, { recursive: true, force: true });
});

test('a package installed outside the marketplace with a marketplace signature is revoked by its hash', async () => {
  const d = await daemon();
  const { root, hash } = installed(MARKETPLACE);
  const loader = new PluginLoader(d.ctx, {
    dir: root, host: daemonHost(d.ctx), publicKeys: KEYS,
    revocations: () => list({ type: 'content', contentHash: hash }),
  });
  const [record] = await loader.update();
  assert.equal(record?.reason, 'skipped:revoked');
  await loader.dispose(); await d.close(); rmSync(root, { recursive: true, force: true });
});

test('a publisher key revocation reaches the packages that publisher signed', async () => {
  const d = await daemon();
  const { root } = installed(MARKETPLACE, 'pub-7f3a9c0d12e4b5a6');
  const loader = new PluginLoader(d.ctx, {
    dir: root, host: daemonHost(d.ctx), publicKeys: KEYS,
    revocations: () => list({ type: 'publisher-key', keyId: 'pub-7f3a9c0d12e4b5a6' }),
  });
  const [record] = await loader.update();
  assert.equal(record?.reason, 'skipped:revoked');
  await loader.dispose(); await d.close(); rmSync(root, { recursive: true, force: true });
});

test('an id revocation never reaches a package the marketplace did not sign; its hash still does', async () => {
  const d = await daemon();
  const { root, hash } = installed(MAINTAINERS);
  let current = list({ type: 'plugin', pluginId: ID, version: '*' });
  const loader = new PluginLoader(d.ctx, { dir: root, host: daemonHost(d.ctx), publicKeys: KEYS, revocations: () => current });
  assert.equal((await loader.update())[0]?.state, 'active', 'ids are not reserved outside the marketplace');
  current = list({ type: 'content', contentHash: hash });
  assert.equal((await loader.update())[0]?.reason, 'skipped:revoked', 'the very files the marketplace revoked');
  await loader.dispose(); await d.close(); rmSync(root, { recursive: true, force: true });
});

test('an unsigned package in developer mode carries nothing a list can name', async () => {
  const d = await daemon();
  const { root } = installed(null);
  const loader = new PluginLoader(d.ctx, {
    dir: root, host: daemonHost(d.ctx), publicKeys: KEYS, allowUnsigned: () => true,
    revocations: () => list({ type: 'plugin', pluginId: ID, version: '*' }),
  });
  assert.equal((await loader.update())[0]?.state, 'active');
  await loader.dispose(); await d.close(); rmSync(root, { recursive: true, force: true });
});

test('revocationSubject and fromMarketplace read the admitted signature', () => {
  const signature = { alg: 'ed25519' as const, keyId: MARKETPLACE.key.keyId, hash: 'a'.repeat(64), sig: 'x', publisher: { keyId: 'pub-1' } };
  assert.deepEqual(revocationSubject(ID, '1.0.0', signature, KEYS), {
    contentHash: 'a'.repeat(64), keyId: MARKETPLACE.key.keyId, publisherKeyId: 'pub-1', id: ID, version: '1.0.0',
  });
  assert.deepEqual(revocationSubject(ID, '1.0.0', { ...signature, keyId: MAINTAINERS.key.keyId, publisher: undefined }, KEYS), {
    contentHash: 'a'.repeat(64), keyId: MAINTAINERS.key.keyId,
  });
  assert.equal(revocationSubject(ID, '1.0.0', null, KEYS), null);
  assert.equal(fromMarketplace({ signature: { hash: 'a', keyId: MARKETPLACE.key.keyId } }, KEYS), true);
  assert.equal(fromMarketplace({ signature: { hash: 'a', keyId: MAINTAINERS.key.keyId } }, KEYS), false);
  assert.equal(fromMarketplace({ signature: null }, KEYS), false);
});
