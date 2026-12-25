/**
 * Plugin updates from the catalog (CDC §6.5, F-UPD-1 to F-UPD-5, decision 13).
 *
 * - `check()` compares the installed plugins the marketplace signed with the
 *   signed index held (the cached one when offline: it never waits on the
 *   network), on the channel of `TIMON_MARKETPLACE_CHANNEL`. The module runs
 *   it once the daemon is up, then after every index refresh (six hours).
 *   Each check that finds updates never announced raises ONE notification
 *   for all of them.
 * - An update is manual by default. `prepare(id)` downloads the archive the
 *   index names, checks its SHA-256, reads its manifest, and stages it on the
 *   gallery's install path: the preview comes back with the consent sheet's
 *   diff, and the person confirms it on the gallery's own confirm route. There
 *   is no second way in.
 * - A plugin switched to automatic updates gets them applied by `check()`,
 *   through the same staging and the same `installStaged` — unless the new
 *   version adds anything to what the person consented to: it then waits for
 *   them, and the notification says so.
 * - Before a version replaces another, the archive of the one installed is
 *   kept aside (`update-store.ts`). `rollback(id)` puts it back through
 *   `addPlugin`, the same npm name with the same signature trust: the plugin's
 *   data, settings and grants stay (`keepsPluginData`). The version it left is
 *   then never brought back automatically.
 *
 * The daemon recomposes the plugin tree on its own once the plugins root
 * changes: nothing here restarts anything.
 */
import type { AddResult } from '../../plugins/install.js';
import type { PluginPreview } from '../../plugins/install-sources.js';
import type { CatalogIndexPayload, IndexPlugin, IndexVersion, MarketplaceChannel } from '../../plugins/marketplace/contract.js';
import { sensitivePermissions } from '../../plugins/manifest.js';
import type { RevocationSubject, RevocationVerdict } from '../../plugins/marketplace/revocation.js';
import { ArchiveError, readArchivePackage, type ArchiveErrorCode } from '../../plugins/marketplace/archive.js';
import { pluginsRootArchiveName, type UpdateStore } from '../../plugins/marketplace/update-store.js';
import { ProDownloadError, type ProRefusalCode } from '../../plugins/marketplace/pro-download.js';
import {
  compareMarketplaceVersions, consentSurface, diffSurface, findUpdates, updateKey,
  type AvailableUpdate, type Incompatibility, type InstalledPlugin, type SurfaceDiff,
} from '../../plugins/marketplace/updates.js';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export type UpdateErrorCode =
  | 'not_installed'
  | 'no_update'
  | 'no_rollback'
  | 'wrong_package'
  | 'install_failed'
  /** A Pro plugin the licence does not (or not yet) open. */
  | ProRefusalCode
  | ArchiveErrorCode;

export class UpdateError extends Error {
  constructor(readonly code: UpdateErrorCode, message: string) {
    super(message);
    this.name = 'UpdateError';
  }
}

/**
 * The part of `PluginInstallSources` an update uses: the gallery's own staging
 * and confirmation. Staged as a catalog package: its size and SHA-256 were
 * checked against the signed index (`fetchArchive`), which is what lets the
 * operator's CLI confirm it (`install-routes.ts`).
 */
export type UpdateInstallPath = {
  stageCatalog(archive: Buffer): PluginPreview;
  installStaged(token: string): Promise<AddResult>;
  discard(token: string): void;
};

/** What an update can tell of its consent before and after its archive is read. */
export type ConsentState = 'required' | 'none' | 'unknown';

export type UpdateItem = {
  id: string;
  pkg: string;
  installed: string;
  version: string;
  channel: MarketplaceChannel;
  publishedAt: string;
  /** `required`: the version adds a permission, host, program, secret or sensitive slot. */
  consent: ConsentState;
  /** Set once the archive was read (prepared, or tried automatically). */
  added: SurfaceDiff['added'] | null;
  auto: boolean;
  /** Left by a rollback: offered, never applied automatically. */
  held: boolean;
};

export type UpdateListing = {
  channel: MarketplaceChannel;
  count: number;
  items: UpdateItem[];
  incompatible: Array<{ id: string; installed: string; version: string; needs: Incompatibility }>;
  /** The plugins this daemon may update or roll back: what the per-plugin switches apply to. */
  plugins: Array<{ id: string; version: string; auto: boolean; rollback: string | null }>;
};

