/**
 * Catalog plugins and host values for the tests of the catalog's surfaces
 * (`marketplace.test.ts`, `marketplace-template.test.ts`): never imported by
 * the app.
 */
import { catalogCardData, type CatalogEntry } from '@/lib/marketplace';
import type { PluginPublic } from '@/lib/plugin-gallery';
import type { MarketplaceCardValue, MarketplacePageValue } from './marketplace-context';

export const ENTRY: CatalogEntry = {
  id: 'acme-notes',
  publisher: 'acme',
  trust: 'verified',
  latest: { stable: '1.2.0', beta: null },
  version: '1.2.0',
  channel: 'stable',
  apiVersion: 29,
  compatible: true,
  refusal: null,
  permissions: ['storage:read', 'http:outbound'],
  size: 12_345,
  publishedAt: '2026-12-01T10:00:00.000Z',
  label: 'Acme Notes',
  description: 'Notes for your agents.',
  categories: ['other'],
  keywords: [],
  installs: 1200,
  publisherName: 'Acme Inc.',
  icon: null,
  screenshots: [],
  matches: [],
};

export const REVOKED: CatalogEntry = { ...ENTRY, id: 'evil-thing', label: 'Evil', refusal: { code: 'revoked', message: 'evil-thing@1.2.0 was revoked by the plugin catalog: malware', requires: null } };
export const YANKED: CatalogEntry = { ...ENTRY, id: 'old-thing', label: 'Old', trust: 'community', refusal: { code: 'yanked', message: 'withdrawn', requires: null } };
export const TOO_NEW: CatalogEntry = {
  ...ENTRY, id: 'future-thing', label: 'Future', trust: 'official', publisher: 'timon', compatible: false,
  refusal: { code: 'incompatible', message: 'needs more', requires: { kind: 'api', apiVersion: 31, daemonApiVersion: 29, timonVersion: '0.1.16' } },
};

export function installedPlugin(id: string, version: string, update?: string): PluginPublic {
  return {
    id, pkg: `@acme/${id}`, version, source: 'third-party', tier: null, wanted: null, state: 'active', reason: null, error: null,
    kind: ['widget'], label: 'Acme Notes', description: null, author: 'Acme', signed: true, screenshots: [], cover: null,
    slots: [], route: null, declares: {}, modifies: [], contains: [], client: null, settings: [],
    ...(update ? { update: { version: update, channel: 'stable' as const, consent: 'none' as const } } : {}),
  };
}

export function cardValue(entry: CatalogEntry, installed: PluginPublic | null = null): MarketplaceCardValue {
  const update = installed?.update ? { version: installed.update.version } : null;
  const card = catalogCardData(entry, installed, update);
  const state = card.catalogState ?? 'available';
  return {
    entry, card, state, installedVersion: installed?.version ?? null,
    href: `/plugins/catalog/${entry.id}`, publisherHref: `/plugins/publishers/${entry.publisher}`,
    open: () => {}, install: state === 'available' ? () => {} : null, installing: false,
  };
}

export function pageValue(patch: Partial<MarketplacePageValue> = {}): MarketplacePageValue {
  return {
    id: 'acme-notes', loading: false, error: null,
    plugin: {
      id: 'acme-notes', publisher: { handle: 'acme', displayName: 'Acme Inc.', verified: true }, trust: 'verified',
      label: 'Acme Notes', description: 'Notes for your agents.', icon: 'https://cdn.example/icon.png', categories: [], keywords: [],
      homepage: 'https://acme.example', repository: null, support: null, license: 'MIT',
      latest: { stable: '1.2.0', beta: null }, permissions: ['storage:read'], installs: 1200,
    },
    indexed: null, entry: ENTRY, stale: false, fetchedAt: '2026-12-10T08:00:00.000Z',
    readme: { version: '1.2.0', html: '<h1>Acme Notes</h1><p>Hello</p>' },
    versions: [], state: 'available', installedVersion: null, update: null, rollback: null,
    canManage: true, busy: null, install: () => {}, updateNow: () => {}, revert: () => {},
    publisherHref: null, back: () => {},
    ...patch,
  };
}
