/**
 * Installing a plugin from the catalog (`docs/MARKETPLACE-CDC.md` §6.3,
 * F-INST-1 to F-INST-4): the download, and the checks that make the archive
 * the one the signed index names. Then the SAME path as any archive: staged by
 * `PluginInstallSources` (read, never run), shown on the consent sheet, and
 * installed by `installStaged` → `addPlugin` (`npm --ignore-scripts`, the
 * signature checked again on the installed files). There is no second way in:
 * this module only turns a catalog id into the bytes an upload would carry,
 * proven to be the right ones.
 *
 * What is checked, in order, before a byte is staged:
 *  1. the id is in the index held (verified, signed, not replayed);
 *  2. the version is offered: not yanked, not revoked, and loadable here
 *     (`apiVersion` at most this daemon's, `engines.node` met by its Node);
 *  3. the archive comes from the address the index gives for that version,
 *     never from one a caller supplies, with the index's size as its cap and a
 *     deadline over the whole download;
 *  4. its SHA-256 is the one the index signed. Otherwise it is dropped: it was
 *     only ever in memory.
 * After staging, against the same index entry:
 *  5. the package's id and version, its `SIGNATURE` (content hash and signing
 *     key), and its permissions (no more than the index announced);
 *  6. the revocation list once more, now that the publisher key is known.
 * Any mismatch discards the staged copy.
 *
 * A bundle's `contains` (F-INST-4): a child the archive does not carry itself
 * is resolved from the catalog, staged through the same steps, and handed back
 * with the bundle so the sheet asks once for the whole group. Each child is
 * then confirmed with its own token, through the same confirmation route.
 */
import { createHash } from 'node:crypto';
import { SENSITIVE_PLUGIN_PERMISSIONS } from '../manifest.js';
import { nodeRangeSatisfied } from '../node-engine.js';
import { PluginSourceError, type PluginInstallSources, type PluginPreview } from '../install-sources.js';
import { ArchiveError } from './archive.js';
import { CatalogError } from './client.js';
import type { CatalogIndexPayload, IndexPlugin, IndexVersion, MarketplaceChannel } from './contract.js';
import { ProDownloadError, type ProRefusalCode } from './pro-download.js';
import { subjectOfIndexVersion, type RevocationSubject, type RevocationVerdict } from './revocation.js';

/** Children of one bundle resolved from the catalog: each is a download. */
export const MAX_CATALOG_CHILDREN = 16;

export type CatalogInstallErrorCode =
  | 'catalog-off'
  | 'catalog-empty'
  | 'not-in-catalog'
  | 'version-not-found'
  | 'yanked'
  | 'revoked'
  | 'incompatible'
  | 'too-large'
  | 'download-failed'
  | 'size-mismatch'
  | 'sha256-mismatch'
  | 'catalog-mismatch'
  /** A Pro plugin the licence does not (or not yet) open: the codes of the site, plus `license_unreachable`. */
  | ProRefusalCode;

/**
 * Why a catalog install stops. The message names versions and ids, never an
 * address. A licence refusal is a 403, never a 401: a 401 says the session
 * ended, and the app signs the person out on it.
 */
export class CatalogInstallError extends Error {
  constructor(
    readonly status: 403 | 404 | 409 | 413 | 422 | 502 | 503,
    readonly code: CatalogInstallErrorCode,
    message: string,
    /** For the interface's own sentence: what the version requires. */
    readonly requires: OfferRequirement | null = null,
  ) {
    super(message);
    this.name = 'CatalogInstallError';
  }
}

/** What an incompatible version needs that this daemon lacks. */
export type OfferRequirement =
  | { kind: 'api'; apiVersion: number; daemonApiVersion: number; timonVersion: string }
  | { kind: 'node'; range: string; node: string };

/** Why a version is not offered. `null` from `catalogOffer`: it is. */
export type OfferRefusal = {
  code: 'yanked' | 'revoked' | 'incompatible';
  message: string;
  requires: OfferRequirement | null;
};

export type OfferContext = {
  /** `PLUGIN_API_VERSION`. */
  apiVersion: number;
  /** The release, to say "requires a Timon newer than x.y.z". */
  timonVersion: string;
  /** The Node the daemon runs plugins on. */
  node: string;
  revocations: { isRevoked(subject: RevocationSubject): RevocationVerdict };
};

/**
 * Whether this version may be offered here, and why not. The same answer for
 * the catalog's list and for an install, so the gallery never shows an Install
 * button the daemon then refuses.
 */
