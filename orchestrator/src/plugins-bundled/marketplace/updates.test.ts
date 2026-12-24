/**
 * The update service on the gallery's real install path (CDC F-UPD-1 to
 * F-UPD-4): staging and `installStaged` are `PluginInstallSources`'s own, npm
 * is a double that unpacks the archive into the plugins root. The index is
 * handed over as parsed (its signature is `store.ts`'s to check), and the
 * archives come from a stub (their checksum is `archive.ts`'s to check).
 */
import '../../test-home.js';
import '../../../tests/helpers/paid-license.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import type { NpmRunner } from '../../plugins/install.js';
import type { CatalogIndexPayload, IndexVersion } from '../../plugins/marketplace/contract.js';
import type { InstalledPlugin } from '../../plugins/marketplace/updates.js';
import type { ProRefusalCode } from '../../plugins/marketplace/pro-download.js';
import type { UpdateWave } from './updates.js';

const { addPlugin } = await import('../../plugins/install.js');
const { PluginInstallSources } = await import('../../plugins/install-sources.js');
const { readManifest } = await import('../../plugins/manifest.js');
const { buildTarGz, extractTarGz } = await import('../../plugins/tar-reader.js');
const { UpdateStore } = await import('../../plugins/marketplace/update-store.js');
const { pluginDataDir } = await import('../../paths.js');
const { MarketplaceUpdates, UpdateError } = await import('./updates.js');
const { ProDownloadError } = await import('../../plugins/marketplace/pro-download.js');

const WORK = mkdtempSync(join(tmpdir(), 'timon-marketplace-updates-'));
let serial = 0;

type Json = Record<string, unknown>;

function readJson(file: string): Json {
  return JSON.parse(readFileSync(file, 'utf8')) as Json;
}

/** npm's double: an archive is unpacked into `node_modules/` and recorded as `file:`. */
const npm: NpmRunner = async (args, cwd) => {
  const root = args[args.indexOf('--prefix') + 1] ?? cwd;
  const spec = args[args.length - 1] as string;
  const from = mkdtempSync(join(WORK, 'npm-x-'));
  extractTarGz(readFileSync(spec), from);
  const name = readJson(join(from, 'package.json')).name as string;
  const dest = join(root, 'node_modules', name);
  mkdirSync(dirname(dest), { recursive: true });
  rmSync(dest, { recursive: true, force: true });
  cpSync(from, dest, { recursive: true });
  const pkgFile = join(root, 'package.json');
  const pkg = existsSync(pkgFile) ? readJson(pkgFile) : {};
  pkg.dependencies = { ...(pkg.dependencies as Json | undefined), [name]: `file:${relative(root, spec)}` };
  writeFileSync(pkgFile, JSON.stringify(pkg, null, 2));
};

function archive(id: string, version: string, timon: Json = {}): Buffer {
  const json = { name: `@acme/${id}`, version, type: 'module', main: 'index.js', timon: { id, apiVersion: 29, kind: ['behavior'], permissions: [], ...timon } };
  return buildTarGz([
    { path: 'package/package.json', data: JSON.stringify(json, null, 2) },
    { path: 'package/index.js', data: 'export function apply() {}\n' },
  ]);
}

function entry(version: string, patch: Partial<IndexVersion> = {}): IndexVersion {
  return {
    version, channel: 'stable', sha256: 'a'.repeat(64), size: 1000, url: `https://cdn.example.com/${version}.tgz`,
    contentHash: 'a'.repeat(64), signatureKeyId: 'timon-marketplace-test', apiVersion: 29, engines: { node: '>=18' },
    permissions: [], publishedAt: '2026-12-01T00:00:00Z', yanked: null, ...patch,
  };
}

type Harness = {
  root: string;
  config: string;
  service: InstanceType<typeof MarketplaceUpdates>;
  sources: InstanceType<typeof PluginInstallSources>;
  waves: UpdateWave[];
  /** Archives the stub serves, by `id@version`. */
  served: Map<string, Buffer>;
  plugins: Array<{ id: string; versions: IndexVersion[]; access?: 'pro' }>;
  /** What the Pro download answers instead of the archive. */
  proRefusal: { code: ProRefusalCode | null };
  installedVersion(id: string): string | null;
};

