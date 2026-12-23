/**
 * What `@timon/marketplace` answers the app: the catalog from the signed
 * index, a plugin's or a publisher's page, and the refresh of the index.
 *
 * - The catalog list and its search read the index held by the shared store:
 *   verified, cached, the last known valid state offline. A search runs here,
 *   on the index and the pages already cached: the site has no search route,
 *   and nothing the person types leaves the machine.
 * - A page is read from its cache while it is fresh, else from the site; a
 *   failed request answers the cached copy (`stale: true`), and only with no
 *   copy at all is it an error. A 404 drops the copy: the site no longer
 *   shows that plugin.
 * - Offline (`online()` false), nothing is requested: the cached state only.
 *
 * Every refusal is a `CatalogError`; the routes turn it into a status.
 */
import type { CatalogIndexPayload, IndexPlugin, IndexVersion, MarketplaceChannel } from '../../plugins/marketplace/contract.js';
import type { DocumentStatus, MarketplaceDocumentStore, StoreWarning } from '../../plugins/marketplace/store.js';
import {
  CatalogError, catalogMediaUrl, isPluginId, isPublisherHandle,
  type CatalogErrorCode, type MarketplaceClient, type PluginPage, type PluginVersionsPage, type PublisherPage, type ReadmePage,
} from '../../plugins/marketplace/client.js';
import { ICON_MAX_BYTES, SCREENSHOT_MAX_BYTES, mediaRev, type CatalogMediaCache, type Media } from '../../plugins/marketplace/media.js';
import type { MarketplacePageCache, PageKey, PageOf } from '../../plugins/marketplace/pages.js';
import { isMarketplaceVersion } from '../../plugins/marketplace/contract.js';
import type { OfferRefusal } from '../../plugins/marketplace/install.js';
import { PLUGIN_CATEGORIES, pluginCategories, type PluginCategory } from '../../plugins/categories.js';
import { sensitivePermissions } from '../../plugins/manifest.js';
import { matchWords, searchWords, type CatalogMatch, type SearchFields } from './search.js';

/** A page fresher than this is not requested again. */
export const PAGE_TTL_MS = 15 * 60_000;
export const LIST_LIMIT_MAX = 100;
export const QUERY_MAX = 100;
/** Pages requested at once when the cache is filled in the background. */
export const FILL_CONCURRENCY = 4;
/** A cached page older than this is read again by a fill: its installs and words move. */
export const FILL_MAX_AGE_MS = 24 * 3_600_000;
/** Failures in a row after which a fill stops: the site is down, or asks to be left alone. */
const FILL_FAILURES_MAX = 8;

export type CatalogEntry = {
  id: string;
  publisher: string;
  trust: IndexPlugin['trust'];
  latest: IndexPlugin['latest'];
  /** The signed index's selection; absent when it names none. */
  featured?: boolean | number;
  /** The signed index's `access`: present for a Pro plugin only. */
  access?: 'pro';
  /** The version offered on the channel asked for. */
  version: string;
  channel: MarketplaceChannel;
  apiVersion: number;
  /** False when the version needs a newer plugin API, or another Node, than this daemon's: shown, never offered. */
  compatible: boolean;
  /** Why the Install button stays off (revoked, withdrawn, incompatible); `null`: it is offered. Same answer as an install. */
  refusal: OfferRefusal | null;
  permissions: string[];
  /** Of `permissions`, the sensitive ones: the page says them first. */
  sensitive: string[];
  size: number;
  publishedAt: string;
  /** From the plugin's page when it is cached; `null` until it is read once. */
  label: string | null;
  description: string | null;
  // The rest comes from the cached page too: empty or `null` while it is unread.
  /** Known slugs, `other` for a page that names none or an unknown one (`plugins/categories.ts`). */
  categories: PluginCategory[];
  keywords: string[];
  installs: number | null;
  publisherName: string | null;
  /** Paths of this daemon (`CatalogMediaPaths`), never addresses of the catalog. */
  icon: string | null;
  cover: string | null;
  screenshots: string[];
  /** Where each word of the search was found; empty without one. */
  matches: CatalogMatch[];
};

export type CatalogListing = {
  items: CatalogEntry[];
  total: number;
  /** Every category and how many plugins of the channel it holds, search and filter aside. */
  categories: Array<{ id: PluginCategory; count: number }>;
  /** The index served, or all nulls when none was ever verified. */
  index: Pick<DocumentStatus, 'seq' | 'expiresAt' | 'expired' | 'source'>;
};

export type ListQuery = { q?: string; category?: PluginCategory; channel?: MarketplaceChannel; limit?: number; offset?: number };

export type PageAnswer<T> = { page: T; fetchedAt: string; stale: boolean };

