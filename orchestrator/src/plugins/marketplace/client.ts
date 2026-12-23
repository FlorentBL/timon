/**
 * HTTP client of the plugin catalog's public API (`docs/MARKETPLACE-CDC.md`
 * §5.10; the site's PRD-MARKETPLACE §2): the two signed documents, a plugin's
 * page, its versions, its README, a publisher's page.
 *
 * Every response is network input: a size cap enforced while reading, a
 * deadline over the whole request (redirects included), a zod schema before a
 * byte reaches a caller. The signed documents come back as raw text, never
 * parsed here: `envelope.ts` verifies them, and the store caches them
 * verbatim. The pages are not signed (the site serves them as they are): what
 * an install relies on (hash, size, permissions, signing key) is read from
 * the signed index, never from a page.
 *
 * Nothing about the person or the install leaves with a request of this
 * client: no cookie, no token, no licence, a generic User-Agent. The one
 * exception is not made here: a Pro archive is asked for with the licence
 * token (`pro-download.ts`). The only query parameter is a
 * version number (`readme?v=`). Redirects are followed by hand: each target
 * must pass the same address rule as the catalog itself before it is
 * requested, and a hop's body is never read.
 *
 * `allowed()` is the last guard: when it answers false, the client throws
 * before any request, whatever its caller forgot.
 */
import { z } from 'zod';
import { CHANNELS, PLUGIN_ACCESS, TRUST_LEVELS, isMarketplaceVersion, type MarketplaceDocumentKind } from './contract.js';
import { MAX_DOCUMENT_BYTES } from './envelope.js';

export const CATALOG_USER_AGENT = 'Timon-Catalog';
export const CATALOG_TIMEOUT_MS = 20_000;
/** An archive is up to 25 MB: room for a slow line, not for a server that drips forever. */
export const ARCHIVE_TIMEOUT_MS = 120_000;
const MAX_REDIRECTS = 3;
/** A plugin's page, its versions or a publisher's page. */
export const MAX_PAGE_BYTES = 1024 * 1024;
/** A README already sanitised by the site, images hosted there. */
export const MAX_README_BYTES = 2 * 1024 * 1024;
/** Screenshots of a plugin kept from its page. */
export const MAX_SCREENSHOTS = 8;
const MEDIA_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml';

export const DOCUMENT_PATHS: { [K in MarketplaceDocumentKind]: string } = {
  'catalog-index': '/api/v1/catalog/index.json',
  revocations: '/api/v1/catalog/revocations.json',
};

const PLUGIN_ID = /^[a-z0-9-]{3,40}$/;
const PUBLISHER_HANDLE = /^[a-z0-9-]{3,39}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const ONE_LINE = /^[^\u0000-\u001f\u007f]*$/;

export function isPluginId(value: string): boolean {
  return PLUGIN_ID.test(value);
}

export function isPublisherHandle(value: string): boolean {
  return PUBLISHER_HANDLE.test(value);
}

export type CatalogErrorCode =
  | 'offline'
  | 'bad_address'
  | 'network'
  | 'timeout'
  | 'redirect'
  | 'not_found'
  | 'http_status'
  | 'too_large'
  | 'invalid_response';

/** A refusal or a failure. The message never quotes a URL (a CDN's carries a signed query) nor a body. */
export class CatalogError extends Error {
  constructor(readonly code: CatalogErrorCode, message: string, readonly status?: number) {
    super(message);
    this.name = 'CatalogError';
  }
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === '[::1]' || hostname === 'localhost';
}

/**
 * An address the client may request: https without credentials, or plain
 * http towards the loopback (a catalog run locally for its development).
 */
function acceptedTarget(url: URL): boolean {
  if (url.username || url.password || url.hostname === '') return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && isLoopbackHost(url.hostname);
}

/**
 * The catalog origin from its setting: `https://host[:port][/prefix]`, no
 * query, no fragment, no trailing slash. `null` for anything else, so a
 * malformed setting turns the catalog off rather than reaching a guess.
 */
export function catalogBaseUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (!acceptedTarget(url) || url.search || url.hash) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

