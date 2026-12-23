/**
 * The archive of a catalog version, fetched for an update (CDC F-INST-1,
 * F-UPD-2): from the URL the signed index gives and no other, size and time
 * bounded, and compared with the SHA-256 the index announces before a single
 * byte of it is read. A mismatch throws the bytes away.
 *
 * The manifest is then read from the archive in memory (nothing is written,
 * nothing runs) so an update can be judged — its consent surface, its id, its
 * npm name — before it is staged on the existing install path.
 */
import { createHash } from 'node:crypto';
import type { IndexVersion } from './contract.js';
import { readManifest, type PluginManifest } from '../manifest.js';
import { DEFAULT_TAR_LIMITS, readTarGz, TarError } from '../tar-reader.js';
import type { FetchLike } from './client.js';
import { CATALOG_USER_AGENT } from './client.js';

/** The gallery's upload cap: an archive the install path would refuse is not downloaded further. */
export const MAX_ARCHIVE_BYTES = DEFAULT_TAR_LIMITS.maxArchiveBytes;
export const ARCHIVE_TIMEOUT_MS = 120_000;
const MAX_REDIRECTS = 3;

export type ArchiveErrorCode =
  | 'offline'
  | 'network'
  | 'timeout'
  | 'redirect'
  | 'http_status'
  | 'too_large'
  | 'size_mismatch'
  | 'sha_mismatch'
  | 'not_a_package'
  | 'wrong_package';

/** The message never quotes the URL: a CDN's carries a signed query string. */
export class ArchiveError extends Error {
  /** The `error` code of a catalog refusal (401, 403, 503), when its body named one. */
  constructor(readonly code: ArchiveErrorCode, message: string, readonly refusal?: { status: number; code: string }) {
    super(message);
    this.name = 'ArchiveError';
  }
}

export type ArchiveFetchOptions = {
  /** False: Timon is offline or the catalog module is off; nothing is requested. */
  allowed: () => boolean;
  fetch?: FetchLike;
  timeoutMs?: number;
  /**
   * `Authorization` of the FIRST request only, the one to `entry.url`. A
   * redirect leads to storage, or anywhere else: it is followed without it.
   */
  authorization?: string;
};

const REFUSAL_STATUSES = new Set([401, 403, 503]);
const REFUSAL_BODY_BYTES = 4096;

/** The `{ error }` a catalog answers a refused download with; nothing else of the body is kept. */
async function readRefusal(res: Response): Promise<{ status: number; code: string } | undefined> {
  if (!REFUSAL_STATUSES.has(res.status)) return undefined;
  try {
    const body: unknown = JSON.parse((await readBounded(res, REFUSAL_BODY_BYTES)).toString('utf8'));
    const code = (body as { error?: unknown } | null)?.error;
    return typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? { status: res.status, code } : undefined;
  } catch {
    return undefined;
  }
}

function acceptedTarget(url: URL): boolean {
  if (url.username || url.password || url.hostname === '') return false;
  if (url.protocol === 'https:') return true;
  // A catalog run locally for its development serves its archives over the loopback.
  return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]');
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

async function readBounded(res: Response, max: number): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => undefined);
    throw new ArchiveError('too_large', 'the archive is larger than announced');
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
      throw new ArchiveError('too_large', 'the archive is larger than announced');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Downloads `entry.url` and returns its bytes once their size and SHA-256 match the signed index. */
export async function fetchCatalogArchive(entry: Pick<IndexVersion, 'url' | 'size' | 'sha256'>, options: ArchiveFetchOptions): Promise<Buffer> {
  if (!options.allowed()) throw new ArchiveError('offline', 'the plugin catalog is off');
  if (entry.size > MAX_ARCHIVE_BYTES) throw new ArchiveError('too_large', 'the archive is larger than the allowed size');
  const fetchImpl = options.fetch ?? fetch;
  const signal = AbortSignal.timeout(options.timeoutMs ?? ARCHIVE_TIMEOUT_MS);
  let target: URL;
  try {
    target = new URL(entry.url);
  } catch {
    throw new ArchiveError('network', 'the archive address is invalid');
  }
  if (!acceptedTarget(target)) throw new ArchiveError('redirect', 'the archive address is not https');
  let bytes: Buffer | null = null;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS && bytes === null; hop += 1) {
      const res = await fetchImpl(target.href, {
        method: 'GET',
        headers: {
          'user-agent': CATALOG_USER_AGENT,
          accept: 'application/octet-stream',
          ...(hop === 0 && options.authorization ? { authorization: options.authorization } : {}),
        },
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'manual',
        signal,
      });
      if (isRedirect(res.status)) {
        await res.body?.cancel().catch(() => undefined);
        let next: URL;
        try {
          next = new URL(res.headers.get('location') ?? '', target);
        } catch {
          throw new ArchiveError('redirect', 'the archive redirected to an invalid address');
        }
        if (!acceptedTarget(next)) throw new ArchiveError('redirect', 'the archive redirected off https');
        target = next;
        continue;
      }
      if (!res.ok) {
        const refusal = await readRefusal(res);
        await res.body?.cancel().catch(() => undefined);
        throw new ArchiveError('http_status', `the archive request answered HTTP ${res.status}`, refusal);
      }
      bytes = await readBounded(res, entry.size);
    }
  } catch (error) {
    if (error instanceof ArchiveError) throw error;
    if (signal.aborted) throw new ArchiveError('timeout', 'the archive did not download in time');
    throw new ArchiveError('network', 'the archive cannot be downloaded');
  }
  if (bytes === null) throw new ArchiveError('redirect', 'the archive redirected too many times');
  if (bytes.length !== entry.size) throw new ArchiveError('size_mismatch', 'the archive does not have the size the catalog announced');
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== entry.sha256) throw new ArchiveError('sha_mismatch', 'the archive does not match the checksum the catalog signed');
  return bytes;
}

export type ArchivePackage = { pkg: string; version: string; manifest: PluginManifest };

/**
 * The npm name, version and manifest of a `.tgz`, read in memory. The
 * expected id and version are the index's: an archive that claims another
 * plugin, or another version, is not the one the catalog signed.
 */
export function readArchivePackage(archive: Buffer, expected: { id: string; version: string }): ArchivePackage {
  let json: unknown;
  try {
    const entry = readTarGz(archive).find((file) => file.type === 'file' && file.path === 'package.json');
    if (!entry) throw new ArchiveError('not_a_package', 'the archive holds no package.json');
    json = JSON.parse(entry.data.toString('utf8')) as unknown;
  } catch (error) {
    if (error instanceof ArchiveError) throw error;
    if (error instanceof TarError) throw new ArchiveError('not_a_package', `the archive cannot be read: ${error.message}`);
    throw new ArchiveError('not_a_package', 'the package.json of the archive is not JSON');
  }
  const record = (typeof json === 'object' && json !== null ? json : {}) as { name?: unknown; version?: unknown };
  const parsed = readManifest(json);
  if (!parsed.ok || typeof record.name !== 'string' || typeof record.version !== 'string') {
    throw new ArchiveError('not_a_package', 'the archive is not a valid plugin package');
  }
  if (parsed.manifest.id !== expected.id || record.version !== expected.version) {
    throw new ArchiveError('wrong_package', 'the archive is not the version the catalog announced');
  }
  return { pkg: record.name, version: record.version, manifest: parsed.manifest };
}