/** A plugin's images as paths of this daemon; an address of the catalog never reaches a browser. */
export type CatalogMediaPaths = { icon: string | null; cover: string | null; screenshots: string[] };
export type MediaSlot = 'icon' | 'cover' | number;

export type RefreshOutcome = 'updated' | 'unchanged' | 'offline' | 'failed';

export type MarketplaceStatus = {
  online: boolean;
  /** The catalog origin; `null` when the setting is not a usable address. */
  origin: string | null;
  index: DocumentStatus;
  lastRefresh: { at: string; outcome: RefreshOutcome; error: CatalogErrorCode | null } | null;
};

export type MarketplaceServiceDeps = {
  store: MarketplaceDocumentStore;
  client: MarketplaceClient;
  pages: MarketplacePageCache;
  /** Absent, no entry has an image. */
  media?: CatalogMediaCache;
  /** The module's switch and Timon's offline setting, read at every call. */
  online: () => boolean;
  /** The plugin API this daemon implements (`PLUGIN_API_VERSION`). */
  apiVersion: number;
  /** Whether a version may be installed here (`CatalogInstaller.offer`); absent, only the plugin API is compared. */
  offer?: (pluginId: string, entry: IndexVersion) => OfferRefusal | null;
  now?: () => Date;
  /** A newer index was accepted. */
  onIndexChanged?: (seq: number) => void;
  /** A background fill read pages: the list has new words to show. */
  onPagesFilled?: (seq: number) => void;
  log?: (message: string) => void;
};

function entryVersion(plugin: IndexPlugin, channel: MarketplaceChannel): IndexVersion | null {
  const wanted = channel === 'beta' ? plugin.latest.beta ?? plugin.latest.stable : plugin.latest.stable;
  if (!wanted) return null;
  return plugin.versions.find((entry) => entry.version === wanted && entry.yanked === null) ?? null;
}

function searchFields(entry: CatalogEntry, page: PluginPage | null): SearchFields {
  return {
    name: [entry.label ?? '', entry.id],
    description: [entry.description ?? ''],
    keyword: entry.keywords,
    category: page?.categories ?? [],
    publisher: [entry.publisherName ?? '', entry.publisher],
  };
}

