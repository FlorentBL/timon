'use client';

/**
 * A publisher's page in the app (CDC F-APP-6): who they are, as the catalog
 * says it, their plugins in the list the search and the categories draw, and
 * the way out to their website and to their page on the catalog's site.
 * Nothing is loaded from either: they are links. A plugin that took the
 * `marketplace.card` slot draws its cards here instead of the rows.
 */
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { BadgeCheck, CloudOff, ExternalLink, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AreaBackButton } from '@/components/plugins-area/area-nav';
import { usePluginsArea } from '@/components/plugins-area/area-data';
import { AreaNotices, Loading, replaceAddress, Screen, ScreenHead } from '@/components/plugins-area/screen-parts';
import { PluginResults } from '@/components/plugins-area/screens/plugin-results';
import {
  CatalogReadError,
  catalogCardData,
  catalogPluginHref,
  fetchCatalogPublisher,
  publisherHref,
  type CatalogEntry,
  type CatalogPublisher,
  type PageAnswer,
} from '@/lib/marketplace';
import { PluginBoundary } from '@/lib/plugin-host/plugin-boundary';
import { useSlotEntries } from '@/lib/plugin-host/render';
import { MARKETPLACE_CARD_SLOT } from '@/lib/plugin-host/slots';
import { filterViews, type PluginView } from '@/lib/plugin-view';
import { filtersHref, readFilters, type ListFilters } from '@/lib/plugins-routes';
import { formatDate } from '@/lib/intl';
import { t } from '@/lib/i18n';
import { MarketplaceCardHost } from './marketplace-card';
import type { MarketplaceCardValue } from './marketplace-context';

/** The publisher's plugins the index lists: theirs by the index, or named by their page. */
export function publisherEntries(publisher: Pick<CatalogPublisher, 'handle' | 'plugins'>, items: readonly CatalogEntry[]): CatalogEntry[] {
  const named = new Set(publisher.plugins);
  return items.filter((entry) => entry.publisher === publisher.handle || named.has(entry.id));
}

/** Their page on the catalog's site (`<origin>/@<handle>`, CDC F-CAT-3); `null` without a usable origin. */
export function publisherSiteUrl(origin: string | null, handle: string): string | null {
  if (!origin) return null;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:') return null;
    return `${url.origin}/@${encodeURIComponent(handle)}`;
  } catch {
    return null;
  }
}

const LINK = 'inline-flex items-center gap-1 rounded text-[13px] font-medium text-primary underline-offset-4 hover:underline';

/** Their plugins as the `marketplace.card` occupant draws them. */
function Cards({ views }: { views: PluginView[] }): ReactElement {
  const router = useRouter();
  const { canInstall, proLocked, install, staging } = usePluginsArea();
  const cards = views.flatMap((view): MarketplaceCardValue[] => {
    const entry = view.entry;
    if (!entry) return [];
    const update = view.update ? { version: view.update } : null;
    const card = catalogCardData(entry, view.installed, update);
    const state = card.catalogState ?? 'available';
    return [{
      entry,
      card,
      state,
      installedVersion: view.installed?.version ?? null,
      href: catalogPluginHref(entry.id),
      publisherHref: publisherHref(entry.publisher),
      open: () => router.push(catalogPluginHref(entry.id)),
      install: canInstall && state === 'available' && !(view.pro && proLocked) ? () => install(entry.id) : null,
      installing: staging === entry.id,
    }];
  });
  return (
    <div className="mt-5 grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
      {cards.map((value) => (
        <PluginBoundary key={value.entry.id} pluginId={value.entry.id}>
          <MarketplaceCardHost value={value} />
        </PluginBoundary>
      ))}
    </div>
  );
}