/**
 * `link` when it is an address of the catalog at `base` (same scheme, host and
 * port, no credentials), else `null`: the one rule for what a page may have
 * the daemon fetch.
 */
export function catalogMediaUrl(base: string | null, link: string | null): string | null {
  if (!base || !link) return null;
  try {
    const url = new URL(link);
    return acceptedTarget(url) && url.origin === new URL(base).origin ? url.href : null;
  } catch {
    return null;
  }
}

export type Downloaded = { body: Buffer; contentType: string | null };

// ---------------------------------------------------------------------------
// Pages. The site's reader rule applies: unknown fields are dropped (`z.object`
// strips them), so a field added on the site never breaks an older daemon.
// ---------------------------------------------------------------------------

const PluginId = z.string().regex(PLUGIN_ID, 'is not a plugin id');
const Handle = z.string().regex(PUBLISHER_HANDLE, 'is not a publisher handle');
const Version = z.string().max(64).refine(isMarketplaceVersion, 'must be x.y.z or x.y.z-beta.N');
const IsoDate = z.string().regex(ISO_DATE, 'must be an ISO 8601 UTC date');
const Line = (max: number) => z.string().max(max).regex(ONE_LINE, 'must be one line of plain text');
const Count = z.number().int().nonnegative();

/**
 * A link the interface may render: https without credentials. Anything else
 * (`javascript:`, `http:`, garbage) reads as no link rather than refusing the
 * whole page: an author's odd homepage must not hide their plugin.
 */
const Link = z.string().max(2048).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}).nullable().optional().catch(null).transform((value) => value ?? null);

const Words = (max: number, length: number) => z.array(Line(length)).max(max).default([]);

// The length limits are at least the producer's (the site's `PluginCardSchema`):
// a shorter one here refuses the whole page of a plugin the site accepted.
export const PluginPageSchema = z.object({
  id: PluginId,
  publisher: z.object({
    handle: Handle,
    displayName: Line(100),
    verified: z.boolean().default(false),
  }),
  trust: z.enum(TRUST_LEVELS),
  label: Line(100),
  description: z.string().max(2000).nullable().default('').transform((value) => value ?? ''),
  icon: Link,
  /** Not in the site's contract yet: read when it comes. A bad link is left out, never a refused page. */
  screenshots: z.array(Link).default([]).catch([])
    .transform((links) => links.filter((link): link is string => link !== null).slice(0, MAX_SCREENSHOTS)),
  /** The banner of the page and its colours, as a manifest declares them. Not in the site's contract yet either. */
  cover: Link,
  palette: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).min(2).max(4).optional().catch(undefined),
  categories: Words(20, 40),
  keywords: Words(30, 40),
  homepage: Link,
  repository: Link,
  support: Link,
  license: Line(100).nullable().default(null),
  latest: z.object({ stable: Version.nullable(), beta: Version.nullable() }),
  permissions: z.array(z.string().min(1).max(128)).max(64).default([]),
  installs: Count.nullable().default(null),
  /** For the page's badge only: what an install relies on is the signed index's own `access`. */
  access: z.enum(PLUGIN_ACCESS).optional().catch(undefined),
});
export type PluginPage = z.infer<typeof PluginPageSchema>;

const Yanked = z.union([
  z.object({ at: IsoDate, reason: Line(280) }),
  z.boolean().transform((yanked) => (yanked ? { at: null, reason: null } : null)),
  z.null(),
]).default(null);

export const PluginVersionsPageSchema = z.object({
  versions: z.array(z.object({
    version: Version,
    channel: z.enum(CHANNELS),
    publishedAt: IsoDate,
    apiVersion: z.number().int().positive(),
    engines: z.object({ node: z.string().min(1).max(64) }).partial().default({}),
    permissions: z.array(z.string().min(1).max(128)).max(64).default([]),
    size: z.number().int().positive(),
    yanked: Yanked,
    releaseNotes: z.string().max(20_000).nullable().default(null),
  })).max(500),
});
export type PluginVersionsPage = z.infer<typeof PluginVersionsPageSchema>;

export const ReadmePageSchema = z.object({
  version: Version,
  /** Sanitised by the site; the interface sanitises it again before rendering. */
  html: z.string().max(MAX_README_BYTES),
});
export type ReadmePage = z.infer<typeof ReadmePageSchema>;

