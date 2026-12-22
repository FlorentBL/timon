'use client';

/**
 * The gallery's Discover tab (CDC F-APP-4): the plugins of the catalog, read
 * from the daemon's signed index, searched on this machine (nothing typed
 * leaves it), filtered by trust and by where each stands here. Each card is
 * the `marketplace.card` slot's occupant; a click leads to the plugin's page,
 * and a plugin not installed yet gets an Install icon button.
 *
 * Offline, or with an index past its date, the tab still lists what this
 * machine kept, and says so. An index never read and an empty catalog read
 * differently: the first is a wait, the second a fact.
 */
import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import { CloudOff, RotateCw, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCatalogInstall } from '@/components/catalog-install';
import { PluginBoundary } from '@/lib/plugin-host/plugin-boundary';
import {
  CATALOG_TRUSTS,
  CatalogReadError,
  catalogCardData,
  catalogIsStale,
  catalogPluginHref,
  catalogState,
  fetchCatalog,
  fetchCatalogStatus,
  matchesCatalogFilter,
  publisherHref,
  type CatalogEntry,
  type CatalogFilter,
  type CatalogListing,
  type MarketplaceStatus,
} from '@/lib/marketplace';
import type { PluginPublic } from '@/lib/plugin-gallery';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { MarketplaceCardHost } from './marketplace-card';
import type { MarketplaceCardValue } from './marketplace-context';

const STATES = ['all', 'available', 'installed', 'update'] as const;

export type DiscoverTabProps = {
  /** The local gallery's list, to tell what is installed and what has an update. */
  installed: readonly PluginPublic[] | null;
  /** A superadmin signed in to the app, with a licence that lets the gallery change. */
  canInstall: boolean;
  onInstalled: () => Promise<void>;
};

type Loaded = { status: MarketplaceStatus; listing: CatalogListing };

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }): ReactElement {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onClick}
      className={cn(
        'rounded-md border border-transparent bg-muted/30 px-2 py-0.5 text-[11.5px] font-medium text-muted-foreground transition-all',
        on ? 'ring-1 ring-current' : 'opacity-60 hover:opacity-100',
      )}
    >
      {children}
    </button>
  );
}

/** What the catalog's cards are painted from: pure, so the states are tested without a browser. */
export function discoverCards(
  items: readonly CatalogEntry[],
  installed: readonly PluginPublic[] | null,
  filter: CatalogFilter,
): Array<{ entry: CatalogEntry; installed: PluginPublic | null; update: { version: string } | null }> {
  const byId = new Map((installed ?? []).map((plugin) => [plugin.id, plugin]));
  return items.flatMap((entry) => {
    const local = byId.get(entry.id) ?? null;
    const update = local?.update ? { version: local.update.version } : null;
    return matchesCatalogFilter(entry, catalogState(entry, local, update), filter) ? [{ entry, installed: local, update }] : [];
  });
}

export function DiscoverTab({ installed, canInstall, onInstalled }: DiscoverTabProps): ReactElement {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<CatalogFilter>({ trust: 'all', state: 'all' });
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<CatalogReadError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { start, staging, dialog } = useCatalogInstall({ onInstalled });

  const load = useCallback(async (q: string, signal: { cancelled: boolean }) => {
    try {
      const [status, listing] = await Promise.all([fetchCatalogStatus(), fetchCatalog({ q })]);
      if (signal.cancelled) return;
      setLoaded({ status, listing });
      setError(null);
    } catch (err) {
      if (signal.cancelled) return;
      setError(err instanceof CatalogReadError ? err : new CatalogReadError('unavailable', String(err)));
    }
  }, []);

  useEffect(() => {
    const signal = { cancelled: false };
    // The search runs on the daemon's index: a short pause spares it a request per key.
    const timer = setTimeout(() => { void load(query, signal); }, query ? 250 : 0);
    return () => { signal.cancelled = true; clearTimeout(timer); };
  }, [load, query, attempt]);

  const cards = useMemo(
    () => (loaded ? discoverCards(loaded.listing.items, installed, filter) : []),
    [loaded, installed, filter],
  );

  const neverRead = loaded !== null && loaded.status.index.seq === null;
  const empty = loaded !== null && !neverRead && loaded.listing.total === 0 && !query.trim();

  return (
    <div className="mt-5 flex flex-col gap-3" data-testid="discover-tab">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label={t('pluginsPage.discover.trustLabel')}>
          <Chip on={filter.trust === 'all'} onClick={() => setFilter((f) => ({ ...f, trust: 'all' }))}>{t('pluginsPage.typesAll')}</Chip>
          {CATALOG_TRUSTS.map((trust) => (
            <Chip key={trust} on={filter.trust === trust} onClick={() => setFilter((f) => ({ ...f, trust }))}>
              {t(`pluginsPage.catalog.trust.${trust}`)}
            </Chip>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label={t('pluginsPage.discover.stateLabel')}>
          {STATES.filter((state) => state !== 'all').map((state) => (
            <Chip key={state} on={filter.state === state} onClick={() => setFilter((f) => ({ ...f, state: f.state === state ? 'all' : state }))}>
              {t(`pluginsPage.discover.state.${state}`)}
            </Chip>
          ))}
        </div>
        <div className="relative ml-auto w-56 shrink-0">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('pluginsPage.discover.searchPlaceholder')}
            aria-label={t('pluginsPage.discover.searchPlaceholder')}
            maxLength={100}
            className="border-transparent bg-foreground/[0.05] pl-8 shadow-none focus-visible:border-ring/60"
          />
        </div>
      </div>

      {loaded && catalogIsStale(loaded.status) && !neverRead && (
        <p className="m-0 flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-[12px] text-muted-foreground" role="status" data-testid="discover-stale">
          <CloudOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {t(loaded.status.online ? 'pluginsPage.discover.stale' : 'pluginsPage.discover.offline')}
        </p>
      )}

      {error && (
        <div className="mt-2 flex flex-wrap items-center gap-3 text-sm text-muted-foreground" role="alert" data-testid="discover-error" data-failure={error.failure}>
          <span>{error.message}</span>
          {error.failure !== 'off' && (
            <Button type="button" variant="ghost" size="sm" onClick={() => setAttempt((n) => n + 1)}>
              <RotateCw aria-hidden />
              {t('pluginsPage.discover.retry')}
            </Button>
          )}
        </div>
      )}
      {!error && loaded === null && <p className="mt-3 text-sm text-muted-foreground">{t('common.loading')}</p>}
      {!error && neverRead && (
        <p className="mt-3 text-sm text-muted-foreground" data-testid="discover-never-read">
          {t(loaded.status.online ? 'pluginsPage.discover.notReadYet' : 'pluginsPage.discover.notReadOffline')}
        </p>
      )}
      {!error && empty && <p className="mt-3 text-sm text-muted-foreground" data-testid="discover-empty">{t('pluginsPage.discover.empty')}</p>}
      {!error && loaded && !neverRead && !empty && cards.length === 0 && (
        <p className="mt-3 text-sm text-muted-foreground">{t('pluginsPage.noMatch')}</p>
      )}
      {!error && cards.length > 0 && (
        <div className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
          {cards.map(({ entry, installed: local, update }) => {
            const card = catalogCardData(entry, local, update);
            const state = card.catalogState ?? 'available';
            const value: MarketplaceCardValue = {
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
            return (
              <PluginBoundary key={entry.id} pluginId={entry.id}>
                <MarketplaceCardHost value={value} />
              </PluginBoundary>
            );
          })}
        </div>
      )}
      {dialog}
    </div>
  );
}
