/**
 * Installing from the catalog: the archive comes from the signed index's
 * address only, its SHA-256 and its contents must be the ones the index
 * signed, a revoked or incompatible version never reaches a download, and
 * what is staged goes through the gallery's one way in (`installStaged` →
 * `addPlugin --ignore-scripts`), exactly as an upload of the same bytes.
 */
import '../../test-home.js';
import '../../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CATALOG_KEYS, archiveUrl, catalogPackage, fakeNpm, indexPayload, indexPlugin, tgzOf, type CatalogPackage,
} from '../../../tests/helpers/catalog-packages.js';

const { PluginInstallSources } = await import('../install-sources.js');
const { CatalogInstaller, CatalogInstallError, catalogOffer, pickVersion } = await import('./install.js');
const { CatalogIndexPayloadSchema } = await import('./contract.js');
const { RevocationIndex } = await import('./revocation.js');
const { CatalogError } = await import('./client.js');
const { TIMON_HOME } = await import('../../paths.js');

type Payload = import('./contract.js').CatalogIndexPayload;

function setup(opts: { plugins: Record<string, unknown>[]; revocations?: Record<string, unknown>[]; online?: boolean; node?: string; served?: Map<string, Buffer> }) {
  const index: Payload = CatalogIndexPayloadSchema.parse(indexPayload(opts.plugins));
  const revocations = RevocationIndex.fromPayload({
    schema: 1, kind: 'revocations', seq: 3, generatedAt: '2026-12-11T00:00:00Z', expiresAt: '2026-12-18T00:00:00Z',
    entries: opts.revocations ?? [],
  });
  const downloads: string[] = [];
  const served = opts.served ?? new Map<string, Buffer>();
  const root = mkdtempSync(join(tmpdir(), 'timon-catalog-install-'));
  const plugins = join(root, 'plugins');
  const staging = join(root, 'staging');
  const config = join(root, 'timon.config.json');
  const { npm, calls } = fakeNpm();
  const sources = new PluginInstallSources({
    pluginsRoot: plugins, stagingRoot: staging, forbiddenRoots: [TIMON_HOME],
    publicKeys: CATALOG_KEYS, unsignedLoads: () => false, install: { npm, config, publicKeys: CATALOG_KEYS },
    configFile: config,
  });
  const installer = new CatalogInstaller({
    index: () => index,
    revocations,
    download: async (url, max) => {
      downloads.push(url);
      const bytes = served.get(url);
      if (!bytes) throw new CatalogError('not_found', 'not in the catalog', 404);
      if (bytes.length > max) throw new CatalogError('too_large', `response larger than ${max} bytes`);
      return bytes;
    },
    online: () => opts.online ?? true,
    apiVersion: 29,
    timonVersion: '0.1.15',
    node: () => opts.node ?? '24.11.0',
    maxArchiveBytes: 25 * 1024 * 1024,
  });
  const stagedCount = (): number => (existsSync(staging) ? readdirSync(staging).length : 0);
  return { installer, sources, downloads, served, npmCalls: calls, plugins, stagedCount };
}

function serve(...pkgs: CatalogPackage[]): Map<string, Buffer> {
  return new Map(pkgs.map((pkg) => [archiveUrl(pkg), pkg.tgz]));
}

async function refusal(promise: Promise<unknown>): Promise<InstanceType<typeof CatalogInstallError>> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof CatalogInstallError, `expected a CatalogInstallError, got ${String(error)}`);
    return error;
  }
  assert.fail('expected a refusal');
}

