/**
 * Module `@timon/marketplace` — the host half of the plugin catalog
 * (`docs/MARKETPLACE-CDC.md` §6.1, F-APP-1 to F-APP-3): the client of the
 * catalog's public API, the signed index kept in the Timon home and verified
 * at every load, the pages last read kept for offline use, and the read
 * routes the gallery's Discover tab uses.
 *
 * Tier `std`, switchable off. Off, this module is not mounted: no route, no
 * timer, not a single request to the site, and the app falls back to the
 * local gallery. The revocation list is not this module's: the loader reads
 * it on its own schedule, and keeps reading it while a plugin installed from
 * the catalog remains (CDC §14, decision 8).
 *
 * The catalog address is `TIMON_MARKETPLACE_URL` (environment or
 * `timon.config.json`; `BRAND.catalogUrl` by default). `TIMON_OFFLINE` stops
 * every request while the module stays on: the gallery shows the last state
 * known. A proxy named by `HTTPS_PROXY` applies as to every daemon request
 * (`host/env-proxy.ts`). The test runner never refreshes on a schedule.
 */
import type { Context } from '@deepseek-ai/cordis';
import type { ModuleManifest } from '../../kernel/registry.js';
import { bus } from '../../bus.js';
import { PLUGINS_DIR, TIMON_HOME } from '../../paths.js';
import { timonVersion } from '../../data-version.js';
import { PLUGIN_UPLOAD_MAX_BYTES } from '../../plugins/install-path.js';
import { addPlugin } from '../../plugins/install.js';
import { fromMarketplace, type PluginLoader } from '../../plugins/loader.js';
import { PLUGIN_API_VERSION } from '../../plugins/manifest.js';
import { currentNodeRuntime } from '../../plugins/node-engine.js';
import { fetchCatalogArchive } from '../../plugins/marketplace/archive.js';
import { MarketplaceClient } from '../../plugins/marketplace/client.js';
import type { IndexVersion, MarketplaceChannel } from '../../plugins/marketplace/contract.js';
import { CatalogInstaller } from '../../plugins/marketplace/install.js';
import { fetchProArchive, installedLicence } from '../../plugins/marketplace/pro-download.js';
import { CatalogMediaCache } from '../../plugins/marketplace/media.js';
import { MarketplacePageCache } from '../../plugins/marketplace/pages.js';
import { sharedMarketplaceStore } from '../../plugins/marketplace/shared.js';
import { marketplaceCacheDir } from '../../plugins/marketplace/store.js';
import { setPluginUpdateSource } from '../../plugins/marketplace/update-source.js';
import { UpdateStore } from '../../plugins/marketplace/update-store.js';
import type { InstalledPlugin } from '../../plugins/marketplace/updates.js';
import { PLUGIN_PUBLIC_KEYS } from '../../plugins/pubkey.js';
import { loaderFromApp } from '../../plugins/runtime.js';
import { settingBool, settingStr } from '../../settings.js';
import { pluginInstallSourcesOf } from '../plugins/install-routes.js';
import { pluginUpdatesNotification, type UpdatesNotification } from './notification.js';
import { registerRoutes } from './routes.js';
import { MarketplaceService, type RefreshOutcome } from './service.js';
import { registerUpdateRoutes } from './update-routes.js';
import { MarketplaceUpdates } from './updates.js';

export const manifest: ModuleManifest = {
  name: '@timon/marketplace',
  tier: 'std',
  inject: ['http', 'timer'],
};

export const name = manifest.name;
export const inject = manifest.inject;

export const URL_SETTING = 'TIMON_MARKETPLACE_URL';
export const OFFLINE_SETTING = 'TIMON_OFFLINE';
export const CHANNEL_SETTING = 'TIMON_MARKETPLACE_CHANNEL';

type AppStore = { get(key: string): unknown; set(key: string, value: unknown): unknown };

/** Between two refreshes of the index (CDC F-APP-1). */
export const REFRESH_INTERVAL_MS = 6 * 3_600_000;
/** After a failed refresh: a site briefly down must not hide the catalog for six hours. */
export const RETRY_MS = 15 * 60_000;
/** Once the daemon has settled, spread so a fleet started together does not hit the site together. */
const FIRST_REFRESH_MIN_MS = 20_000;
const FIRST_REFRESH_SPREAD_MS = 60_000;
/** A tick that only reads the clock, so `TIMON_OFFLINE` switched back off applies within the minute. */
const TICK_MS = 60_000;

export function catalogOnline(): boolean {
  return !settingBool(OFFLINE_SETTING);
}

/** A Pro archive, asked for with the licence of this daemon (`pro-download.ts`). */
function proArchive(client: MarketplaceClient, entry: IndexVersion): Promise<Buffer> {
  return fetchProArchive(entry, { allowed: catalogOnline, catalog: () => client.origin(), licence: installedLicence() });
}