export function catalogOffer(pluginId: string, entry: IndexVersion, ctx: OfferContext): OfferRefusal | null {
  const verdict = ctx.revocations.isRevoked(subjectOfIndexVersion(pluginId, entry));
  if (verdict.revoked) return { code: 'revoked', message: `${pluginId}@${entry.version} was revoked by the plugin catalog: ${verdict.message}`, requires: null };
  if (entry.yanked) return { code: 'yanked', message: `${pluginId}@${entry.version} was withdrawn by its publisher: ${entry.yanked.reason}`, requires: null };
  if (entry.apiVersion > ctx.apiVersion) {
    return {
      code: 'incompatible',
      message: `${pluginId}@${entry.version} requires a Timon newer than ${ctx.timonVersion} (plugin API ${entry.apiVersion}; this Timon implements ${ctx.apiVersion})`,
      requires: { kind: 'api', apiVersion: entry.apiVersion, daemonApiVersion: ctx.apiVersion, timonVersion: ctx.timonVersion },
    };
  }
  // An unreadable range is left to the loader, as for any package (`nodeEngineProblem`).
  if (nodeRangeSatisfied(entry.engines.node, ctx.node) === false) {
    return {
      code: 'incompatible',
      message: `${pluginId}@${entry.version} requires Node ${entry.engines.node}, but this Timon runs plugins on Node ${ctx.node}`,
      requires: { kind: 'node', range: entry.engines.node, node: ctx.node },
    };
  }
  return null;
}

/**
 * The version an install takes: the one asked for, or the newest on the
 * channel (`beta` falls back to stable when no beta is newer). `null` when
 * the index names none.
 */
export function pickVersion(plugin: IndexPlugin, opts: { version?: string; channel?: MarketplaceChannel }): IndexVersion | null {
  const wanted = opts.version
    ?? (opts.channel === 'beta' ? plugin.latest.beta ?? plugin.latest.stable : plugin.latest.stable);
  if (!wanted) return null;
  return plugin.versions.find((entry) => entry.version === wanted) ?? null;
}

/** What the sheet adds for a package from the catalog. Read from the SIGNED index, never from a page. */
export type CatalogFacts = {
  id: string;
  version: string;
  channel: MarketplaceChannel;
  publisher: string;
  trust: IndexPlugin['trust'];
  permissions: string[];
  /** The permissions the daemon reads twice (`SENSITIVE_PLUGIN_PERMISSIONS`). */
  sensitive: string[];
  size: number;
  publishedAt: string;
  /** Every check this package passed on this machine, in the order they ran. */
  checks: CatalogCheck[];
};

export type CatalogCheck =
  /** The index that names the archive verified under a catalog key, not replayed. */
  | { check: 'index-signed' }
  /** The downloaded bytes have the SHA-256 the index signed. */
  | { check: 'archive-digest'; sha256: string }
  /** `SIGNATURE` verifies under the catalog's key, and its content hash is the one the index signed. */
  | { check: 'package-signature'; keyId: string }
  /** The publisher signed the upload with their own key, which the catalog kept. */
  | { check: 'publisher-signature'; keyId: string }
  /** Neither the version, the archive, the content nor a key is on the revocation list. */
  | { check: 'not-revoked' }
  /** Plugin API and `engines.node` met by this daemon. */
  | { check: 'compatible'; apiVersion: number; node: string }
  /** Whether a person read the code: `official` and `verified` yes, `community` automated checks only. */
  | { check: 'review'; reviewed: boolean };

export type CatalogStaged = { preview: PluginPreview; catalog: CatalogFacts };

/**
 * A child of a bundle, as the group sheet lists it:
 *  - `staged`: resolved from the catalog, checked, staged with its own token;
 *  - `refused`: the catalog names it but it cannot be offered (revoked, incompatible…);
 *  - `absent`: the catalog does not list it. The bundle reports it unresolved, as today.
 */
export type CatalogChild =
  | ({ id: string; state: 'staged' } & CatalogStaged)
  | { id: string; state: 'refused'; code: CatalogInstallErrorCode; message: string; requires: OfferRequirement | null }
  | { id: string; state: 'absent' };

export type CatalogStageResult = CatalogStaged & { children: CatalogChild[] };

export type CatalogInstallerDeps = {
  /** The verified index held, or `null` when none ever was. */
  index: () => CatalogIndexPayload | null;
  revocations: OfferContext['revocations'];
  /** `MarketplaceClient.archive`: the bytes at `url`, `max` at most. */
  download: (url: string, max: number) => Promise<Buffer>;
  /** The archive of a Pro version (`fetchProArchive`); absent, no Pro plugin is downloaded. */
  downloadPro?: (entry: IndexVersion) => Promise<Buffer>;
  /** The module's switch and `TIMON_OFFLINE`, read at every call. */
  online: () => boolean;
  apiVersion: number;
  timonVersion: string;
  /** The Node plugins run on; read at every call (`currentNodeRuntime().node`). */
  node: () => string;
  /** The largest archive staging accepts (`PLUGIN_UPLOAD_MAX_BYTES`). */
  maxArchiveBytes: number;
};