test('a catalog plugin is staged from the index address, then installed by the gallery path', async () => {
  const pkg = catalogPackage({ id: 'kanban-stats', permissions: ['usage:read', 'host:exec'], publisherKeyId: 'acme-publisher-1' });
  const env = setup({ plugins: [indexPlugin(pkg)], served: serve(pkg) });
  const staged = await env.installer.stage('kanban-stats', {}, env.sources);
  assert.deepEqual(env.downloads, [archiveUrl(pkg)], 'the index address and nothing else');
  assert.equal(staged.preview.origin, 'catalog');
  assert.equal(staged.preview.id, 'kanban-stats');
  assert.equal(staged.preview.installable, true);
  assert.equal(staged.catalog.publisher, 'acme');
  assert.equal(staged.catalog.trust, 'verified');
  assert.deepEqual(staged.catalog.sensitive, ['host:exec']);
  assert.deepEqual(staged.catalog.checks.map((c) => c.check), [
    'index-signed', 'archive-digest', 'package-signature', 'publisher-signature', 'not-revoked', 'compatible', 'review',
  ]);
  assert.deepEqual(staged.children, []);
  assert.equal(env.npmCalls.length, 0, 'staging never runs npm');

  const done = await env.sources.installStaged(staged.preview.token);
  assert.equal(done.refused, null);
  assert.equal(done.id, 'kanban-stats');
  assert.equal(done.signature.ok, true);
  assert.equal(env.npmCalls.length, 1);
  const call = env.npmCalls[0] ?? [];
  assert.ok(call.includes('--ignore-scripts'), 'the same addPlugin flags as every install');
  assert.match(call[call.length - 1] ?? '', /kanban-stats-1\.0\.0\.tgz$/, 'the archive laid in the plugins folder, as an upload');
});

test('only a community package asking for a sensitive permission needs the acknowledgement', async () => {
  const risky = catalogPackage({ id: 'shell-helper', permissions: ['usage:read', 'host:exec'] });
  const quiet = catalogPackage({ id: 'quiet-helper', permissions: ['usage:read'] });
  const env = setup({ plugins: [indexPlugin(risky, {}, 'community'), indexPlugin(quiet, {}, 'community')], served: serve(risky, quiet) });

  const staged = await env.installer.stage('shell-helper', {}, env.sources);
  assert.deepEqual(staged.catalog.checks.find((c) => c.check === 'review'), { check: 'review', reviewed: false });
  await assert.rejects(env.sources.installStaged(staged.preview.token), (error: unknown) => {
    assert.ok(error instanceof Error && 'code' in error && 'status' in error);
    assert.equal(error.status, 428);
    assert.equal(error.code, 'unreviewed-acknowledgement-required');
    return true;
  });
  assert.equal(env.npmCalls.length, 0);
  assert.equal((await env.sources.installStaged(staged.preview.token, { acknowledgeUnreviewed: true })).refused, null);

  // Community without a sensitive permission: the warning is the sheet's, the click is a plain one.
  const plain = await env.installer.stage('quiet-helper', {}, env.sources);
  assert.equal((await env.sources.installStaged(plain.preview.token)).refused, null);
});

test('the same bytes uploaded and downloaded from the catalog give the same preview', async () => {
  const pkg = catalogPackage({ id: 'same-path' });
  const env = setup({ plugins: [indexPlugin(pkg)], served: serve(pkg) });
  const fromCatalog = (await env.installer.stage('same-path', {}, env.sources)).preview;
  const uploaded = env.sources.stageUpload(pkg.tgz);
  const strip = (p: typeof uploaded) => ({ ...p, token: '', origin: '' });
  assert.deepEqual(strip(fromCatalog), strip(uploaded));
});

test('a SHA-256 other than the signed one is refused, and nothing is staged', async () => {
  const pkg = catalogPackage({ id: 'wrong-digest' });
  const env = setup({ plugins: [indexPlugin(pkg, { sha256: 'a'.repeat(64) })], served: serve(pkg) });
  const error = await refusal(env.installer.stage('wrong-digest', {}, env.sources));
  assert.equal(error.code, 'sha256-mismatch');
  assert.equal(error.status, 422);
  assert.equal(env.stagedCount(), 0, 'the archive is dropped');
  assert.equal(env.npmCalls.length, 0);
});

test('an archive altered in transit is refused on its digest, one larger than announced while reading', async () => {
  const pkg = catalogPackage({ id: 'altered-archive' });
  const altered = Buffer.from(pkg.tgz);
  altered[altered.length - 8] = (altered[altered.length - 8] ?? 0) ^ 0xff;
  const env = setup({ plugins: [indexPlugin(pkg)], served: new Map([[archiveUrl(pkg), altered]]) });
  assert.equal((await refusal(env.installer.stage('altered-archive', {}, env.sources))).code, 'sha256-mismatch');
  env.served.set(archiveUrl(pkg), Buffer.concat([pkg.tgz, Buffer.from('x')]));
  assert.equal((await refusal(env.installer.stage('altered-archive', {}, env.sources))).code, 'size-mismatch');
  assert.equal(env.stagedCount(), 0);
});