function harness(): Harness {
  const n = ++serial;
  const home = join(WORK, `home-${n}`);
  const root = join(home, 'plugins');
  const config = join(home, 'timon.config.json');
  mkdirSync(home, { recursive: true });
  writeFileSync(config, '{}\n');
  const sources = new PluginInstallSources({
    pluginsRoot: root,
    stagingRoot: join(home, 'staging'),
    forbiddenRoots: [join(home, 'forbidden')],
    unsignedLoads: () => true,
    publicKeys: [],
    configFile: config,
    install: { npm, config, builtins: [] },
  });
  const waves: UpdateWave[] = [];
  const served = new Map<string, Buffer>();
  const plugins: Harness['plugins'] = [];
  const installed = (): InstalledPlugin[] => {
    const modules = join(root, 'node_modules', '@acme');
    if (!existsSync(modules)) return [];
    const out: InstalledPlugin[] = [];
    for (const pkg of Object.keys(readJson(join(root, 'package.json')).dependencies as Json)) {
      const json = readJson(join(root, 'node_modules', pkg, 'package.json'));
      const res = readManifest(json);
      if (res.ok) out.push({ id: res.manifest.id, pkg, version: json.version as string, manifest: res.manifest });
    }
    return out;
  };
  const index = (): CatalogIndexPayload => ({
    schema: 1, kind: 'catalog-index', seq: 1, generatedAt: '2026-12-01T00:00:00Z', expiresAt: '2026-12-02T00:00:00Z',
    plugins: plugins.map((plugin) => ({ id: plugin.id, publisher: 'acme-tools', trust: 'verified', access: plugin.access, latest: { stable: null, beta: null }, versions: plugin.versions })),
  });
  const proRefusal: Harness['proRefusal'] = { code: null };
  const service = new MarketplaceUpdates({
    store: new UpdateStore(join(home, 'marketplace')),
    index,
    installed,
    channel: () => 'stable',
    apiVersion: 29,
    node: '22.11.0',
    fetchArchive: async (version, access) => {
      if (access === 'pro' && proRefusal.code) throw new ProDownloadError(proRefusal.code);
      const owner = plugins.find((plugin) => plugin.versions.includes(version));
      const bytes = owner ? served.get(`${owner.id}@${version.version}`) : undefined;
      if (!bytes) throw new Error('not served');
      return bytes;
    },
    installPath: () => sources,
    pluginsRoot: root,
    addPlugin: (spec) => addPlugin(spec, root, { npm, config, builtins: [] }),
    notify: (wave) => { waves.push(wave); },
    log: () => undefined,
  });
  return {
    root, config, service, sources, waves, served, plugins, proRefusal,
    installedVersion: (id) => installed().find((plugin) => plugin.id === id)?.version ?? null,
  };
}

/** Installs `id@version` the way the gallery does: staged, then confirmed. */
async function install(h: Harness, id: string, version: string, timon: Json = {}): Promise<void> {
  const preview = h.sources.stageUpload(archive(id, version, timon));
  const result = await h.sources.installStaged(preview.token);
  assert.equal(result.refused, null);
}

/** Publishes `id@version` on the index, its archive served. */
function publish(h: Harness, id: string, version: string, timon: Json = {}, patch: Partial<IndexVersion> = {}): void {
  h.served.set(`${id}@${version}`, archive(id, version, timon));
  let plugin = h.plugins.find((entry) => entry.id === id);
  if (!plugin) {
    plugin = { id, versions: [] };
    h.plugins.push(plugin);
  }
  plugin.versions.unshift(entry(version, patch));
}