export function PublisherRoute({ handle }: { handle: string }): ReactElement {
  const params = useSearchParams();
  const { views, catalog, catalogOn } = usePluginsArea();
  // A plugin's card, not the product's own, which would be drawn as a row.
  const claimed = useSlotEntries(MARKETPLACE_CARD_SLOT).some((entry) => !entry.fallback);
  const [answer, setAnswer] = useState<PageAnswer<CatalogPublisher> | null>(null);
  const [error, setError] = useState<CatalogReadError | null>(null);

  const load = useCallback(async () => {
    try {
      setAnswer(await fetchCatalogPublisher(handle));
      setError(null);
    } catch (err) {
      setError(err instanceof CatalogReadError ? err : new CatalogReadError('unavailable', String(err)));
    }
  }, [handle]);
  useEffect(() => { void load(); }, [load]);

  const publisher = answer?.page ?? null;
  // Their page unread, the index still says which plugins are theirs.
  const ids = new Set(publisherEntries(publisher ?? { handle, plugins: [] }, catalog.items).map((entry) => entry.id));
  const theirs = views.filter((view) => view.entry !== null && ids.has(view.id));
  const filters = readFilters(params);
  const write = (next: Partial<ListFilters>): void =>
    replaceAddress(filtersHref(publisherHref(handle), { ...filters, ...next }));
  const found = filterViews(theirs, { q: filters.q });
  const site = publisher ? publisherSiteUrl(catalog.status?.origin ?? null, publisher.handle) : null;
  const name = publisher?.displayName ?? handle;
  const waiting = !answer && !error;

  return (
    <Screen testId="publisher-page">
      <div className="mb-3">
        <AreaBackButton />
      </div>
      {waiting && <Loading />}
      {!waiting && (
        <>
          <ScreenHead
            title={t('pluginsList.publisher', { publisher: name })}
            subtitle={t('pluginsList.published', { count: theirs.length })}
          />
          <p className="m-0 mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
            <span>@{handle}</span>
            {publisher?.verified && (
              <span className="inline-flex items-center gap-1 text-success">
                <BadgeCheck className="h-3.5 w-3.5" aria-hidden />
                {t('pluginsPage.discover.publisherVerified')}
              </span>
            )}
            {publisher?.kind && <span>{publisher.kind}</span>}
            {publisher && publisher.installs !== null && <span>{t('pluginsPage.discover.publisherInstalls', { count: publisher.installs })}</span>}
          </p>
          {publisher?.bio && <p className="m-0 mt-2 max-w-[60ch] text-muted-foreground">{publisher.bio}</p>}
          {(publisher?.website || site) && (
            <p className="m-0 mt-2 flex flex-wrap gap-x-4 gap-y-1">
              {publisher?.website && (
                <a href={publisher.website} target="_blank" rel="noopener noreferrer" className={LINK}>
                  {t('pluginsPage.discover.website')}
                  <ExternalLink className="h-3 w-3" aria-hidden />
                </a>
              )}
              {site && (
                <a href={site} target="_blank" rel="noopener noreferrer" className={LINK}>
                  {t('pluginsPage.discover.onCatalogSite')}
                  <ExternalLink className="h-3 w-3" aria-hidden />
                </a>
              )}
            </p>
          )}
          {error && (
            <div className="mt-4 flex flex-wrap items-center gap-3 text-sm text-muted-foreground" role="alert" data-failure={error.failure}>
              <span>{error.message}</span>
              {error.failure !== 'off' && error.failure !== 'not_found' && (
                <Button type="button" variant="ghost" size="sm" onClick={() => { void load(); }}>
                  <RotateCw aria-hidden />
                  {t('pluginsPage.discover.retry')}
                </Button>
              )}
            </div>
          )}
          {answer?.stale && (
            <p className="m-0 mt-4 flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-[12px] text-muted-foreground" role="status">
              <CloudOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
              {t('pluginsPage.discover.pageStale', { date: formatDate(answer.fetchedAt) })}
            </p>
          )}
          <AreaNotices />
          {catalogOn && (claimed && found.length > 0
            ? <Cards views={found} />
            : (
              <PluginResults
                found={found}
                filters={filters}
                write={write}
                showCategory
                wanted=""
                nothing={t('pluginsPage.discover.publisherNone')}
              />
            ))}
        </>
      )}
    </Screen>
  );
}