export type PreparedUpdate = {
  id: string;
  from: string;
  to: string;
  diff: SurfaceDiff;
  /** The gallery's preview: confirm it with its `token` on `POST /api/plugins/-/install/confirm`. */
  preview: PluginPreview;
  /**
   * From the signed index, for the consent sheet: who publishes the plugin and
   * how far Timon vouches for them. Without it the sheet can only call the
   * plugin an unknown third party's.
   */
  standing: { publisher: string; trust: IndexPlugin['trust']; sensitive: string[] };
};

export type UpdateWave = {
  /** Never announced before, left for a person to apply. */
  available: Array<{ id: string; from: string; to: string; consent: ConsentState }>;
  /** Applied on their own by this check. */
  applied: Array<{ id: string; from: string; to: string }>;
};

export type CheckReport = { available: number; applied: string[]; waiting: string[]; failed: string[] };

export type UpdateServiceDeps = {
  store: UpdateStore;
  /** The signed index held, cached or fresh. */
  index: () => CatalogIndexPayload | null;
  /** The installed plugins the marketplace signed (`fromMarketplace`), with a readable manifest. */
  installed: () => InstalledPlugin[];
  channel: () => MarketplaceChannel;
  apiVersion: number;
  node: string;
  isRevoked?: (subject: RevocationSubject) => RevocationVerdict;
  /**
   * Bytes of a version's archive, size and SHA-256 checked against the index
   * (`fetchCatalogArchive`, or `fetchProArchive` for a Pro plugin).
   */
  fetchArchive: (entry: IndexVersion, access: 'free' | 'pro') => Promise<Buffer>;
  installPath: () => UpdateInstallPath;
  /** The plugins root and its `addPlugin`, for a rollback. */
  pluginsRoot: string;
  addPlugin: (spec: string) => Promise<AddResult>;
  notify: (wave: UpdateWave) => void;
  log?: (line: string) => void;
};

export class MarketplaceUpdates {
  private checking: Promise<CheckReport> | null = null;
  /** The archive diff of `id@version`, once read. */
  private readonly diffs = new Map<string, SurfaceDiff>();
  /** One install at a time per plugin: a prepare racing an automatic update would stage twice. */
  private readonly busy = new Set<string>();

  constructor(private readonly deps: UpdateServiceDeps) {}

  private log(line: string): void {
    (this.deps.log ?? ((message: string) => console.warn(`[marketplace] ${message}`)))(line);
  }

  private scan(): { installed: InstalledPlugin[]; available: AvailableUpdate[]; incompatible: UpdateListing['incompatible'] } {
    const installed = this.deps.installed();
    for (const plugin of installed) {
      this.deps.store.settle(plugin.id, { pkg: plugin.pkg, version: plugin.version });
      // A version at least as new as the one a rollback left: the hold has served.
      const held = this.deps.store.held(plugin.id);
      if (held && (compareMarketplaceVersions(plugin.version, held) ?? -1) >= 0) this.deps.store.hold(plugin.id, null);
    }
    const found = findUpdates(installed, this.deps.index(), {
      channel: this.deps.channel(),
      apiVersion: this.deps.apiVersion,
      node: this.deps.node,
      ...(this.deps.isRevoked ? { isRevoked: this.deps.isRevoked } : {}),
    });
    return {
      installed,
      available: found.available,
      incompatible: found.incompatible.map((entry) => ({ id: entry.id, installed: entry.from, version: entry.version, needs: entry.needs })),
    };
  }

  private consentOf(update: AvailableUpdate): ConsentState {
    if (update.addedPermissions.length > 0) return 'required';
    const diff = this.diffs.get(updateKey(update));
    if (!diff) return 'unknown';
    return diff.requiresConsent ? 'required' : 'none';
  }

  private item(update: AvailableUpdate): UpdateItem {
    const held = this.deps.store.held(update.id);
    return {
      id: update.id,
      pkg: update.pkg,
      installed: update.from,
      version: update.to.version,
      channel: update.to.channel,
      publishedAt: update.to.publishedAt,
      consent: this.consentOf(update),
      added: this.diffs.get(updateKey(update))?.added ?? null,
      auto: this.deps.store.autoEnabled(update.id),
      held: held === update.to.version,
    };
  }

  list(): UpdateListing {
    const { installed, available, incompatible } = this.scan();
    const items = available.map((update) => this.item(update));
    return {
      channel: this.deps.channel(),
      count: items.length,
      items,
      incompatible,
      plugins: installed.map((plugin) => ({
        id: plugin.id,
        version: plugin.version,
        auto: this.deps.store.autoEnabled(plugin.id),
        rollback: this.deps.store.kept(plugin.id)?.version ?? null,
      })).sort((a, b) => a.id.localeCompare(b.id)),
    };
  }

