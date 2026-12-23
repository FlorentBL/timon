/**
 * The plugin catalog as the app reads it (`@timon/marketplace`, CDC F-APP-4
 * to F-APP-6): the Discover tab, a plugin's page and a publisher's page.
 *
 * Every read goes through the daemon (`/api/ui/marketplace/*`), which holds
 * the signed index and a cache of the pages: the browser never contacts the
 * site, and nothing it shows is loaded from an address of the site. An icon or
 * a screenshot is a path of the daemon, which fetches and checks it
 * (`catalogMediaProxyUrl`); the addresses a page names are never loaded, and
 * the README's images are dropped by the sanitizer (`readmeHtml`).
 *
 * The shapes below mirror the daemon's routes
 * (`orchestrator/src/plugins-bundled/marketplace/{routes,service,updates}.ts`).
 * The mapping to `PluginCardData` lives here, as `toCardData` does for the
 * local gallery: one card for both sources (plan §10.12).
 */
import type { PluginCardData } from '@/components/plugin-card';
import type { PluginPublic } from '@/lib/plugin-gallery';
import type { PluginCategory } from '@/lib/plugin-categories';
import { catalogRequirementText, type CatalogRequirement, type CatalogStanding, type CatalogTrust, type PluginPreview } from '@/lib/plugin-install';
import { apiErrorMessage } from '@/lib/api-error';
import { sanitizeMarkdownHtml } from '@/lib/markdown';
import { t } from '@/lib/i18n';
import { permissionWords } from '@/lib/plugin-permissions';
import { shippedWords } from '@/lib/plugin-pro';

export const MARKETPLACE_MODULE = '@timon/marketplace';

export type { CatalogTrust };
export const CATALOG_TRUSTS: readonly CatalogTrust[] = ['official', 'verified', 'community'];

export type CatalogChannel = 'stable' | 'beta';

export type CatalogRefusal = {
  code: 'yanked' | 'revoked' | 'incompatible';
  /** The daemon's English sentence, for a tooltip; the card reads a sentence of the locale. */
  message: string;
  requires: CatalogRequirement | null;
};

/** Where a word of the search was found, and the word as the plugin writes it (a category's slug). */
export type CatalogMatch = { field: 'name' | 'description' | 'keyword' | 'category' | 'publisher'; word: string };

/** One plugin of `GET /api/marketplace/plugins`: what the signed index says, plus its cached page's words. */
export type CatalogEntry = {
  id: string;
  publisher: string;
  trust: CatalogTrust;
  latest: { stable: string | null; beta: string | null };
  /** The catalog's own selection on the head of Discover: `true`, or a rank. */
  featured?: boolean | number;
  /** Present for a Pro plugin only; older daemons never say. */
  access?: 'pro';
  version: string;
  channel: CatalogChannel;
  apiVersion: number;
  compatible: boolean;
  refusal: CatalogRefusal | null;
  permissions: string[];
  /** Of `permissions`, the sensitive ones. Absent from older daemons. */
  sensitive?: string[];
  size: number;
  publishedAt: string;
  label: string | null;
  description: string | null;
  /** The rest comes from the cached page too: empty or `null` while it is unread. */
  categories: PluginCategory[];
  keywords: string[];
  installs: number | null;
  publisherName: string | null;
  /** Daemon paths (`/api/marketplace/plugins/…`): load them through `catalogMediaProxyUrl`. */
  icon: string | null;
  screenshots: string[];
  /** One per word searched; empty without a search. */
  matches: CatalogMatch[];
};

export type CatalogIndexMeta = {
  seq: number | null;
  expiresAt: string | null;
  expired: boolean;
  source: 'cache' | 'network' | null;
};

export type CatalogListing = {
  items: CatalogEntry[];
  total: number;
  /** Every category with how many plugins of the channel it holds, search and filter aside. */
  categories: Array<{ id: PluginCategory; count: number }>;
  index: CatalogIndexMeta;
};

export type MarketplaceStatus = {
  online: boolean;
  origin: string | null;
  index: CatalogIndexMeta & { keyId: string | null; lastSeq: number | null };
  lastRefresh: { at: string; outcome: 'updated' | 'unchanged' | 'offline' | 'failed'; error: string | null } | null;
};

export type PageAnswer<T> = { page: T; fetchedAt: string; stale: boolean };

export type CatalogPluginPage = {
  id: string;
  publisher: { handle: string; displayName: string; verified: boolean };
  trust: CatalogTrust;
  label: string;
  description: string;
  /** A remote address: never loaded by the app. */
  icon: string | null;
  /** A remote address too: the app loads `media.cover`. */
  cover?: string | null;
  /** The colours of the page's banner. */
  palette?: string[];
  categories: string[];
  keywords: string[];
  homepage: string | null;
  repository: string | null;
  support: string | null;
  license: string | null;
  latest: { stable: string | null; beta: string | null };
  permissions: string[];
  installs: number | null;
};