export const PublisherPageSchema = z.object({
  handle: Handle,
  displayName: Line(100),
  kind: Line(32).nullable().default(null),
  bio: z.string().max(2000).nullable().default(null),
  website: Link,
  verified: z.boolean().default(false),
  plugins: z.array(PluginId).max(1000).default([]),
  installs: Count.nullable().default(null),
});
export type PublisherPage = z.infer<typeof PublisherPageSchema>;

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type MarketplaceClientDeps = {
  /** The `TIMON_MARKETPLACE_URL` setting, read at every request. */
  baseUrl: () => string;
  /** False: the module is off or Timon is offline; nothing is requested. */
  allowed: () => boolean;
  fetch?: FetchLike;
  timeoutMs?: number;
  /** Deadline of an archive download, redirects included. */
  archiveTimeoutMs?: number;
};

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function readCapped(res: Response, max: number): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => undefined);
    throw new CatalogError('too_large', `response larger than ${max} bytes`);
  }
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new CatalogError('too_large', `response larger than ${max} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

function describeIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'is invalid';
  const where = issue.path.map(String).join('.');
  return where ? `${where} ${issue.message}` : issue.message;
}

export class MarketplaceClient {
  constructor(private readonly deps: MarketplaceClientDeps) {}

  /** The origin requests go to, or `null` when the setting is not a usable address. */
  origin(): string | null {
    return catalogBaseUrl(this.deps.baseUrl());
  }

  /**
   * GET `path` under the catalog origin, body capped at `max`. A 404 is
   * `not_found`; any other non-2xx is `http_status`.
   */
  private async get(path: string, max: number): Promise<string> {
    if (!this.deps.allowed()) throw new CatalogError('offline', 'the plugin catalog is off');
    const base = this.origin();
    if (!base) throw new CatalogError('bad_address', 'TIMON_MARKETPLACE_URL is not an https address');
    const { body } = await this.request(`${base}${path}`, max, 'application/json', this.deps.timeoutMs ?? CATALOG_TIMEOUT_MS);
    return body.toString('utf8');
  }

  /**
   * An image a catalog page names, from the catalog's own origin only: the
   * address and every redirect. A page is not signed, so it may not make the
   * daemon request anything else. The bytes are the caller's to check.
   */
  async media(url: string, max: number): Promise<Downloaded> {
    if (!this.deps.allowed()) throw new CatalogError('offline', 'the plugin catalog is off');
    const base = this.origin();
    if (!base) throw new CatalogError('bad_address', 'TIMON_MARKETPLACE_URL is not an https address');
    const sameOrigin = (target: URL): boolean => catalogMediaUrl(base, target.href) !== null;
    if (catalogMediaUrl(base, url) === null) throw new CatalogError('bad_address', 'the image is not served by the catalog');
    return this.request(url, max, MEDIA_ACCEPT, this.deps.timeoutMs ?? CATALOG_TIMEOUT_MS, sameOrigin);
  }

  /**
   * The bytes of a distributed archive, at the address the SIGNED index gives
   * for that version and nowhere else: the caller passes an `IndexVersion`'s
   * `url`, never an address a person or a page supplied. `max` is the size the
   * index announces: one byte more is refused while reading, so a server that
   * streams forever costs at most that. The digest is the caller's to check.
   */
  async archive(url: string, max: number): Promise<Buffer> {
    if (!this.deps.allowed()) throw new CatalogError('offline', 'the plugin catalog is off');
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      throw new CatalogError('bad_address', 'the archive address is not an https address');
    }
    if (!acceptedTarget(target)) throw new CatalogError('bad_address', 'the archive address is not an https address');
    const { body } = await this.request(target.href, max, 'application/octet-stream', this.deps.archiveTimeoutMs ?? ARCHIVE_TIMEOUT_MS);
    return body;
  }

  /**
   * GET `target`, body capped at `max`, redirects followed by hand: each one
   * must pass `admits`, the address rule unless a caller narrows it. A 404 is
   * `not_found`; any other non-2xx is `http_status`.
   */
  private async request(
    start: string, max: number, accept: string, timeoutMs: number, admits: (target: URL) => boolean = acceptedTarget,
  ): Promise<Downloaded> {
    const fetchImpl = this.deps.fetch ?? fetch;
    const signal = AbortSignal.timeout(timeoutMs);
    let target = start;
    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        const res = await fetchImpl(target, {
          method: 'GET',
          headers: { 'user-agent': CATALOG_USER_AGENT, accept },
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'manual',
          signal,
        });
        if (isRedirect(res.status)) {
          await res.body?.cancel().catch(() => undefined);
          const location = res.headers.get('location');
          let next: URL;
          try {
            next = new URL(location ?? '', target);
          } catch {
            throw new CatalogError('redirect', 'the catalog redirected to an invalid address');
          }
          if (!location || !admits(next)) throw new CatalogError('redirect', 'the catalog redirected to an address it may not use');
          target = next.href;
          continue;
        }
        if (res.status === 404) {
          await res.body?.cancel().catch(() => undefined);
          throw new CatalogError('not_found', 'not in the catalog', 404);
        }
        if (!res.ok) {
          await res.body?.cancel().catch(() => undefined);
          throw new CatalogError('http_status', `the catalog answered HTTP ${res.status}`, res.status);
        }
        return { body: await readCapped(res, max), contentType: res.headers.get('content-type') };
      }
      throw new CatalogError('redirect', 'the catalog redirected too many times');
    } catch (error) {
      if (error instanceof CatalogError) throw error;
      if (signal.aborted) throw new CatalogError('timeout', 'the catalog did not answer in time');
      throw new CatalogError('network', 'the catalog cannot be reached');
    }
  }

  private async page<T>(path: string, schema: z.ZodType<T>, max = MAX_PAGE_BYTES): Promise<T> {
    const body = await this.get(path, max);
    let json: unknown;
    try {
      json = JSON.parse(body) as unknown;
    } catch {
      throw new CatalogError('invalid_response', 'the catalog answered something other than JSON');
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new CatalogError('invalid_response', `the catalog answer ${describeIssue(parsed.error)}`);
    return parsed.data;
  }

  /** The signed envelope as served: verified by the caller (`MarketplaceDocumentStore.accept`). */
  document(kind: MarketplaceDocumentKind): Promise<string> {
    return this.get(DOCUMENT_PATHS[kind], MAX_DOCUMENT_BYTES);
  }

  async plugin(id: string): Promise<PluginPage> {
    if (!isPluginId(id)) throw new CatalogError('not_found', 'not a plugin id', 404);
    const page = await this.page(`/api/v1/plugins/${id}`, PluginPageSchema);
    // A page for another id is a confused or hostile server, never a page to show.
    if (page.id !== id) throw new CatalogError('invalid_response', 'the catalog answered for another plugin');
    return page;
  }

  versions(id: string): Promise<PluginVersionsPage> {
    if (!isPluginId(id)) return Promise.reject(new CatalogError('not_found', 'not a plugin id', 404));
    return this.page(`/api/v1/plugins/${id}/versions`, PluginVersionsPageSchema);
  }

  /** `version` absent: the latest stable, as the site decides. */
  async readme(id: string, version?: string): Promise<ReadmePage> {
    if (!isPluginId(id)) throw new CatalogError('not_found', 'not a plugin id', 404);
    if (version !== undefined && !isMarketplaceVersion(version)) throw new CatalogError('not_found', 'not a version', 404);
    const query = version === undefined ? '' : `?v=${encodeURIComponent(version)}`;
    const page = await this.page(`/api/v1/plugins/${id}/readme${query}`, ReadmePageSchema, MAX_README_BYTES + 64 * 1024);
    if (version !== undefined && page.version !== version) throw new CatalogError('invalid_response', 'the catalog answered for another version');
    return page;
  }

  async publisher(handle: string): Promise<PublisherPage> {
    if (!isPublisherHandle(handle)) throw new CatalogError('not_found', 'not a publisher handle', 404);
    const page = await this.page(`/api/v1/publishers/${handle}`, PublisherPageSchema);
    if (page.handle !== handle) throw new CatalogError('invalid_response', 'the catalog answered for another publisher');
    return page;
  }
}
