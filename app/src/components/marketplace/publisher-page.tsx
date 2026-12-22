'use client';

/**
 * A publisher's page in the app (CDC F-APP-6): who they are, as the catalog
 * says it, their plugins as the Discover tab draws them (the
 * `marketplace.card` slot), and the way out to their website and to their
 * page on the catalog's site. Nothing is loaded from either: they are links.
 */
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, BadgeCheck, CloudOff, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAreaNav } from '@/components/plugins-area/area-nav';
import { useCatalogInstall } from '@/components/catalog-install';
import { useMe } from '@/hooks/use-me';
import { actingUser } from '@/lib/auth';
import { useLicense } from '@/lib/license';
import {
  CatalogReadError,
  catalogCardData,
  catalogPluginHref,
  fetchCatalog,
  fetchCatalogPublisher,
  fetchCatalogStatus,
  publisherHref,
  type CatalogEntry,
  type CatalogPublisher,
  type PageAnswer,
} from '@/lib/marketplace';
import type { PluginPublic } from '@/lib/plugin-gallery';
import { PluginBoundary } from '@/lib/plugin-host/plugin-boundary';
import { syncClientPlugins } from '@/lib/plugin-host/loader';
import { formatDate } from '@/lib/intl';
import { t } from '@/lib/i18n';
import { MarketplaceCardHost } from './marketplace-card';
import type { MarketplaceCardValue } from './marketplace-context';

type Loaded = {
  answer: PageAnswer<CatalogPublisher>;
  entries: CatalogEntry[];
  installed: PluginPublic[];
  origin: string | null;
};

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

async function readInstalled(): Promise<PluginPublic[]> {
  const response = await fetch('/api/ui/plugins', { cache: 'no-store' }).catch(() => null);
  if (!response?.ok) return [];
  const data = await response.json().catch(() => null) as { plugins?: PluginPublic[] } | null;
  return data?.plugins ?? [];
}

export function PublisherRoute({ handle }: { handle: string }): ReactElement {
  const router = useRouter();
  const { back } = useAreaNav();
  const licence = useLicense();
  const canInstall = actingUser(useMe())?.is_superadmin === true && licence?.capabilities?.plugins !== 'fixed';
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<CatalogReadError | null>(null);

  const load = useCallback(async () => {
    try {
      const answer = await fetchCatalogPublisher(handle);
      const [listing, installed, status] = await Promise.all([
        fetchCatalog().catch(() => null),
        readInstalled(),
        fetchCatalogStatus().catch(() => null),
      ]);
      setLoaded({ answer, entries: listing ? publisherEntries(answer.page, listing.items) : [], installed, origin: status?.origin ?? null });
      setError(null);
    } catch (err) {
      setError(err instanceof CatalogReadError ? err : new CatalogReadError('unavailable', String(err)));
    }
  }, [handle]);

  useEffect(() => { void load(); }, [load]);
  const { start, staging, dialog } = useCatalogInstall({ onInstalled: async () => { await Promise.all([load(), syncClientPlugins().catch(() => {})]); } });

  const cards = useMemo(() => {
    if (!loaded) return [];
    const byId = new Map(loaded.installed.map((plugin) => [plugin.id, plugin]));
    return loaded.entries.map((entry): MarketplaceCardValue => {
      const local = byId.get(entry.id) ?? null;
      const update = local?.update ? { version: local.update.version } : null;
      const card = catalogCardData(entry, local, update);
      const state = card.catalogState ?? 'available';
      return {
        entry,
        card,
        state,
        installedVersion: local?.version ?? null,
        href: catalogPluginHref(entry.id),
        publisherHref: publisherHref(entry.publisher),
        open: () => router.push(catalogPluginHref(entry.id)),
        install: canInstall && state === 'available' ? () => { void start(entry.id); } : null,
        installing: staging === entry.id,
      };
    });
  }, [loaded, canInstall, router, start, staging]);

  const publisher = loaded?.answer.page ?? null;
  const site = publisher ? publisherSiteUrl(loaded?.origin ?? null, publisher.handle) : null;

  return (
    <div className="px-6 pt-5 pb-8" data-testid="publisher-page">
      <Button type="button" variant="ghost" size="sm" className="-ml-2 text-muted-foreground" onClick={back}>
        <ArrowLeft aria-hidden />
        {t('pluginsPlugin.back')}
      </Button>
      {!loaded && !error && <p className="mt-6 text-sm text-muted-foreground">{t('common.loading')}</p>}
      {error && <p className="mt-6 text-sm text-muted-foreground" role="alert" data-failure={error.failure}>{error.message}</p>}
      {publisher && loaded && (
        <div className="mx-auto mt-3 flex max-w-5xl flex-col gap-5">
          <header className="flex flex-col gap-1.5">
            <h1 className="m-0 flex items-center gap-2 text-[22px] font-semibold -tracking-[0.01em]">
              {publisher.displayName}
              {publisher.verified && (
                <span role="img" aria-label={t('pluginsPage.discover.publisherVerified')} title={t('pluginsPage.discover.publisherVerified')}>
                  <BadgeCheck className="h-5 w-5 text-emerald-600 dark:text-emerald-400" aria-hidden />
                </span>
              )}
            </h1>
            <p className="m-0 text-[12.5px] text-muted-foreground">
              {[`@${publisher.handle}`, publisher.kind, publisher.installs !== null ? t('pluginsPage.discover.publisherInstalls', { count: publisher.installs }) : null]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {publisher.bio && <p className="m-0 max-w-2xl text-sm text-muted-foreground">{publisher.bio}</p>}
            {(publisher.website || site) && (
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                {publisher.website && (
                  <a href={publisher.website} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[12.5px] text-primary underline-offset-4 hover:underline">
                    {t('pluginsPage.discover.website')}
                    <ExternalLink className="h-3 w-3" aria-hidden />
                  </a>
                )}
                {site && (
                  <a href={site} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[12.5px] text-primary underline-offset-4 hover:underline">
                    {t('pluginsPage.discover.onCatalogSite')}
                    <ExternalLink className="h-3 w-3" aria-hidden />
                  </a>
                )}
              </div>
            )}
          </header>
          {loaded.answer.stale && (
            <p className="m-0 flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-[12px] text-muted-foreground" role="status">
              <CloudOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
              {t('pluginsPage.discover.pageStale', { date: formatDate(loaded.answer.fetchedAt) })}
            </p>
          )}
          <section className="flex flex-col gap-3">
            <h2 className="m-0 text-[12px] font-medium text-muted-foreground">{t('pluginsPage.discover.publisherPlugins', { count: cards.length })}</h2>
            {cards.length === 0
              ? <p className="m-0 text-sm text-muted-foreground">{t('pluginsPage.discover.publisherNone')}</p>
              : (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
                  {cards.map((value) => (
                    <PluginBoundary key={value.entry.id} pluginId={value.entry.id}>
                      <MarketplaceCardHost value={value} />
                    </PluginBoundary>
                  ))}
                </div>
              )}
          </section>
        </div>
      )}
      {dialog}
    </div>
  );
}