/** The signed index's own entry of a plugin, next to its page (`indexed`). */
export type IndexedPlugin = {
  id: string;
  publisher: string;
  trust: CatalogTrust;
  latest: { stable: string | null; beta: string | null };
  versions: Array<{ version: string; channel: CatalogChannel; apiVersion: number; permissions: string[]; size: number; publishedAt: string; yanked: { at: string; reason: string } | null }>;
};

/** The images of a plugin's page as daemon paths. */
export type CatalogMediaPaths = { icon: string | null; cover?: string | null; screenshots: string[] };

export type CatalogPluginAnswer = PageAnswer<CatalogPluginPage> & { indexed: IndexedPlugin | null; media: CatalogMediaPaths };

/**
 * A daemon image path as the browser loads it. Anything else reads as no
 * image: the browser never loads an address the daemon did not hand out.
 */
export function catalogMediaProxyUrl(path: string | null): string | null {
  return path?.startsWith('/api/marketplace/plugins/') ? `${BASE}${path.slice('/api/marketplace'.length)}` : null;
}

export type CatalogVersion = {
  version: string;
  channel: CatalogChannel;
  publishedAt: string;
  apiVersion: number;
  permissions: string[];
  size: number;
  yanked: { at: string | null; reason: string | null } | null;
  releaseNotes: string | null;
};

export type CatalogReadme = { version: string; html: string };

export type CatalogPublisher = {
  handle: string;
  displayName: string;
  kind: string | null;
  bio: string | null;
  website: string | null;
  verified: boolean;
  plugins: string[];
  installs: number | null;
};

export type UpdateItem = {
  id: string;
  pkg: string;
  installed: string;
  version: string;
  channel: CatalogChannel;
  publishedAt: string;
  consent: 'required' | 'none' | 'unknown';
  auto: boolean;
  held: boolean;
};

export type UpdateListing = {
  channel: CatalogChannel;
  count: number;
  items: UpdateItem[];
  incompatible: Array<{ id: string; installed: string; version: string }>;
  plugins: Array<{ id: string; version: string; auto: boolean; rollback: string | null }>;
};

/** Why a read failed, in the terms the screens word differently. */
export type CatalogFailure = 'off' | 'offline' | 'not_found' | 'unauthorized' | 'unavailable';

export class CatalogReadError extends Error {
  constructor(readonly failure: CatalogFailure, message: string, readonly code: string | null = null) {
    super(message);
    this.name = 'CatalogReadError';
  }
}

const BASE = '/api/ui/marketplace';

function failureOf(status: number, code: string | null): CatalogFailure {
  if (status === 401) return 'unauthorized';
  if (code === 'marketplace_offline' || code === 'update_offline' || status === 503) return 'offline';
  if (code === 'marketplace_not_found') return 'not_found';
  // A 404 with no catalog code is the route itself missing: the module is off.
  if (status === 404) return 'off';
  return 'unavailable';
}

async function call<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method,
      cache: 'no-store',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new CatalogReadError('unavailable', t('apiErrors.marketplace_unavailable'));
  }
  const json: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code = typeof (json as { code?: unknown } | null)?.code === 'string' ? (json as { code: string }).code : null;
    const failure = failureOf(response.status, code);
    const message = failure === 'off' ? t('pluginsPage.discover.off') : apiErrorMessage(json, { status: response.status });
    throw new CatalogReadError(failure, message, code);
  }
  return json as T;
}

export function fetchCatalogStatus(): Promise<MarketplaceStatus> {
  return call('GET', '');
}

export function fetchCatalog(query: { q?: string; category?: PluginCategory; channel?: CatalogChannel } = {}): Promise<CatalogListing> {
  const params = new URLSearchParams();
  if (query.q?.trim()) params.set('q', query.q.trim().slice(0, 100));
  if (query.category) params.set('category', query.category);
  if (query.channel) params.set('channel', query.channel);
  const text = params.toString();
  return call('GET', `/plugins${text ? `?${text}` : ''}`);
}

/** The daemon's largest page of the list (`LIST_LIMIT_MAX`). */
const LIST_PAGE = 100;

/**
 * Every plugin of the catalog: the screens search, count and sort it here, so
 * a first page alone would hide the rest without saying so.
 */
export async function fetchWholeCatalog(): Promise<CatalogListing> {
  const first = await fetchCatalog();
  const items = [...first.items];
  while (items.length < first.total) {
    const next: CatalogListing = await call('GET', `/plugins?limit=${LIST_PAGE}&offset=${items.length}`);
    if (next.items.length === 0) break;
    items.push(...next.items);
  }
  return { ...first, items };
}

export function fetchCatalogPlugin(id: string): Promise<CatalogPluginAnswer> {
  return call('GET', `/plugins/${encodeURIComponent(id)}`);
}

export function fetchCatalogVersions(id: string): Promise<PageAnswer<{ versions: CatalogVersion[] }>> {
  return call('GET', `/plugins/${encodeURIComponent(id)}/versions`);
}

