/**
 * What the update check offers and what a version asks for (CDC F-UPD-1,
 * F-UPD-2, F-UPD-5): the newest version this daemon can run, never a yanked,
 * revoked or incompatible one, and a consent surface whose additions — and
 * only its additions — call for a new consent.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readManifest, type PluginManifest } from '../manifest.js';
import type { CatalogIndexPayload, IndexPlugin, IndexVersion } from './contract.js';
import {
  compareMarketplaceVersions, consentSurface, diffSurface, findUpdates, indexAddsPermissions, updateKey,
  type InstalledPlugin,
} from './updates.js';

const SHA = 'a'.repeat(64);

function version(v: string, patch: Partial<IndexVersion> = {}): IndexVersion {
  return {
    version: v,
    channel: v.includes('-beta.') ? 'beta' : 'stable',
    sha256: SHA,
    size: 1000,
    url: `https://cdn.example.com/${v}.tgz`,
    contentHash: SHA,
    signatureKeyId: 'timon-marketplace-test',
    apiVersion: 29,
    engines: { node: '>=20' },
    permissions: [],
    publishedAt: '2026-12-01T00:00:00Z',
    yanked: null,
    ...patch,
  };
}

function indexed(id: string, versions: IndexVersion[]): IndexPlugin {
  return { id, publisher: 'acme-tools', trust: 'verified', latest: { stable: null, beta: null }, versions };
}

function index(plugins: IndexPlugin[]): CatalogIndexPayload {
  return { schema: 1, kind: 'catalog-index', seq: 1, generatedAt: '2026-12-01T00:00:00Z', expiresAt: '2026-12-02T00:00:00Z', plugins };
}

function manifest(timon: Record<string, unknown>): PluginManifest {
  const res = readManifest({ name: '@acme/x', version: '1.0.0', timon: { id: 'kanban-stats', apiVersion: 29, kind: ['behavior'], ...timon } });
  assert.ok(res.ok, res.ok ? '' : JSON.stringify(res));
  return res.manifest;
}

function installed(id: string, v: string, timon: Record<string, unknown> = {}): InstalledPlugin {
  return { id, pkg: `@acme/${id}`, version: v, manifest: manifest({ id, ...timon }) };
}

const OPTIONS = { channel: 'stable' as const, apiVersion: 29, node: '22.11.0' };

test('marketplace versions order as semver, a beta before its release', () => {
  assert.equal(compareMarketplaceVersions('1.2.0', '1.10.0'), -1);
  assert.equal(compareMarketplaceVersions('2.0.0-beta.2', '2.0.0-beta.10'), -1);
  assert.equal(compareMarketplaceVersions('2.0.0-beta.9', '2.0.0'), -1);
  assert.equal(compareMarketplaceVersions('2.0.0', '2.0.0'), 0);
  assert.equal(compareMarketplaceVersions('1.0.0-rc.1', '1.0.0'), null, 'not the catalog grammar');
});

test('an update that only keeps or removes rights needs no new consent', () => {
  const before = consentSurface(manifest({ permissions: ['http:outbound', 'kanban:read', 'notify'], http: { hosts: [{ host: 'api.acme.com' }] } }));
  const after = consentSurface(manifest({ permissions: ['http:outbound', 'kanban:read'], http: { hosts: [{ host: 'api.acme.com' }] } }));
  const diff = diffSurface(before, after);
  assert.equal(diff.requiresConsent, false);
  assert.deepEqual(diff.removed.permissions, ['notify']);
  assert.deepEqual(diff.added.permissions, []);
});

test('an added permission, host, secret mode or sensitive slot needs a new consent', () => {
  const permissions = ['http:outbound', 'kanban:read', 'secrets:broker', 'secrets:read'];
  const base = { permissions, http: { hosts: [{ host: 'api.acme.com' }] }, secrets: [{ name: 'ACME_TOKEN', mode: 'read' }] };
  const before = consentSurface(manifest(base));
  const cases: Array<[string, Record<string, unknown>, keyof ReturnType<typeof consentSurface>, string]> = [
    ['permission', { ...base, permissions: [...permissions, 'kanban:write'] }, 'permissions', 'kanban:write'],
    ['host', { ...base, http: { hosts: [{ host: 'api.acme.com' }, { host: 'evil.example.com' }] } }, 'hosts', 'evil.example.com'],
    ['secret mode', { ...base, secrets: [{ name: 'ACME_TOKEN', mode: 'broker' }] }, 'secrets', 'ACME_TOKEN:broker'],
    ['root slot', { ...base, kind: ['layout'], client: { slots: ['root'] } }, 'slots', 'root'],
  ];
  for (const [label, timon, kind, name] of cases) {
    const diff = diffSurface(before, consentSurface(manifest(timon)));
    assert.equal(diff.requiresConsent, true, label);
    assert.deepEqual(diff.added[kind], [name], label);
  }
});

test('a non-sensitive slot changes nothing to the consent', () => {
  const before = consentSurface(manifest({ kind: ['widget'], client: { slots: ['cockpit.widget'] } }));
  const after = consentSurface(manifest({ kind: ['widget'], client: { slots: ['cockpit.widget', 'nav.item'] } }));
  assert.equal(diffSurface(before, after).requiresConsent, false);
});

test('the index alone already tells an added permission', () => {
  assert.deepEqual(indexAddsPermissions({ permissions: ['kanban:read'] }, { permissions: ['kanban:read', 'missions:spawn'] }), ['missions:spawn']);
});

test('the newest runnable stable version is offered, its permissions compared', () => {
  const found = findUpdates([installed('kanban-stats', '1.0.0', { permissions: ['kanban:read'] })], index([
    indexed('kanban-stats', [version('1.2.0', { permissions: ['kanban:read', 'notify'] }), version('1.1.0'), version('2.0.0-beta.1'), version('1.0.0')]),
  ]), OPTIONS);
  assert.equal(found.available.length, 1);
  assert.equal(found.available[0]?.to.version, '1.2.0');
  assert.deepEqual(found.available[0]?.addedPermissions, ['notify']);
  assert.equal(updateKey(found.available[0] as never), 'kanban-stats@1.2.0');
});

test('the beta channel offers a pre-release, the stable one never does', () => {
  const idx = index([indexed('kanban-stats', [version('2.0.0-beta.1'), version('1.0.0')])]);
  assert.equal(findUpdates([installed('kanban-stats', '1.0.0')], idx, OPTIONS).available.length, 0);
  assert.equal(findUpdates([installed('kanban-stats', '1.0.0')], idx, { ...OPTIONS, channel: 'beta' }).available[0]?.to.version, '2.0.0-beta.1');
});

test('an incompatible version is never offered: an older runnable one is, and the newest is reported', () => {
  const idx = index([
    indexed('kanban-stats', [version('3.0.0', { apiVersion: 30 }), version('2.0.0', { engines: { node: '>=24' } }), version('1.5.0')]),
    indexed('other-plugin', [version('2.0.0', { apiVersion: 99 })]),
  ]);
  const found = findUpdates([installed('kanban-stats', '1.0.0'), installed('other-plugin', '1.0.0')], idx, OPTIONS);
  assert.deepEqual(found.available.map((entry) => `${entry.id}@${entry.to.version}`), ['kanban-stats@1.5.0']);
  assert.deepEqual(found.incompatible.map((entry) => [entry.id, entry.version, entry.needs.reason]), [
    ['kanban-stats', '3.0.0', 'api'],
    ['other-plugin', '2.0.0', 'api'],
  ]);
});

test('a yanked or revoked version is not offered, nor a plugin the index does not list', () => {
  const idx = index([indexed('kanban-stats', [
    version('1.3.0', { yanked: { at: '2026-12-02T00:00:00Z', reason: 'broken' } }),
    version('1.2.0', { contentHash: 'b'.repeat(64) }),
    version('1.1.0'),
  ])]);
  const found = findUpdates([installed('kanban-stats', '1.0.0'), installed('not-listed', '1.0.0')], idx, {
    ...OPTIONS,
    isRevoked: (subject) => (subject.contentHash === 'b'.repeat(64)
      ? { revoked: true, entryId: 'rev-000000000001', reason: 'security', message: 'bad', revokedAt: '2026-12-02T00:00:00Z', target: { type: 'content', contentHash: 'b'.repeat(64) }, matches: [] } as never
      : { revoked: false }),
  });
  assert.deepEqual(found.available.map((entry) => entry.to.version), ['1.1.0']);
});

test('nothing is offered without an index, nor over a newer or equal installed version', () => {
  assert.deepEqual(findUpdates([installed('kanban-stats', '1.0.0')], null, OPTIONS), { available: [], incompatible: [] });
  const idx = index([indexed('kanban-stats', [version('1.0.0')])]);
  assert.equal(findUpdates([installed('kanban-stats', '1.0.0')], idx, OPTIONS).available.length, 0);
  assert.equal(findUpdates([installed('kanban-stats', '2.0.0')], idx, OPTIONS).available.length, 0);
});