  /** The update offered for one plugin, for its gallery card; `null` when none. */
  availableFor(id: string): UpdateItem | null {
    const update = this.scan().available.find((entry) => entry.id === id);
    return update ? this.item(update) : null;
  }

  /** One pass; concurrent callers share it. Never throws. */
  check(): Promise<CheckReport> {
    if (!this.checking) {
      this.checking = this.runCheck()
        .catch((error: unknown): CheckReport => {
          this.log(`update check failed: ${error instanceof Error ? error.message : 'unknown error'}`);
          return { available: 0, applied: [], waiting: [], failed: [] };
        })
        .finally(() => { this.checking = null; });
    }
    return this.checking;
  }

  private async runCheck(): Promise<CheckReport> {
    const { available } = this.scan();
    const report: CheckReport = { available: available.length, applied: [], waiting: [], failed: [] };
    const applied: UpdateWave['applied'] = [];
    const appliedKeys = new Set<string>();
    for (const update of available) {
      if (!this.deps.store.autoEnabled(update.id) || this.deps.store.held(update.id) === update.to.version) continue;
      const outcome = await this.applyAutomatically(update);
      if (outcome === 'applied') {
        report.applied.push(update.id);
        applied.push({ id: update.id, from: update.from, to: update.to.version });
        appliedKeys.add(updateKey(update));
      } else if (outcome === 'consent') {
        report.waiting.push(update.id);
      } else if (outcome === 'removed') {
        appliedKeys.add(updateKey(update));
      } else {
        report.failed.push(update.id);
      }
    }
    const fresh = new Set(this.deps.store.announce(available.map((update) => updateKey(update))));
    const wave: UpdateWave = {
      available: available
        .filter((update) => fresh.has(updateKey(update)) && !appliedKeys.has(updateKey(update)))
        .map((update) => ({ id: update.id, from: update.from, to: update.to.version, consent: this.consentOf(update) })),
      applied,
    };
    if (wave.available.length > 0 || wave.applied.length > 0) this.deps.notify(wave);
    return report;
  }

  private find(id: string): { plugin: InstalledPlugin; update: AvailableUpdate } {
    const { installed, available } = this.scan();
    const plugin = installed.find((entry) => entry.id === id);
    if (!plugin) throw new UpdateError('not_installed', 'this plugin was not installed from the catalog');
    const update = available.find((entry) => entry.id === id);
    if (!update) throw new UpdateError('no_update', 'no update of this plugin is offered');
    return { plugin, update };
  }

  /** Downloads, checks and reads the archive of `update`; the diff is remembered for the listing. */
  private async fetchAndJudge(plugin: InstalledPlugin, update: AvailableUpdate): Promise<{ archive: Buffer; diff: SurfaceDiff }> {
    let archive: Buffer;
    try {
      archive = await this.deps.fetchArchive(update.to, update.pro ? 'pro' : 'free');
    } catch (error) {
      if (error instanceof ArchiveError || error instanceof ProDownloadError) throw new UpdateError(error.code, error.message);
      throw new UpdateError('network', 'the archive cannot be downloaded');
    }
    let read;
    try {
      read = readArchivePackage(archive, { id: update.id, version: update.to.version });
    } catch (error) {
      if (error instanceof ArchiveError) throw new UpdateError(error.code, error.message);
      throw error;
    }
    // Another npm name under the same id is another author's package taking it over, not an update.
    if (read.pkg !== plugin.pkg) throw new UpdateError('wrong_package', 'the new version is published under another package name');
    const diff = diffSurface(consentSurface(plugin.manifest), consentSurface(read.manifest));
    this.diffs.set(updateKey(update), diff);
    return { archive, diff };
  }

  private async exclusive<T>(id: string, run: () => Promise<T>): Promise<T> {
    if (this.busy.has(id)) throw new UpdateError('install_failed', 'an update of this plugin is already under way');
    this.busy.add(id);
    try {
      return await run();
    } finally {
      this.busy.delete(id);
    }
  }