export function fetchCatalogReadme(id: string, version?: string): Promise<PageAnswer<CatalogReadme>> {
  return call('GET', `/plugins/${encodeURIComponent(id)}/readme${version ? `?v=${encodeURIComponent(version)}` : ''}`);
}

export function fetchCatalogPublisher(handle: string): Promise<PageAnswer<CatalogPublisher>> {
  return call('GET', `/publishers/${encodeURIComponent(handle)}`);
}

export function fetchUpdates(): Promise<UpdateListing> {
  return call('GET', '/updates');
}

type Surface = { permissions: string[]; hosts: string[]; binaries: string[]; secrets: string[]; slots: string[]; publicRoutes: string[]; webhooks: string[] };

export type PreparedUpdate = {
  id: string;
  from: string;
  to: string;
  diff: { added: Surface; removed: Surface; requiresConsent: boolean };
  preview: PluginPreview;
  /** Absent from older daemons. */
  standing?: CatalogStanding;
};

/**
 * Downloads and stages an update: the gallery's preview, confirmed like any
 * other with its token, and what the version adds to what was granted.
 */
export function prepareUpdate(id: string): Promise<PreparedUpdate> {
  return call('POST', `/updates/${encodeURIComponent(id)}/prepare`, {});
}

/** What an update adds, for the consent sheet's notice: permissions in plain words, the rest by name. */
export function addedByUpdate(diff: PreparedUpdate['diff']): string[] {
  const { added } = diff;
  const permissions = added.permissions.length > 0 ? [permissionWords(added.permissions)] : [];
  return [...permissions, ...added.hosts, ...added.binaries, ...added.secrets, ...added.slots, ...added.publicRoutes, ...added.webhooks];
}

/** Puts the previous version back; the daemon recomposes on the spot. */
export function rollbackPlugin(id: string): Promise<{ id: string; from: string; to: string }> {
  return call('POST', `/updates/${encodeURIComponent(id)}/rollback`, {});
}

/** Plugin and publisher pages of the app. */
export function catalogPluginHref(id: string): string {
  return `/plugins/catalog/${encodeURIComponent(id)}`;
}

export function publisherHref(handle: string): string {
  return `/plugins/publishers/${encodeURIComponent(handle)}`;
}

/**
 * Where a plugin of the catalog stands on this machine, which decides its
 * button: `available` (Install), `update` (Update), `installed` (nothing to
 * do), `refused` (revoked, withdrawn or needing another Timon: no button).
 */
export type CatalogState = 'available' | 'installed' | 'update' | 'refused';

export function catalogState(entry: Pick<CatalogEntry, 'refusal'>, installed: Pick<PluginPublic, 'version'> | null, update: { version: string } | null): CatalogState {
  if (installed) return update ? 'update' : 'installed';
  return entry.refusal ? 'refused' : 'available';
}

/** The sentence of a refusal, in the reader's language. */
export function refusalText(refusal: CatalogRefusal): string {
  if (refusal.code === 'incompatible' && refusal.requires) return catalogRequirementText(refusal.requires);
  return t(`pluginsPage.discover.refusal.${refusal.code}`);
}

/**
 * A catalog entry as the gallery's card draws it. No picture (the icon is a
 * remote address), no switch (`enabled: null`: the catalog does not run
 * anything), the refusal as the card's red or amber line.
 */
export function catalogCardData(
  entry: CatalogEntry,
  installed: Pick<PluginPublic, 'version'> | null,
  update: { version: string } | null,
): PluginCardData {
  const state = catalogState(entry, installed, update);
  const shipped = shippedWords(entry.id);
  return {
    id: entry.id,
    pkg: entry.id,
    label: shipped?.name ?? entry.label ?? entry.id,
    description: shipped?.description ?? entry.description,
    author: entry.publisher,
    signed: null,
    coverUrl: null,
    iconUrl: null,
    screenshots: [],
    version: installed?.version ?? entry.version,
    kinds: [],
    slots: [],
    route: null,
    declares: {},
    modifies: [],
    contains: [],
    settings: [],
    source: 'third-party',
    tier: null,
    enabled: null,
    blockedReason: state === 'refused' && entry.refusal ? refusalText(entry.refusal) : null,
    revoked: state === 'refused' && entry.refusal?.code === 'revoked',
    trust: entry.trust,
    update: update ? { version: update.version } : null,
    catalogState: state,
  };
}

/**
 * The README the site rendered, sanitised once more by the chat's sanitizer:
 * no script, no CSS, nothing that fetches on its own (an image becomes its
 * caption), and every link opens apart from the app.
 */
export function readmeHtml(html: string): string {
  return sanitizeMarkdownHtml(html, { linksApart: true });
}

/** The catalog is read from the copy this machine kept: no network, or the last refresh failed. */
export function catalogIsStale(status: Pick<MarketplaceStatus, 'online' | 'index' | 'lastRefresh'>): boolean {
  if (!status.online) return true;
  if (status.index.expired) return true;
  return status.lastRefresh !== null && status.lastRefresh.outcome !== 'updated' && status.lastRefresh.outcome !== 'unchanged';
}
