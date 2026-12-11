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
import { TIMON_HOME } from '../../paths.js';
import { timonVersion } from '../../data-version.js';
import { PLUGIN_UPLOAD_MAX_BYTES } from '../../plugins/install-path.js';
import { PLUGIN_API_VERSION } from '../../plugins/manifest.js';
import { currentNodeRuntime } from '../../plugins/node-engine.js';
import { MarketplaceClient } from '../../plugins/marketplace/client.js';
import { CatalogInstaller } from '../../plugins/marketplace/install.js';
import { MarketplacePageCache } from '../../plugins/marketplace/pages.js';
import { sharedMarketplaceStore } from '../../plugins/marketplace/shared.js';
import { marketplaceCacheDir } from '../../plugins/marketplace/store.js';
import { settingBool, settingStr } from '../../settings.js';
import { registerRoutes } from './routes.js';
import { MarketplaceService } from './service.js';

export const manifest: ModuleManifest = {
  name: '@timon/marketplace',
  tier: 'std',
  inject: ['http', 'timer'],
};

export const name = manifest.name;
export const inject = manifest.inject;

export const URL_SETTING = 'TIMON_MARKETPLACE_URL';
export const OFFLINE_SETTING = 'TIMON_OFFLINE';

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

export function createService(): { service: MarketplaceService; installer: CatalogInstaller } {
  const client = new MarketplaceClient({ baseUrl: () => settingStr(URL_SETTING), allowed: catalogOnline });
  const store = sharedMarketplaceStore();
  const installer = new CatalogInstaller({
    index: () => store.index(),
    revocations: store,
    download: (url, max) => client.archive(url, max),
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
    online: catalogOnline,
    apiVersion: PLUGIN_API_VERSION,
    offer: (id, entry) => installer.offer(id, entry),
    onIndexChanged: (seq) => { bus.publish({ kind: 'marketplace_changed', seq }); },
  });
  return { service, installer };
}

export function apply(ctx: Context): void {
  const { service, installer } = createService();
  registerRoutes(ctx.http.router(), service, installer);

  // Not under the test runner: a suite that boots the kernel must not reach timon-ai.com.
  if (process.env.NODE_TEST_CONTEXT) return;
  let dueAt = Date.now() + FIRST_REFRESH_MIN_MS + Math.floor(Math.random() * FIRST_REFRESH_SPREAD_MS);
  let running = false;
  const tick = (): void => {
    if (running || !catalogOnline() || Date.now() < dueAt) return;
    running = true;
    void service.refresh().then((outcome) => {
      dueAt = Date.now() + (outcome === 'failed' ? RETRY_MS : REFRESH_INTERVAL_MS);
    }).finally(() => { running = false; });
  };
  ctx.interval(tick, TICK_MS);
}