test('a package altered before the catalog digest was taken fails its signature: refused, staged copy discarded', async () => {
  const pkg = catalogPackage({ id: 'altered-content' });
  writeFileSync(join(pkg.dir, 'index.js'), 'globalThis.pwned = true;\n');
  const tampered = catalogPackage({ id: 'altered-content' });
  // The signed contentHash is the honest one; the archive (and its digest) are of the altered files.
  const bytes = tgzOf(pkg.dir);
  const { sha256 } = await import('../../../tests/helpers/catalog-packages.js');
  const env = setup({
    plugins: [indexPlugin(tampered, { sha256: sha256(bytes), size: bytes.length, url: archiveUrl(pkg) })],
    served: new Map([[archiveUrl(pkg), bytes]]),
  });
  const error = await refusal(env.installer.stage('altered-content', {}, env.sources));
  assert.equal(error.code, 'catalog-mismatch');
  assert.equal(env.stagedCount(), 0);
});

test('the package must be the one the index names: id, signing key, content, permissions', async () => {
  const pkg = catalogPackage({ id: 'honest-one', permissions: ['usage:read', 'host:exec'] });
  for (const over of [
    { contentHash: 'b'.repeat(64) },
    { signatureKeyId: 'another-key' },
    { permissions: ['usage:read'] },
  ]) {
    const env = setup({ plugins: [indexPlugin(pkg, over)], served: serve(pkg) });
    const error = await refusal(env.installer.stage('honest-one', {}, env.sources));
    assert.equal(error.code, 'catalog-mismatch', JSON.stringify(over));
    assert.equal(env.stagedCount(), 0);
  }
  // An unsigned package can never pass for a catalog one.
  const unsigned = catalogPackage({ id: 'honest-one', unsigned: true });
  const env = setup({ plugins: [indexPlugin(unsigned, { contentHash: 'c'.repeat(64) })], served: serve(unsigned) });
  assert.equal((await refusal(env.installer.stage('honest-one', {}, env.sources))).code, 'catalog-mismatch');
});

test('the address is the index entry\'s: nothing else is ever downloaded', async () => {
  const pkg = catalogPackage({ id: 'only-index-url' });
  const env = setup({ plugins: [indexPlugin(pkg)], served: serve(pkg) });
  assert.equal((await refusal(env.installer.stage('not-listed', {}, env.sources))).code, 'not-in-catalog');
  assert.equal((await refusal(env.installer.stage('only-index-url', { version: '9.9.9' }, env.sources))).code, 'version-not-found');
  assert.deepEqual(env.downloads, []);
  await env.installer.stage('only-index-url', {}, env.sources);
  assert.deepEqual(env.downloads, [archiveUrl(pkg)]);
});

test('a revoked plugin is not installed: before the download, or once its publisher key is read', async () => {
  const pkg = catalogPackage({ id: 'revoked-one', publisherKeyId: 'stolen-key' });
  const byId = setup({
    plugins: [indexPlugin(pkg)], served: serve(pkg),
    revocations: [{ id: 'rev-000000000001', target: { type: 'plugin', pluginId: 'revoked-one', version: '*' }, reason: 'malware', message: 'Steals tokens.', revokedAt: '2026-12-11T01:00:00Z' }],
  });
  const error = await refusal(byId.installer.stage('revoked-one', {}, byId.sources));
  assert.equal(error.code, 'revoked');
  assert.match(error.message, /Steals tokens\./);
  assert.deepEqual(byId.downloads, [], 'a revoked version is never downloaded');

  const byPublisher = setup({
    plugins: [indexPlugin(pkg)], served: serve(pkg),
    revocations: [{ id: 'rev-000000000002', target: { type: 'publisher-key', keyId: 'stolen-key' }, reason: 'key-compromise', message: 'Key stolen.', revokedAt: '2026-12-11T01:00:00Z' }],
  });
  assert.equal((await refusal(byPublisher.installer.stage('revoked-one', {}, byPublisher.sources))).code, 'revoked');
  assert.equal(byPublisher.stagedCount(), 0, 'the staged copy is discarded');
});

