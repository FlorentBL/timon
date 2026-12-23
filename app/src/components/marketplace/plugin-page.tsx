'use client';

/**
 * A catalog plugin's page in the app (CDC F-APP-5), installed or not. No price,
 * nothing to buy: the catalog is free.
 *
 * Three layers, as for every replaceable surface:
 *  - `MarketplacePluginRoute` reads the daemon and holds the gestures;
 *  - `MarketplacePageHost` puts them in context and paints the
 *    `marketplace.page` slot's occupant;
 *  - `ProductMarketplacePage`, the default occupant, is the product's page of
 *    any plugin (`plugin-page/view.tsx`), which paints the
 *    `marketplace.plugin.section` blocks plugins add beside it.
 *
 * Nothing on the page comes from an address of the catalog: the images are the
 * daemon's copies, and the README's own are dropped by the sanitizer.
 */
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { useCatalogInstall } from '@/components/catalog-install';
import { PluginMediaContext } from '@/components/plugin-page/context';
import { InstalledControls, PluginPageView } from '@/components/plugin-page/view';
import { useAreaNav } from '@/components/plugins-area/area-nav';
import { useMe } from '@/hooks/use-me';
import { actingUser } from '@/lib/auth';
import { useLicense } from '@/lib/license';
import {
  CatalogReadError,
  catalogState,
  fetchCatalog,
  fetchCatalogPlugin,
  fetchCatalogReadme,
  fetchCatalogVersions,
  fetchUpdates,
  publisherHref,
  readmeHtml,
  rollbackPlugin,
  type CatalogEntry,
  type CatalogPluginAnswer,
  type CatalogVersion,
  type UpdateListing,
} from '@/lib/marketplace';
import type { PluginPublic } from '@/lib/plugin-gallery';
import { syncClientPlugins } from '@/lib/plugin-host/loader';
import { SlotSingle, useSlotEntries } from '@/lib/plugin-host/render';
import { MARKETPLACE_PAGE_SLOT } from '@/lib/plugin-host/slots';
import { t } from '@/lib/i18n';
import { sseOn } from '@/lib/sse-stream';
import { MarketplacePageProvider, useMarketplacePage, type MarketplacePageValue } from './marketplace-context';

type Loaded = {
  answer: CatalogPluginAnswer | null;
  entry: CatalogEntry | null;
  readme: { version: string; html: string } | null;
  versions: CatalogVersion[];
  installed: PluginPublic | null;
  updates: UpdateListing | null;
};

async function readInstalled(id: string): Promise<PluginPublic | null> {
  const response = await fetch('/api/ui/plugins', { cache: 'no-store' }).catch(() => null);
  if (!response?.ok) return null;
  const data = await response.json().catch(() => null) as { plugins?: PluginPublic[] } | null;
  return data?.plugins?.find((plugin) => plugin.id === id) ?? null;
}

/** Reads every part of the page; a part that fails leaves its block empty rather than the page. */
async function readPage(id: string): Promise<Loaded> {
  const answer = await fetchCatalogPlugin(id);
  const [listing, readme, versions, installed, updates] = await Promise.all([
    fetchCatalog({ q: id }).catch(() => null),
    fetchCatalogReadme(id).catch(() => null),
    fetchCatalogVersions(id).catch(() => null),
    readInstalled(id),
    fetchUpdates().catch(() => null),
  ]);
  return {
    answer,
    entry: listing?.items.find((item) => item.id === id) ?? null,
    readme: readme ? { version: readme.page.version, html: readmeHtml(readme.page.html) } : null,
    versions: versions?.page.versions ?? [],
    installed,
    updates,
  };
}

/** The route's body: reads the plugin, holds the gestures, paints the page slot. */
export function MarketplacePluginRoute({ id }: { id: string }): ReactElement {
  const { back } = useAreaNav();
  const licence = useLicense();
  const canManage = actingUser(useMe())?.is_superadmin === true && licence?.capabilities?.plugins !== 'fixed';
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<CatalogReadError | null>(null);
  const [reverting, setReverting] = useState(false);

  const load = useCallback(async () => {
    try {
      setLoaded(await readPage(id));
      setError(null);
    } catch (err) {
      setError(err instanceof CatalogReadError ? err : new CatalogReadError('unavailable', String(err)));
    }
  }, [id]);

  useEffect(() => { void load(); }, [load]);
  // Switched, updated or uninstalled from the page itself or from another tab.
  useEffect(() => sseOn('plugins_changed', () => { void load(); }), [load]);

  const after = useCallback(async () => { await Promise.all([load(), syncClientPlugins().catch(() => {})]); }, [load]);
  const { start, startUpdate, staging, dialog } = useCatalogInstall({ onInstalled: after });

  const revert = useCallback(async () => {
    setReverting(true);
    try {
      const done = await rollbackPlugin(id);
      toast.success(t('pluginsPage.discover.reverted', { version: done.to }));
      await after();
    } catch (err) {
      toast.error(t('pluginsPage.discover.revertFailed'), { description: err instanceof Error ? err.message : String(err) });
    } finally {
      setReverting(false);
    }
  }, [id, after]);

  const value = useMemo<MarketplacePageValue>(() => {
    const installed = loaded?.installed ?? null;
    const update = installed?.update ?? null;
    const entry = loaded?.entry ?? null;
    const rollback = loaded?.updates?.plugins.find((plugin) => plugin.id === id)?.rollback ?? null;
    return {
      id,
      loading: loaded === null && error === null,
      error: error ? { failure: error.failure, message: error.message } : null,
      plugin: loaded?.answer?.page ?? null,
      indexed: loaded?.answer?.indexed ?? null,
      entry,
      stale: loaded?.answer?.stale ?? false,
      fetchedAt: loaded?.answer?.fetchedAt ?? null,
      readme: loaded?.readme ?? null,
      versions: loaded?.versions ?? [],
      state: loaded && entry ? catalogState(entry, installed, update) : installed ? (update ? 'update' : 'installed') : null,
      installedVersion: installed?.version ?? null,
      update: update ? { version: update.version, consent: update.consent } : null,
      rollback,
      canManage,
      busy: reverting ? 'rollback' : staging === id ? (installed ? 'update' : 'install') : null,
      install: () => { void start(id); },
      updateNow: () => { void startUpdate(id); },
      revert: () => { void revert(); },
      publisherHref: loaded?.answer ? publisherHref(loaded.answer.page.publisher.handle) : null,
      back,
    };
  }, [id, loaded, error, canManage, reverting, staging, start, startUpdate, revert, back]);

  return (
    <PluginMediaContext.Provider value={loaded?.answer?.media ?? null}>
      <MarketplacePageHost value={value} />
      {dialog}
    </PluginMediaContext.Provider>
  );
}

export function MarketplacePageHost({ value }: { value: MarketplacePageValue }): ReactElement {
  // The product registers its own page as the fallback: only another occupant
  // has redrawn it, and only then do this machine's controls stand under it.
  const redrawn = useSlotEntries(MARKETPLACE_PAGE_SLOT).some((entry) => !entry.fallback);
  return (
    <MarketplacePageProvider value={value}>
      {redrawn
        ? (
          <>
            <SlotSingle name={MARKETPLACE_PAGE_SLOT} />
            <InstalledControls />
          </>
        )
        : <ProductMarketplacePage />}
    </MarketplacePageProvider>
  );
}

/** The default occupant of `marketplace.page`: no props, it reads `useMarketplacePage()`. */
export function ProductMarketplacePage(): ReactElement | null {
  const page = useMarketplacePage();
  return page ? <PluginPageView page={page} /> : null;
}