function catalogClient(): MarketplaceClient {
  return new MarketplaceClient({ baseUrl: () => settingStr(URL_SETTING), allowed: catalogOnline });
}

export function createService(): { service: MarketplaceService; installer: CatalogInstaller } {
  const client = catalogClient();
  const store = sharedMarketplaceStore();
  const installer = new CatalogInstaller({
    index: () => store.index(),
    revocations: store,
    download: (url, max) => client.archive(url, max),
    downloadPro: (entry) => proArchive(client, entry),
    online: catalogOnline,
    apiVersion: PLUGIN_API_VERSION,
    timonVersion: timonVersion(),
    node: () => currentNodeRuntime().node,
    maxArchiveBytes: PLUGIN_UPLOAD_MAX_BYTES,
  });
  const service = new MarketplaceService({
    store,
    client,
    pages: new MarketplacePageCache(marketplaceCacheDir(TIMON_HOME)),
    media: new CatalogMediaCache({
      dir: marketplaceCacheDir(TIMON_HOME),
      download: (url, max) => client.media(url, max),
      online: catalogOnline,
    }),
    online: catalogOnline,
    apiVersion: PLUGIN_API_VERSION,
    offer: (id, entry) => installer.offer(id, entry),
    onIndexChanged: (seq) => { bus.publish({ kind: 'marketplace_changed', seq }); },
    onPagesFilled: (seq) => { bus.publish({ kind: 'marketplace_changed', seq }); },
  });
  return { service, installer };
}

export function channelSetting(): MarketplaceChannel {
  return settingStr(CHANNEL_SETTING) === 'beta' ? 'beta' : 'stable';
}

/** The installed plugins a marketplace key signed, with a manifest: the ones the catalog may update. */
export function catalogPlugins(loader: PluginLoader | null): InstalledPlugin[] {
  if (!loader) return [];
  const out: InstalledPlugin[] = [];
  for (const record of loader.list()) {
    if (!record.manifest || !fromMarketplace(record, PLUGIN_PUBLIC_KEYS)) continue;
    out.push({ id: record.id, pkg: record.pkg, version: record.version, manifest: record.manifest });
  }
  return out;
}

function raiseNotification(notification: UpdatesNotification): void {
  void import('../../notifications.js').then(({ createNotification }) => {
    createNotification(notification);
  }).catch(() => { /* notifications unavailable: the gallery still shows the badges */ });
}

export function createUpdates(app: AppStore): MarketplaceUpdates {
  const store = sharedMarketplaceStore();
  const client = catalogClient();
  return new MarketplaceUpdates({
    store: new UpdateStore(marketplaceCacheDir(TIMON_HOME)),
    index: () => store.index(),
    installed: () => catalogPlugins(loaderFromApp(app)),
    channel: channelSetting,
    apiVersion: PLUGIN_API_VERSION,
    node: currentNodeRuntime().node,
    isRevoked: (subject) => store.isRevoked(subject),
    fetchArchive: (entry, access) => (access === 'pro' ? proArchive(client, entry) : fetchCatalogArchive(entry, { allowed: catalogOnline })),
    installPath: () => pluginInstallSourcesOf(app),
    pluginsRoot: PLUGINS_DIR,
    addPlugin: (spec) => addPlugin(spec, PLUGINS_DIR),
    notify: (wave) => { raiseNotification(pluginUpdatesNotification(wave)); },
  });
}

export function apply(ctx: Context): void {
  const { service, installer } = createService();
  const router = ctx.http.router();
  registerRoutes(router, service, installer);
  const updates = createUpdates(ctx.http.app);
  registerUpdateRoutes(router, updates);
  setPluginUpdateSource(() => new Map(updates.list().items.map((item) => [item.id, { version: item.version, channel: item.channel, consent: item.consent }])));
  ctx.effect(() => () => { setPluginUpdateSource(null); });
  ctx.effect(() => () => { service.stop(); });

  // Not under the test runner: a suite that boots the kernel must not reach timon-ai.com.
  if (process.env.NODE_TEST_CONTEXT) return;
  let dueAt = Date.now() + FIRST_REFRESH_MIN_MS + Math.floor(Math.random() * FIRST_REFRESH_SPREAD_MS);
  let running = false;
  // Offline, the check still runs on the cached index: the badges follow what is installed.
  const tick = (): void => {
    if (running || Date.now() < dueAt) return;
    running = true;
    const refreshed = catalogOnline() ? service.refresh() : Promise.resolve<RefreshOutcome>('offline');
    void refreshed.then(async (outcome) => {
      dueAt = Date.now() + (outcome === 'failed' ? RETRY_MS : REFRESH_INTERVAL_MS);
      // Not awaited: a large catalog must not hold the update check back.
      void service.fillPages();
      await updates.check();
    }).finally(() => { running = false; });
  };
  ctx.interval(tick, TICK_MS);
}
