/**
 * The catalog pages last read (a plugin's page, its versions, its README, a
 * publisher's page), kept under `<home>/marketplace/pages/` so the gallery
 * shows them offline (CDC F-APP-1).
 *
 * What is written is the page as validated, with the date it was fetched;
 * every read validates it again against the same schema, so a file altered
 * or left by an older daemon is ignored like a missing one. Writes go through
 * a temporary file and a rename. File names are built from ids the schemas
 * already restrict to `[a-z0-9.-]`: no separator, no `..`, on any system.
 */
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { isMarketplaceVersion } from './contract.js';
import {
  PluginPageSchema, PluginVersionsPageSchema, PublisherPageSchema, ReadmePageSchema, isPluginId, isPublisherHandle,
  type PluginPage, type PluginVersionsPage, type PublisherPage, type ReadmePage,
} from './client.js';

export const PAGES_DIRNAME = 'pages';

export type PageKey =
  | { kind: 'plugin'; id: string }
  | { kind: 'versions'; id: string }
  | { kind: 'readme'; id: string; version: string | null }
  | { kind: 'publisher'; handle: string };

export type PageOf<K extends PageKey['kind']> =
  K extends 'plugin' ? PluginPage
    : K extends 'versions' ? PluginVersionsPage
      : K extends 'readme' ? ReadmePage
        : PublisherPage;

const SCHEMAS: { [K in PageKey['kind']]: z.ZodType<PageOf<K>, unknown> } = {
  plugin: PluginPageSchema,
  versions: PluginVersionsPageSchema,
  readme: ReadmePageSchema,
  publisher: PublisherPageSchema,
};

export function pageSchema<K extends PageKey['kind']>(kind: K): z.ZodType<PageOf<K>, unknown> {
  // A mapped type indexed by a generic key does not narrow: the table above is the check.
  return SCHEMAS[kind] as z.ZodType<PageOf<K>, unknown>;
}

/** The file of a key, or `null` for an id that could not have come from a schema. */
export function pageFileName(key: PageKey): string | null {
  switch (key.kind) {
    case 'plugin':
    case 'versions':
      return isPluginId(key.id) ? `${key.kind}-${key.id}.json` : null;
    case 'readme':
      if (!isPluginId(key.id)) return null;
      if (key.version === null) return `readme-${key.id}-latest.json`;
      return isMarketplaceVersion(key.version) ? `readme-${key.id}-${key.version}.json` : null;
    case 'publisher':
      return isPublisherHandle(key.handle) ? `publisher-${key.handle}.json` : null;
  }
}

export type CachedPage<T> = { page: T; fetchedAt: string };

const Stored = z.object({ fetchedAt: z.string().refine((value) => !Number.isNaN(Date.parse(value))), page: z.unknown() });

export class MarketplacePageCache {
  constructor(private readonly dir: string) {}

  private path(name: string): string {
    return join(this.dir, PAGES_DIRNAME, name);
  }

  read<K extends PageKey['kind']>(key: PageKey & { kind: K }): CachedPage<PageOf<K>> | null {
    const name = pageFileName(key);
    if (!name) return null;
    try {
      const stored = Stored.parse(JSON.parse(readFileSync(this.path(name), 'utf8')) as unknown);
      const page = pageSchema(key.kind).safeParse(stored.page);
      return page.success ? { page: page.data, fetchedAt: stored.fetchedAt } : null;
    } catch {
      return null;
    }
  }

  /** Never throws: a full disk costs the offline copy, not the answer. */
  write<K extends PageKey['kind']>(key: PageKey & { kind: K }, page: PageOf<K>, fetchedAt: Date): boolean {
    const name = pageFileName(key);
    if (!name) return false;
    const target = this.path(name);
    const tmp = this.path(`.${name}.${process.pid}.${Date.now()}.tmp`);
    try {
      mkdirSync(join(this.dir, PAGES_DIRNAME), { recursive: true });
      writeFileSync(tmp, `${JSON.stringify({ fetchedAt: fetchedAt.toISOString(), page })}\n`);
      renameSync(tmp, target);
      return true;
    } catch {
      try { unlinkSync(tmp); } catch { /* never written, or already renamed */ }
      return false;
    }
  }

  /** A page the catalog no longer serves (404): its offline copy goes too. */
  forget(key: PageKey): void {
    const name = pageFileName(key);
    if (!name) return;
    try { unlinkSync(this.path(name)); } catch { /* already absent */ }
  }
}