export type StageOptions = { version?: string; channel?: MarketplaceChannel };

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export class CatalogInstaller {
  constructor(private readonly deps: CatalogInstallerDeps) {}

  private context(): OfferContext {
    return { apiVersion: this.deps.apiVersion, timonVersion: this.deps.timonVersion, node: this.deps.node(), revocations: this.deps.revocations };
  }

  /** The same refusal as an install would give, for the catalog's list. */
  offer(pluginId: string, entry: IndexVersion): OfferRefusal | null {
    return catalogOffer(pluginId, entry, this.context());
  }

  /**
   * Downloads, checks and stages `id` (and the children a bundle does not
   * carry). Nothing is installed: the caller shows the sheet, and the person's
   * click goes through the gallery's confirmation route with each token.
   */
  async stage(id: string, opts: StageOptions, sources: PluginInstallSources): Promise<CatalogStageResult> {
    const index = this.indexOrThrow();
    const root = await this.stageOne(index, id, opts, sources);
    const children: CatalogChild[] = [];
    try {
      if (root.preview.kind.includes('bundle')) {
        let downloads = 0;
        for (const child of root.preview.children) {
          // The archive carries it, or it is installed already: the existing path handles it.
          if (child.state !== 'unresolved' && child.state !== 'unreadable') continue;
          if (!index.plugins.some((plugin) => plugin.id === child.id)) {
            children.push({ id: child.id, state: 'absent' });
            continue;
          }
          if (++downloads > MAX_CATALOG_CHILDREN) {
            children.push({ id: child.id, state: 'refused', code: 'too-large', message: `a bundle resolves at most ${MAX_CATALOG_CHILDREN} plugins from the catalog`, requires: null });
            continue;
          }
          try {
            // A child follows the bundle's channel, never a version the caller names.
            children.push({ id: child.id, state: 'staged', ...await this.stageOne(index, child.id, { channel: opts.channel }, sources) });
          } catch (error) {
            if (!(error instanceof CatalogInstallError)) throw error;
            children.push({ id: child.id, state: 'refused', code: error.code, message: error.message, requires: error.requires });
          }
        }
      }
    } catch (error) {
      sources.discard(root.preview.token);
      for (const child of children) if (child.state === 'staged') sources.discard(child.preview.token);
      throw error;
    }
    return { ...root, children };
  }

  private indexOrThrow(): CatalogIndexPayload {
    if (!this.deps.online()) throw new CatalogInstallError(503, 'catalog-off', 'the plugin catalog is off');
    const index = this.deps.index();
    if (!index) throw new CatalogInstallError(503, 'catalog-empty', 'no verified catalog index is held yet');
    return index;
  }

  private async stageOne(index: CatalogIndexPayload, id: string, opts: StageOptions, sources: PluginInstallSources): Promise<CatalogStaged> {
    const plugin = index.plugins.find((candidate) => candidate.id === id);
    if (!plugin) throw new CatalogInstallError(404, 'not-in-catalog', 'this plugin is not in the catalog');
    const entry = pickVersion(plugin, opts);
    if (!entry) throw new CatalogInstallError(404, 'version-not-found', `the catalog offers no such version of ${id}`);
    const ctx = this.context();
    const refusal = catalogOffer(plugin.id, entry, ctx);
    if (refusal) throw new CatalogInstallError(422, refusal.code, refusal.message, refusal.requires);
    if (entry.size > this.deps.maxArchiveBytes) throw new CatalogInstallError(413, 'too-large', `${id}@${entry.version} is larger than an archive Timon installs`);

    const bytes = plugin.access === 'pro' ? await this.downloadPro(entry) : await this.download(entry);
    if (bytes.length !== entry.size) throw new CatalogInstallError(422, 'size-mismatch', `the archive of ${id}@${entry.version} is not the size the catalog announced`);
    const digest = sha256(bytes);
    // The bytes were only in memory: refused here, nothing of them remains.
    if (digest !== entry.sha256) throw new CatalogInstallError(422, 'sha256-mismatch', `the archive of ${id}@${entry.version} is not the one the catalog signed`);

    let preview: PluginPreview;
    try {
      preview = sources.stageCatalog(bytes);
    } catch (error) {
      // A signed digest over an archive the readers refuse: the catalog served a broken package.
      if (error instanceof PluginSourceError) throw new CatalogInstallError(422, 'catalog-mismatch', `the archive of ${id}@${entry.version} cannot be read: ${error.message}`);
      throw error;
    }
    try {
      const signature = sources.stagedSignature(preview.token);
      const mismatch = this.mismatch(plugin, entry, preview, signature);
      if (mismatch) throw new CatalogInstallError(422, 'catalog-mismatch', `${id}@${entry.version} is not what the catalog signed: ${mismatch}`);
      const verdict = this.deps.revocations.isRevoked({
        ...subjectOfIndexVersion(plugin.id, entry),
        archiveSha256: digest,
        ...(signature?.publisherKeyId ? { publisherKeyId: signature.publisherKeyId } : {}),
      });
      if (verdict.revoked) throw new CatalogInstallError(422, 'revoked', `${id}@${entry.version} was revoked by the plugin catalog: ${verdict.message}`);
      const checks: CatalogCheck[] = [
        { check: 'index-signed' },
        { check: 'archive-digest', sha256: digest },
        { check: 'package-signature', keyId: entry.signatureKeyId },
        ...(signature?.publisherKeyId ? [{ check: 'publisher-signature' as const, keyId: signature.publisherKeyId }] : []),
        { check: 'not-revoked' },
        { check: 'compatible', apiVersion: entry.apiVersion, node: ctx.node },
        { check: 'review', reviewed: plugin.trust !== 'community' },
      ];
      const known = new Set<string>(SENSITIVE_PLUGIN_PERMISSIONS);
      const sensitive = entry.permissions.filter((permission) => known.has(permission));
      // `community` is signed by the catalog after automated checks only: a
      // sensitive permission it asks for must be accepted in so many words.
      if (plugin.trust === 'community') sources.requireUnreviewedAcknowledgement(preview.token, sensitive);
      return {
        preview,
        catalog: {
          id: plugin.id,
          version: entry.version,
          channel: entry.channel,
          publisher: plugin.publisher,
          trust: plugin.trust,
          permissions: [...entry.permissions],
          sensitive,
          size: entry.size,
          publishedAt: entry.publishedAt,
          checks,
        },
      };
    } catch (error) {
      sources.discard(preview.token);
      throw error;
    }
  }

  private async download(entry: IndexVersion): Promise<Buffer> {
    try {
      return await this.deps.download(entry.url, entry.size);
    } catch (error) {
      if (error instanceof CatalogError) {
        if (error.code === 'offline') throw new CatalogInstallError(503, 'catalog-off', 'the plugin catalog is off');
        if (error.code === 'too_large') throw new CatalogInstallError(422, 'size-mismatch', 'the archive is larger than the catalog announced');
      }
      // The cause names an address (a CDN's carries a signed query): the log keeps the code only.
      console.warn(`[marketplace] archive download failed (${error instanceof CatalogError ? error.code : 'error'})`);
      throw new CatalogInstallError(502, 'download-failed', 'the plugin archive could not be downloaded');
    }
  }

  private async downloadPro(entry: IndexVersion): Promise<Buffer> {
    try {
      if (!this.deps.downloadPro) throw new ProDownloadError('license_required');
      return await this.deps.downloadPro(entry);
    } catch (error) {
      if (error instanceof ProDownloadError) {
        const status = error.code === 'not_configured' || error.code === 'license_unreachable' ? 503 : 403;
        throw new CatalogInstallError(status, error.code, error.message);
      }
      if (error instanceof ArchiveError) {
        if (error.code === 'offline') throw new CatalogInstallError(503, 'catalog-off', 'the plugin catalog is off');
        if (error.code === 'size_mismatch' || error.code === 'too_large') throw new CatalogInstallError(422, 'size-mismatch', 'the archive does not have the size the catalog announced');
        if (error.code === 'sha_mismatch') throw new CatalogInstallError(422, 'sha256-mismatch', 'the archive is not the one the catalog signed');
      }
      console.warn(`[marketplace] archive download failed (${error instanceof ArchiveError ? error.code : 'error'})`);
      throw new CatalogInstallError(502, 'download-failed', 'the plugin archive could not be downloaded');
    }
  }

  /** What differs between the staged package and its index entry; `null` when nothing does. */
  private mismatch(
    plugin: IndexPlugin,
    entry: IndexVersion,
    preview: PluginPreview,
    signature: ReturnType<PluginInstallSources['stagedSignature']>,
  ): string | null {
    if (preview.id !== plugin.id) return 'the package declares another plugin id';
    if (preview.version !== entry.version) return 'the package carries another version';
    if (!signature) return 'the package signature does not verify';
    if (signature.hash !== entry.contentHash) return 'the package content is not the one signed';
    if (signature.keyId !== entry.signatureKeyId) return 'the package was signed by another key';
    const announced = new Set(entry.permissions);
    const extra = preview.permissions.filter((permission) => !announced.has(permission));
    if (extra.length > 0) return `the package asks for permissions the catalog does not announce (${extra.join(', ')})`;
    return null;
  }
}