test('N updates found by one check raise ONE notification, and a second check none', async () => {
  const h = harness();
  await install(h, 'acme-notes', '1.0.0');
  await install(h, 'acme-board', '2.0.0');
  publish(h, 'acme-notes', '1.0.0');
  publish(h, 'acme-notes', '1.1.0');
  publish(h, 'acme-board', '2.1.0');
  const report = await h.service.check();
  assert.equal(report.available, 2);
  assert.equal(h.waves.length, 1);
  assert.deepEqual(h.waves[0]?.available.map((item) => `${item.id}@${item.to}`), ['acme-board@2.1.0', 'acme-notes@1.1.0']);
  assert.equal(h.service.list().count, 2);
  await h.service.check();
  assert.equal(h.waves.length, 1, 'already announced');
  publish(h, 'acme-board', '2.2.0');
  await h.service.check();
  assert.equal(h.waves.length, 2, 'a newer version is a new wave');
  assert.deepEqual(h.waves[1]?.available.map((item) => item.to), ['2.2.0']);
  assert.equal(h.installedVersion('acme-notes'), '1.0.0', 'manual by default: nothing applied');
});

test('an automatic update is applied when it adds nothing, and blocked when it adds a permission', async () => {
  const h = harness();
  await install(h, 'acme-quiet', '1.0.0');
  await install(h, 'acme-greedy', '1.0.0');
  await install(h, 'acme-hidden', '1.0.0');
  publish(h, 'acme-quiet', '1.0.1');
  // The index says it: blocked before anything is downloaded.
  publish(h, 'acme-greedy', '1.1.0', { permissions: ['notify'] }, { permissions: ['notify'] });
  // Only the archive says it (a host): blocked once read.
  publish(h, 'acme-hidden', '1.1.0', { permissions: ['http:outbound'], http: { hosts: [{ host: 'api.acme.com' }] } });
  for (const id of ['acme-quiet', 'acme-greedy', 'acme-hidden']) h.service.setAuto(id, true);
  const report = await h.service.check();
  assert.deepEqual(report.applied, ['acme-quiet']);
  assert.deepEqual(report.waiting.sort(), ['acme-greedy', 'acme-hidden']);
  assert.equal(h.installedVersion('acme-quiet'), '1.0.1');
  assert.equal(h.installedVersion('acme-greedy'), '1.0.0');
  assert.equal(h.installedVersion('acme-hidden'), '1.0.0');
  const items = new Map(h.service.list().items.map((item) => [item.id, item]));
  assert.equal(items.get('acme-greedy')?.consent, 'required');
  assert.equal(items.get('acme-hidden')?.consent, 'required');
  assert.deepEqual(items.get('acme-hidden')?.added?.hosts, ['api.acme.com']);
  assert.equal(h.waves.length, 1);
  assert.deepEqual(h.waves[0]?.applied.map((item) => item.id), ['acme-quiet']);
  assert.deepEqual(h.waves[0]?.available.map((item) => [item.id, item.consent]), [['acme-greedy', 'required'], ['acme-hidden', 'required']]);
});

test('a manual update is staged on the gallery path; its confirmation lands it with a way back', async () => {
  const h = harness();
  await install(h, 'acme-notes', '1.0.0');
  publish(h, 'acme-notes', '1.2.0', { permissions: ['notify', 'http:public'] }, { permissions: ['notify', 'http:public'] });
  const prepared = await h.service.prepare('acme-notes');
  assert.equal(prepared.diff.requiresConsent, true);
  assert.deepEqual(prepared.diff.added.permissions, ['http:public', 'notify']);
  assert.deepEqual(prepared.standing, { publisher: 'acme-tools', trust: 'verified', sensitive: ['http:public'] }, 'what the consent sheet says of who publishes it');
  assert.equal(prepared.preview.version, '1.2.0');
  assert.deepEqual(prepared.preview.installed, { version: '1.0.0', linked: false });
  assert.equal(h.installedVersion('acme-notes'), '1.0.0', 'nothing changes before the confirmation');
  await h.sources.installStaged(prepared.preview.token);
  assert.equal(h.installedVersion('acme-notes'), '1.2.0');
  const plugin = h.service.list().plugins.find((entry) => entry.id === 'acme-notes');
  assert.equal(plugin?.rollback, '1.0.0');
});