  /**
   * Stages the update for a person to confirm. The archive of the installed
   * release is kept aside now; it becomes the rollback once the new version
   * runs, and is dropped otherwise.
   */
  prepare(id: string): Promise<PreparedUpdate> {
    return this.exclusive(id, async () => {
      const { plugin, update } = this.find(id);
      // Read before the download: the index may be replaced while it runs.
      const listed = this.deps.index()?.plugins.find((entry) => entry.id === id);
      if (!listed) throw new UpdateError('no_update', 'no update of this plugin is offered');
      const { archive, diff } = await this.fetchAndJudge(plugin, update);
      const preview = this.deps.installPath().stageCatalog(archive);
      if (!this.deps.store.snapshot(id, { pkg: plugin.pkg, version: plugin.version }, update.to.version, this.deps.pluginsRoot)) {
        this.log(`${id}: no archive of ${plugin.version} to keep, this update will have no rollback`);
      }
      const standing = { publisher: listed.publisher, trust: listed.trust, sensitive: sensitivePermissions(preview.permissions) };
      return { id, from: plugin.version, to: update.to.version, diff, preview, standing };
    });
  }

  private async applyAutomatically(update: AvailableUpdate): Promise<'applied' | 'consent' | 'failed' | 'removed'> {
    try {
      return await this.exclusive(update.id, async () => {
        const plugin = this.deps.installed().find((entry) => entry.id === update.id);
        if (!plugin) return 'failed';
        const { archive, diff } = await this.fetchAndJudge(plugin, update);
        // Uninstalled while its archive was on the way: installing it would bring it back.
        if (!this.deps.store.autoEnabled(update.id)) return 'removed';
        // Decision 13: never without consent when the version asks for more.
        if (update.addedPermissions.length > 0 || diff.requiresConsent) return 'consent';
        const path = this.deps.installPath();
        const preview = path.stageCatalog(archive);
        if (!preview.installable) {
          path.discard(preview.token);
          this.log(`${update.id} ${update.to.version} not applied: ${preview.blocked ?? 'not installable'}`);
          return 'failed';
        }
        this.deps.store.snapshot(update.id, { pkg: plugin.pkg, version: plugin.version }, update.to.version, this.deps.pluginsRoot);
        const result = await path.installStaged(preview.token);
        this.deps.store.settle(update.id, { pkg: result.pkg, version: result.version });
        if (result.refused !== null || result.version !== update.to.version) {
          this.log(`${update.id} ${update.to.version} not applied: ${result.refused ?? 'another version landed'}`);
          return 'failed';
        }
        return 'applied';
      });
    } catch (error) {
      this.log(`${update.id} ${update.to.version} not applied: ${error instanceof Error ? error.message : 'unknown error'}`);
      return 'failed';
    }
  }

  setAuto(id: string, enabled: boolean): void {
    if (!this.deps.installed().some((plugin) => plugin.id === id)) {
      throw new UpdateError('not_installed', 'this plugin was not installed from the catalog');
    }
    this.deps.store.setAuto(id, enabled);
  }

  /**
   * Puts back the release the last update replaced. The archive goes back to
   * the plugins root under the name the gallery gives an archive, so the root
   * keeps a valid record of it, and `addPlugin` installs it as any archive.
   */
  rollback(id: string): Promise<{ id: string; from: string; to: string }> {
    return this.exclusive(id, async () => {
      const plugin = this.deps.installed().find((entry) => entry.id === id);
      if (!plugin) throw new UpdateError('not_installed', 'this plugin was not installed from the catalog');
      const kept = this.deps.store.kept(id);
      if (!kept || kept.pkg !== plugin.pkg || kept.version === plugin.version) {
        throw new UpdateError('no_rollback', 'no previous version of this plugin is kept');
      }
      // Kept too, so the rollback itself can be undone by the next update.
      this.deps.store.snapshot(id, { pkg: plugin.pkg, version: plugin.version }, kept.version, this.deps.pluginsRoot);
      mkdirSync(this.deps.pluginsRoot, { recursive: true });
      const target = join(this.deps.pluginsRoot, pluginsRootArchiveName(kept.pkg, kept.version));
      if (!existsSync(target)) copyFileSync(kept.file, target);
      let result: AddResult;
      try {
        result = await this.deps.addPlugin(target);
      } catch (error) {
        this.log(`${id}: rollback to ${kept.version} failed: ${error instanceof Error ? error.message : 'unknown error'}`);
        throw new UpdateError('install_failed', 'the previous version could not be put back — the daemon log has the details');
      }
      this.deps.store.settle(id, { pkg: result.pkg, version: result.version });
      if (result.refused !== null || result.version !== kept.version) {
        throw new UpdateError('install_failed', `the previous version was refused: ${result.message ?? result.refused ?? 'another version landed'}`);
      }
      this.deps.store.hold(id, plugin.version);
      return { id, from: plugin.version, to: kept.version };
    });
  }
}