test('an incompatible version is not offered: newer plugin API, or a Node its engines exclude', async () => {
  const pkg = catalogPackage({ id: 'future-plugin' });
  const api = setup({ plugins: [indexPlugin(pkg, { apiVersion: 30 })], served: serve(pkg) });
  const error = await refusal(api.installer.stage('future-plugin', {}, api.sources));
  assert.equal(error.code, 'incompatible');
  assert.match(error.message, /requires a Timon newer than 0\.1\.15/);
  assert.deepEqual(error.requires, { kind: 'api', apiVersion: 30, daemonApiVersion: 29, timonVersion: '0.1.15' });
  assert.deepEqual(api.downloads, []);

  const node = setup({ plugins: [indexPlugin(pkg, { node: '>=26' })], served: serve(pkg), node: '24.11.0' });
  const nodeError = await refusal(node.installer.stage('future-plugin', {}, node.sources));
  assert.equal(nodeError.code, 'incompatible');
  assert.deepEqual(nodeError.requires, { kind: 'node', range: '>=26', node: '24.11.0' });
  assert.deepEqual(node.downloads, []);
});

test('a withdrawn version is not installed, and the catalog off downloads nothing', async () => {
  const pkg = catalogPackage({ id: 'withdrawn-one' });
  const yanked = setup({ plugins: [indexPlugin(pkg, { yanked: { at: '2026-12-11T00:00:00Z', reason: 'Broken build.' } })], served: serve(pkg) });
  assert.equal((await refusal(yanked.installer.stage('withdrawn-one', {}, yanked.sources))).code, 'yanked');
  const off = setup({ plugins: [indexPlugin(pkg)], served: serve(pkg), online: false });
  const error = await refusal(off.installer.stage('withdrawn-one', {}, off.sources));
  assert.equal(error.code, 'catalog-off');
  assert.equal(error.status, 503);
  assert.deepEqual([...yanked.downloads, ...off.downloads], []);
});

test('catalogOffer and pickVersion: the list and the install give the same answer', () => {
  const pkg = catalogPackage({ id: 'offer-check' });
  const plugin = CatalogIndexPayloadSchema.parse(indexPayload([indexPlugin(pkg, { apiVersion: 30 })])).plugins[0]!;
  const entry = pickVersion(plugin, { channel: 'beta' });
  assert.equal(entry?.version, '1.0.0', 'beta falls back to stable');
  const refusalOf = catalogOffer('offer-check', entry!, { apiVersion: 29, timonVersion: '0.1.15', node: '24.0.0', revocations: RevocationIndex.empty() });
  assert.equal(refusalOf?.code, 'incompatible');
});

test('a bundle: children it does not carry are resolved from the catalog, staged with it, each checked', async () => {
  const childA = catalogPackage({ id: 'child-alpha' });
  const childB = catalogPackage({ id: 'child-beta' });
  const bundle = catalogPackage({ id: 'acme-suite', kind: 'bundle', contains: ['child-alpha', 'child-beta', 'child-gamma'] });
  const env = setup({
    plugins: [indexPlugin(bundle), indexPlugin(childA), indexPlugin(childB, { apiVersion: 30 })],
    served: serve(bundle, childA, childB),
  });
  const staged = await env.installer.stage('acme-suite', {}, env.sources);
  const children = Object.fromEntries(staged.children.map((child) => [child.id, child]));
  assert.equal(children['child-alpha']?.state, 'staged');
  assert.equal(children['child-beta']?.state, 'refused');
  assert.equal(children['child-gamma']?.state, 'absent');
  assert.deepEqual(env.downloads, [archiveUrl(bundle), archiveUrl(childA)], 'an incompatible child is not downloaded');

  // Grouped consent: each token through the same confirmation, the children first.
  const alpha = children['child-alpha'];
  assert.ok(alpha && alpha.state === 'staged');
  assert.equal((await env.sources.installStaged(alpha.preview.token)).refused, null);
  const done = await env.sources.installStaged(staged.preview.token);
  assert.equal(done.refused, null);
  assert.equal(done.children.find((child) => child.id === 'child-alpha')?.state, 'kept');
  assert.ok(env.npmCalls.every((call) => call.includes('--ignore-scripts')));
});