export class MarketplaceService {
  private lastRefresh: MarketplaceStatus['lastRefresh'] = null;
  private refreshing: Promise<RefreshOutcome> | null = null;
  private filling: Promise<number> | null = null;
  private stopped = false;
  private readonly inFlight = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: MarketplaceServiceDeps) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private log(message: string): void {
    (this.deps.log ?? ((line: string) => console.warn(`[marketplace] ${line}`)))(message);
  }

  status(): MarketplaceStatus {
    return {
      online: this.deps.online(),
      origin: this.deps.client.origin(),
      index: this.deps.store.status('catalog-index'),
      lastRefresh: this.lastRefresh,
    };
  }

  /** One fetch of the signed index; concurrent callers share it. Never throws. */
  refresh(): Promise<RefreshOutcome> {
    if (!this.refreshing) {
      this.refreshing = this.runRefresh().finally(() => { this.refreshing = null; });
    }
    return this.refreshing;
  }

  private async runRefresh(): Promise<RefreshOutcome> {
    const at = this.now().toISOString();
    if (!this.deps.online()) {
      this.lastRefresh = { at, outcome: 'offline', error: null };
      return 'offline';
    }
    try {
      const body = await this.deps.client.document('catalog-index');
      const accepted = this.deps.store.accept('catalog-index', body);
      if (!accepted.ok) {
        // A signature, key or replay refusal: the index held stays, the new one is ignored.
        this.log(`catalog index ignored (${accepted.reason}): ${accepted.message}`);
        this.lastRefresh = { at, outcome: 'failed', error: 'invalid_response' };
        return 'failed';
      }
      this.warn(accepted.warnings);
      this.lastRefresh = { at, outcome: accepted.changed ? 'updated' : 'unchanged', error: null };
      if (accepted.changed) this.deps.onIndexChanged?.(accepted.seq);
      return this.lastRefresh.outcome;
    } catch (error) {
      const code = error instanceof CatalogError ? error.code : 'network';
      this.log(`catalog index not refreshed: ${error instanceof Error ? error.message : 'failed'}`);
      this.lastRefresh = { at, outcome: code === 'offline' ? 'offline' : 'failed', error: code === 'offline' ? null : code };
      return this.lastRefresh.outcome;
    }
  }

  private warn(warnings: readonly StoreWarning[]): void {
    for (const warning of warnings) this.log(warning.message);
  }

  /**
   * Reads the pages the list lacks, so it has names and descriptions before
   * anyone opens a plugin. `FILL_CONCURRENCY` at a time; answers how many were
   * read, never rejects, and requests nothing offline. One fill at a time.
   */
  fillPages(): Promise<number> {
    if (!this.filling) {
      this.filling = this.runFill()
        .catch((error: unknown) => {
          this.log(`catalog pages not read: ${error instanceof Error ? error.message : 'failed'}`);
          return 0;
        })
        .finally(() => { this.filling = null; });
    }
    return this.filling;
  }

  /** The module is switched off: a fill in progress requests nothing more. */
  stop(): void {
    this.stopped = true;
  }

  private outdated(plugin: IndexPlugin): boolean {
    const cached = this.deps.pages.read({ kind: 'plugin', id: plugin.id });
    if (!cached) return true;
    if (cached.page.latest.stable !== plugin.latest.stable || cached.page.latest.beta !== plugin.latest.beta) return true;
    return this.now().getTime() - Date.parse(cached.fetchedAt) >= FILL_MAX_AGE_MS;
  }

  private async runFill(): Promise<number> {
    const index = this.deps.store.index();
    if (!index || !this.deps.online()) return 0;
    const due = index.plugins.filter((plugin) => this.outdated(plugin));
    let next = 0;
    let read = 0;
    let failures = 0;
    const worker = async (): Promise<void> => {
      while (!this.stopped && this.deps.online() && failures < FILL_FAILURES_MAX) {
        const plugin = due[next++];
        if (!plugin) return;
        try {
          const answer = await this.plugin(plugin.id);
          if (answer.stale) failures += 1;
          else {
            failures = 0;
            read += 1;
          }
        } catch (error) {
          // A plugin the site does not show is an answer, not a failure of the site.
          if (!(error instanceof CatalogError && error.code === 'not_found')) failures += 1;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(FILL_CONCURRENCY, due.length) }, worker));
    if (read > 0 && !this.stopped) this.deps.onPagesFilled?.(index.seq);
    return read;
  }

  list(query: ListQuery = {}): CatalogListing {
    const index: CatalogIndexPayload | null = this.deps.store.index();
    const status = this.deps.store.status('catalog-index');
    const meta = { seq: status.seq, expiresAt: status.expiresAt, expired: status.expired, source: status.source };
    const counts = new Map<PluginCategory, number>(PLUGIN_CATEGORIES.map((id) => [id, 0]));
    const categories = (): CatalogListing['categories'] => [...counts].map(([id, count]) => ({ id, count }));
    if (!index) return { items: [], total: 0, categories: categories(), index: meta };
    const channel = query.channel ?? 'stable';
    const words = searchWords((query.q ?? '').slice(0, QUERY_MAX));
    const found: CatalogEntry[] = [];
    for (const plugin of index.plugins) {
      const version = entryVersion(plugin, channel);
      if (!version) continue;
      const page = this.deps.pages.read({ kind: 'plugin', id: plugin.id })?.page ?? null;
      const refusal = this.deps.offer?.(plugin.id, version) ?? null;
      const entry: CatalogEntry = {
        id: plugin.id,
        publisher: plugin.publisher,
        trust: plugin.trust,
        latest: plugin.latest,
        ...(plugin.featured !== undefined ? { featured: plugin.featured } : {}),
        ...(plugin.access === 'pro' ? { access: 'pro' as const } : {}),
        version: version.version,
        channel: version.channel,
        apiVersion: version.apiVersion,
        compatible: version.apiVersion <= this.deps.apiVersion && refusal?.code !== 'incompatible',
        refusal,
        permissions: version.permissions,
        sensitive: sensitivePermissions(version.permissions),
        size: version.size,
        publishedAt: version.publishedAt,
        label: page?.label ?? null,
        description: page?.description ?? null,
        categories: page ? pluginCategories(page.categories) : [],
        keywords: page?.keywords ?? [],
        installs: page?.installs ?? null,
        publisherName: page?.publisher.displayName ?? null,
        ...this.mediaPaths(plugin.id, page),
        matches: [],
      };
      for (const category of entry.categories) counts.set(category, (counts.get(category) ?? 0) + 1);
      if (query.category && !entry.categories.includes(query.category)) continue;
      const hits = matchWords(words, searchFields(entry, page));
      if (hits) found.push({ ...entry, matches: hits });
    }
    const offset = Math.max(0, Math.trunc(query.offset ?? 0));
    const limit = Math.min(LIST_LIMIT_MAX, Math.max(1, Math.trunc(query.limit ?? LIST_LIMIT_MAX)));
    return { items: found.slice(offset, offset + limit), total: found.length, categories: categories(), index: meta };
  }

  /** The signed index entry of a plugin, or `null` when the index does not list it. */
  indexed(id: string): IndexPlugin | null {
    return this.deps.store.index()?.plugins.find((plugin) => plugin.id === id) ?? null;
  }

  mediaPaths(id: string, page: PluginPage | null): CatalogMediaPaths {
    const origin = this.deps.media ? this.deps.client.origin() : null;
    const path = (link: string | null, name: string): string | null => {
      const url = catalogMediaUrl(origin, link);
      return url ? `/api/marketplace/plugins/${id}/${name}?rev=${mediaRev(url)}` : null;
    };
    return {
      icon: path(page?.icon ?? null, 'icon'),
      cover: path(page?.cover ?? null, 'cover'),
      // The index of a path is the one in the page, so a screenshot left out shifts nothing.
      screenshots: (page?.screenshots ?? []).flatMap((link, index) => path(link, `screenshots/${index}`) ?? []),
    };
  }

  /** The bytes of an image the cached page of `id` names. The address is never the caller's. */
  async image(id: string, slot: MediaSlot): Promise<Media> {
    const page = isPluginId(id) ? this.deps.pages.read({ kind: 'plugin', id })?.page : undefined;
    const link = slot === 'icon' ? page?.icon : slot === 'cover' ? page?.cover : page?.screenshots[slot];
    const url = catalogMediaUrl(this.deps.client.origin(), link ?? null);
    if (!url || !this.deps.media) throw new CatalogError('not_found', 'not in the catalog', 404);
    return this.deps.media.get(url, slot === 'icon' ? ICON_MAX_BYTES : SCREENSHOT_MAX_BYTES);
  }

  plugin(id: string): Promise<PageAnswer<PluginPage>> {
    return this.page({ kind: 'plugin', id }, () => this.deps.client.plugin(id));
  }

  versions(id: string): Promise<PageAnswer<PluginVersionsPage>> {
    return this.page({ kind: 'versions', id }, () => this.deps.client.versions(id));
  }

  readme(id: string, version: string | null): Promise<PageAnswer<ReadmePage>> {
    return this.page({ kind: 'readme', id, version }, () => this.deps.client.readme(id, version ?? undefined));
  }

  publisher(handle: string): Promise<PageAnswer<PublisherPage>> {
    return this.page({ kind: 'publisher', handle }, () => this.deps.client.publisher(handle));
  }

  private keyOf(key: PageKey): string {
    switch (key.kind) {
      case 'plugin':
      case 'versions': return `${key.kind}:${key.id}`;
      case 'readme': return `readme:${key.id}:${key.version ?? ''}`;
      case 'publisher': return `publisher:${key.handle}`;
    }
  }

  private valid(key: PageKey): boolean {
    switch (key.kind) {
      case 'plugin':
      case 'versions': return isPluginId(key.id);
      case 'readme': return isPluginId(key.id) && (key.version === null || isMarketplaceVersion(key.version));
      case 'publisher': return isPublisherHandle(key.handle);
    }
  }

  private async page<K extends PageKey['kind']>(key: PageKey & { kind: K }, fetchPage: () => Promise<PageOf<K>>): Promise<PageAnswer<PageOf<K>>> {
    if (!this.valid(key)) throw new CatalogError('not_found', 'not in the catalog', 404);
    const cached = this.deps.pages.read<K>(key);
    const now = this.now();
    if (cached && now.getTime() - Date.parse(cached.fetchedAt) < PAGE_TTL_MS) {
      return { page: cached.page, fetchedAt: cached.fetchedAt, stale: false };
    }
    if (!this.deps.online()) {
      if (cached) return { page: cached.page, fetchedAt: cached.fetchedAt, stale: true };
      throw new CatalogError('offline', 'the plugin catalog is off');
    }
    const flightKey = this.keyOf(key);
    const running = this.inFlight.get(flightKey) as Promise<PageAnswer<PageOf<K>>> | undefined;
    if (running) return running;
    const request = (async (): Promise<PageAnswer<PageOf<K>>> => {
      try {
        const page = await fetchPage();
        this.deps.pages.write<K>(key, page, now);
        return { page, fetchedAt: now.toISOString(), stale: false };
      } catch (error) {
        if (error instanceof CatalogError && error.code === 'not_found') {
          this.deps.pages.forget(key);
          throw error;
        }
        if (cached) return { page: cached.page, fetchedAt: cached.fetchedAt, stale: true };
        throw error instanceof CatalogError ? error : new CatalogError('network', 'the catalog cannot be reached');
      }
    })().finally(() => { this.inFlight.delete(flightKey); });
    this.inFlight.set(flightKey, request);
    return request;
  }
}
