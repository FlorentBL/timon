/**
 * The catalog's images (a plugin's icon and screenshots), fetched by the daemon
 * so the browser never loads an address of the catalog.
 *
 *  - the address comes from a page the daemon read, never from a client, and
 *    must be of the catalog's origin (`MarketplaceClient.media`);
 *  - a size cap while reading, and the type taken from the bytes: a response
 *    that claims another type is refused;
 *  - kept under `<home>/marketplace/media/`, named by the hash of the address,
 *    the oldest removed past a total size. A copy answers offline and when the
 *    catalog cannot be reached.
 *
 * An SVG is served as the covers of installed plugins are (`plugins/covers.ts`):
 * sandboxed and unsniffed, inert in an `<img>` as in a tab.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sniffImageType } from '../public-image.js';
import { CatalogError, type Downloaded } from './client.js';

export const MEDIA_DIRNAME = 'media';
export const ICON_MAX_BYTES = 256 * 1024;
export const SCREENSHOT_MAX_BYTES = 4 * 1024 * 1024;
export const MEDIA_CACHE_MAX_BYTES = 64 * 1024 * 1024;
/** A copy older than this is asked for again: the image behind an address may change. */
export const MEDIA_TTL_MS = 24 * 3_600_000;
/** A refused image is not downloaded again at every render of the list. */
const REFUSAL_TTL_MS = 15 * 60_000;

const EXTENSIONS = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/x-icon': 'ico',
  'image/svg+xml': 'svg',
} as const;
export type MediaType = keyof typeof EXTENSIONS;
export type Media = { bytes: Buffer; type: MediaType };

/** Names a server may give the same format. */
const ALIASES: Readonly<Record<string, MediaType>> = Object.freeze({
  'image/jpg': 'image/jpeg',
  'image/vnd.microsoft.icon': 'image/x-icon',
});

export function mediaRev(url: string): string {
  return createHash('sha256').update(url).digest('hex').slice(0, 16);
}

/** The type of the bytes, when what the server declared does not contradict them. */
function checkedType({ body, contentType }: Downloaded): MediaType {
  const sniffed = sniffImageType(body);
  const declared = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const claimed = ALIASES[declared] ?? declared;
  if (!sniffed || (claimed && claimed !== 'application/octet-stream' && claimed !== sniffed)) {
    throw new CatalogError('invalid_response', 'the catalog served something other than the image it names');
  }
  return sniffed;
}

export type CatalogMediaDeps = {
  /** The cache folder of the marketplace, `marketplaceCacheDir(TIMON_HOME)`. */
  dir: string;
  download: (url: string, max: number) => Promise<Downloaded>;
  online: () => boolean;
  now?: () => number;
  maxCacheBytes?: number;
};

export class CatalogMediaCache {
  private readonly inFlight = new Map<string, Promise<Media>>();
  private readonly refused = new Map<string, { until: number; error: CatalogError }>();

  constructor(private readonly deps: CatalogMediaDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private folder(): string {
    return join(this.deps.dir, MEDIA_DIRNAME);
  }

  /** The copy kept of `url`, its bytes checked again: an altered file reads as none. */
  private read(key: string, max: number): (Media & { at: number; file: string }) | null {
    for (const [type, extension] of Object.entries(EXTENSIONS) as Array<[MediaType, string]>) {
      const file = join(this.folder(), `${key}.${extension}`);
      try {
        const stat = statSync(file);
        if (stat.size > max) continue;
        const bytes = readFileSync(file);
        if (sniffImageType(bytes) !== type) continue;
        return { bytes, type, at: stat.mtimeMs, file };
      } catch {
        continue;
      }
    }
    return null;
  }

  private remove(file: string): void {
    try { unlinkSync(file); } catch { /* already gone */ }
  }

  /** Never throws: a full disk costs the copy, not the answer. */
  private write(key: string, media: Media): void {
    const target = join(this.folder(), `${key}.${EXTENSIONS[media.type]}`);
    const tmp = join(this.folder(), `.${key}.${process.pid}.${Date.now()}.tmp`);
    try {
      mkdirSync(this.folder(), { recursive: true });
      for (const extension of Object.values(EXTENSIONS)) this.remove(join(this.folder(), `${key}.${extension}`));
      writeFileSync(tmp, media.bytes);
      renameSync(tmp, target);
      this.prune(target);
    } catch {
      this.remove(tmp);
    }
  }

  /** Removes the oldest copies until the folder fits, the one just written kept. */
  private prune(keep: string): void {
    const files = readdirSync(this.folder()).map((name) => {
      const file = join(this.folder(), name);
      const stat = statSync(file);
      return { file, size: stat.size, at: stat.mtimeMs };
    }).sort((a, b) => a.at - b.at);
    let total = files.reduce((sum, entry) => sum + entry.size, 0);
    const limit = this.deps.maxCacheBytes ?? MEDIA_CACHE_MAX_BYTES;
    for (const entry of files) {
      if (total <= limit) break;
      if (entry.file === keep) continue;
      this.remove(entry.file);
      total -= entry.size;
    }
  }

  /** The image at `url`, at most `max` bytes. Rejects with a `CatalogError`. */
  get(url: string, max: number): Promise<Media> {
    const key = createHash('sha256').update(url).digest('hex');
    const kept = this.read(key, max);
    if (kept && (!this.deps.online() || this.now() - kept.at < MEDIA_TTL_MS)) return Promise.resolve({ bytes: kept.bytes, type: kept.type });
    if (!this.deps.online()) return Promise.reject(new CatalogError('offline', 'the plugin catalog is off'));
    const refusal = this.refused.get(url);
    if (refusal && refusal.until > this.now()) return Promise.reject(refusal.error);
    const running = this.inFlight.get(url);
    if (running) return running;
    const request = this.deps.download(url, max).then((downloaded) => {
      const media = { bytes: downloaded.body, type: checkedType(downloaded) };
      this.refused.delete(url);
      this.write(key, media);
      return media;
    }).catch((error: unknown) => {
      const failure = error instanceof CatalogError ? error : new CatalogError('network', 'the catalog cannot be reached');
      // What the catalog took away or now serves wrong drops the copy; what merely failed keeps it.
      if (failure.code === 'network' || failure.code === 'timeout' || failure.code === 'http_status') {
        if (kept) return { bytes: kept.bytes, type: kept.type };
        throw failure;
      }
      if (kept) this.remove(kept.file);
      if (failure.code !== 'offline') this.refused.set(url, { until: this.now() + REFUSAL_TTL_MS, error: failure });
      throw failure;
    }).finally(() => { this.inFlight.delete(url); });
    this.inFlight.set(url, request);
    return request;
  }
}