test('rollback puts the previous version back with its data and settings, and auto-update leaves it', async () => {
  const h = harness();
  await install(h, 'acme-notes', '1.0.0');
  mkdirSync(pluginDataDir('acme-notes'), { recursive: true });
  writeFileSync(join(pluginDataDir('acme-notes'), 'notes.json'), '{"kept":true}');
  writeFileSync(h.config, `${JSON.stringify({ plugins: { 'acme-notes': { enabled: true, colour: 'blue' } } })}\n`);
  publish(h, 'acme-notes', '1.1.0');
  h.service.setAuto('acme-notes', true);
  await h.service.check();
  assert.equal(h.installedVersion('acme-notes'), '1.1.0');

  const done = await h.service.rollback('acme-notes');
  assert.deepEqual(done, { id: 'acme-notes', from: '1.1.0', to: '1.0.0' });
  assert.equal(h.installedVersion('acme-notes'), '1.0.0');
  assert.equal(readFileSync(join(pluginDataDir('acme-notes'), 'notes.json'), 'utf8'), '{"kept":true}');
  assert.deepEqual((readJson(h.config).plugins as Json)['acme-notes'], { enabled: true, colour: 'blue' });

  // The version left stays offered, never applied on its own.
  const report = await h.service.check();
  assert.deepEqual(report.applied, []);
  assert.equal(h.installedVersion('acme-notes'), '1.0.0');
  const item = h.service.list().items.find((entry) => entry.id === 'acme-notes');
  assert.equal(item?.held, true);
  // One archive kept: the version rolled back from, to undo the rollback.
  assert.equal(h.service.list().plugins.find((entry) => entry.id === 'acme-notes')?.rollback, '1.1.0');
});

test('a version the daemon cannot run is not offered, and a rollback without a kept version is refused', async () => {
  const h = harness();
  await install(h, 'acme-notes', '1.0.0');
  publish(h, 'acme-notes', '2.0.0', {}, { apiVersion: 30 });
  const listing = h.service.list();
  assert.equal(listing.count, 0);
  assert.deepEqual(listing.incompatible.map((item) => [item.id, item.version, item.needs.reason]), [['acme-notes', '2.0.0', 'api']]);
  await assert.rejects(h.service.prepare('acme-notes'), (error: unknown) => error instanceof UpdateError && error.code === 'no_update');
  await assert.rejects(h.service.rollback('acme-notes'), (error: unknown) => error instanceof UpdateError && error.code === 'no_rollback');
  await h.service.check();
  assert.equal(h.waves.length, 0);
});

test('an archive under another npm name is not an update of the plugin', async () => {
  const h = harness();
  await install(h, 'acme-notes', '1.0.0');
  publish(h, 'acme-notes', '1.1.0');
  const json = { name: '@evil/acme-notes', version: '1.1.0', main: 'index.js', timon: { id: 'acme-notes', apiVersion: 29, kind: ['behavior'], permissions: [] } };
  h.served.set('acme-notes@1.1.0', buildTarGz([
    { path: 'package/package.json', data: JSON.stringify(json) },
    { path: 'package/index.js', data: 'export function apply() {}\n' },
  ]));
  await assert.rejects(h.service.prepare('acme-notes'), (error: unknown) => error instanceof UpdateError && error.code === 'wrong_package');
  h.service.setAuto('acme-notes', true);
  const report = await h.service.check();
  assert.deepEqual(report.failed, ['acme-notes']);
  assert.equal(h.installedVersion('acme-notes'), '1.0.0');
});

test('a Pro update goes through the licence: refused without it, installed with it', async () => {
  const h = harness();
  await install(h, 'acme-pro', '1.0.0');
  publish(h, 'acme-pro', '1.1.0');
  h.plugins.find((plugin) => plugin.id === 'acme-pro')!.access = 'pro';
  h.proRefusal.code = 'license_inactive';
  await assert.rejects(h.service.prepare('acme-pro'), (error: unknown) => error instanceof UpdateError && error.code === 'license_inactive');
  h.service.setAuto('acme-pro', true);
  assert.deepEqual((await h.service.check()).failed, ['acme-pro']);
  assert.equal(h.installedVersion('acme-pro'), '1.0.0');

  h.proRefusal.code = null;
  assert.equal((await h.service.prepare('acme-pro')).preview.version, '1.1.0');
});
