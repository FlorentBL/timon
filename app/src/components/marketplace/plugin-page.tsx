'use client';

/**
 * A plugin's page in the app (CDC F-APP-5): what the catalog says of it, its
 * README, its permissions in plain words, its versions, and the one gesture
 * that fits where it stands here: Install, Update, or nothing; Revert when
 * this machine kept the previous version. No price, nothing to buy: the
 * catalog is free.
 *
 * Three layers, as for every replaceable surface:
 *  - `MarketplacePluginRoute` reads the daemon and holds the gestures;
 *  - `MarketplacePageHost` puts them in context and paints the
 *    `marketplace.page` slot's occupant;
 *  - `ProductMarketplacePage`, the default occupant, draws the page and paints
 *    the `marketplace.plugin.section` blocks plugins add beside the README.
 *
 * Nothing on the page comes from an address of the catalog: the icon the page
 * names is not loaded, and the README's images are dropped by the sanitizer.
 */
import { useCallback, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowLeft, Blocks, CloudOff, ExternalLink, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useCatalogInstall } from '@/components/catalog-install';
import { CatalogPermissionLines, CatalogTrustBadge } from '@/components/plugin-install-catalog';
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
  refusalText,
  rollbackPlugin,
  type CatalogEntry,
  type CatalogPluginAnswer,
  type CatalogVersion,
  type UpdateListing,
} from '@/lib/marketplace';
import type { PluginPublic } from '@/lib/plugin-gallery';
import { syncClientPlugins } from '@/lib/plugin-host/loader';
import { renderSlotEntries, SlotSingle, useSlotEntries } from '@/lib/plugin-host/render';
import { MARKETPLACE_PAGE_SLOT, MARKETPLACE_SECTION_SLOT } from '@/lib/plugin-host/slots';
import { formatBytes, formatDate, formatNumber } from '@/lib/intl';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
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
  const router = useRouter();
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
      back: () => router.push('/plugins?v=discover'),
    };
  }, [id, loaded, error, canManage, reverting, staging, start, startUpdate, revert, router]);

  return (
    <>
      <MarketplacePageHost value={value} />
      {dialog}
    </>
  );
}

export function MarketplacePageHost({ value }: { value: MarketplacePageValue }): ReactElement {
  const claimed = useSlotEntries(MARKETPLACE_PAGE_SLOT).length > 0;
  return (
    <MarketplacePageProvider value={value}>
      {claimed ? <SlotSingle name={MARKETPLACE_PAGE_SLOT} /> : <ProductMarketplacePage />}
    </MarketplacePageProvider>
  );
}

/** A section of the side column: a short label over a card lighter than the page. */
function Island({ label, children, testId }: { label: string; children: ReactNode; testId?: string }): ReactElement {
  return (
    <section className="flex flex-col gap-2" data-testid={testId}>
      <h2 className="m-0 text-[12px] font-medium text-muted-foreground">{label}</h2>
      <div className="rounded-xl bg-card px-4 py-3">{children}</div>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1 text-[12.5px]">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate text-right tabular-nums">{children}</span>
    </div>
  );
}

function OutLink({ href, children }: { href: string; children: ReactNode }): ReactElement {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[12.5px] text-primary underline-offset-4 hover:underline">
      {children}
      <ExternalLink className="h-3 w-3" aria-hidden />
    </a>
  );
}

/** The page's one gesture, from where the plugin stands here. */
function PrimaryAction({ page }: { page: MarketplacePageValue }): ReactElement | null {
  const busy = page.busy === 'install' || page.busy === 'update';
  if (page.state === 'installed') {
    return <span className="rounded-md bg-foreground/[0.06] px-2.5 py-1 text-[12px] font-medium text-muted-foreground" data-testid="page-installed">{t('pluginsPage.discover.installedVersion', { version: page.installedVersion ?? '' })}</span>;
  }
  if (!page.canManage || page.state === 'refused' || page.state === null) return null;
  const isUpdate = page.state === 'update';
  return (
    <Button type="button" size="sm" disabled={busy} onClick={isUpdate ? page.updateNow : page.install} data-testid={isUpdate ? 'page-update' : 'page-install'}>
      {busy && <Loader2 className="animate-spin" aria-hidden />}
      {isUpdate ? t('pluginsPage.discover.updateTo', { version: page.update?.version ?? '' }) : t('pluginsPage.discover.install')}
    </Button>
  );
}

/** The default occupant of `marketplace.page`: no props, it reads `useMarketplacePage()`. */
export function ProductMarketplacePage(): ReactElement | null {
  const page = useMarketplacePage();
  const sections = useSlotEntries(MARKETPLACE_SECTION_SLOT);
  if (!page) return null;
  const { plugin, entry } = page;
  const offered = entry ?? null;
  const refused = page.state === 'refused' && offered?.refusal ? offered.refusal : null;

  return (
    <div className="relative z-[1] h-full overflow-auto px-6 pt-5 pb-8" data-testid="marketplace-page" data-state={page.state ?? 'unknown'}>
      <Button type="button" variant="ghost" size="sm" className="-ml-2 text-muted-foreground" onClick={page.back}>
        <ArrowLeft aria-hidden />
        {t('pluginsPage.discover.back')}
      </Button>

      {page.loading && <p className="mt-6 text-sm text-muted-foreground">{t('common.loading')}</p>}
      {page.error && (
        <p className="mt-6 text-sm text-muted-foreground" role="alert" data-testid="page-error" data-failure={page.error.failure}>{page.error.message}</p>
      )}

      {plugin && (
        <div className="mx-auto mt-3 flex max-w-5xl flex-col gap-5">
          <header className="flex flex-wrap items-start gap-4">
            <div className="flex size-14 shrink-0 items-center justify-center rounded-xl bg-card" aria-hidden>
              <Blocks className="h-7 w-7 text-muted-foreground/60" />
            </div>
            <div className="min-w-0 flex-1">
              <h1 className="m-0 text-[22px] font-semibold -tracking-[0.01em]">{plugin.label}</h1>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-muted-foreground">
                {page.publisherHref
                  ? <Link href={page.publisherHref} className="text-foreground underline-offset-4 hover:underline">{t('pluginsPage.catalog.publisher', { publisher: plugin.publisher.displayName })}</Link>
                  : <span>{t('pluginsPage.catalog.publisher', { publisher: plugin.publisher.displayName })}</span>}
                <CatalogTrustBadge trust={plugin.trust} />
                {offered && <span className="tabular-nums">{offered.version}</span>}
              </div>
              {plugin.description && <p className="m-0 mt-2 max-w-2xl text-sm text-muted-foreground">{plugin.description}</p>}
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <PrimaryAction page={page} />
              {page.update?.consent === 'required' && (
                <span className="text-[11.5px] text-amber-700 dark:text-amber-400">{t('pluginsPage.discover.updateAsksMore')}</span>
              )}
            </div>
          </header>

          {page.stale && (
            <p className="m-0 flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-[12px] text-muted-foreground" role="status" data-testid="page-stale">
              <CloudOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
              {t('pluginsPage.discover.pageStale', { date: page.fetchedAt ? formatDate(page.fetchedAt) : '' })}
            </p>
          )}
          {refused && (
            <p
              className={cn('m-0 rounded-lg px-3 py-2 text-[12.5px]', refused.code === 'revoked' ? 'bg-destructive/10 text-destructive' : 'bg-amber-500/10 text-amber-700 dark:text-amber-400')}
              role="status"
              title={refused.message}
              data-testid="page-refused"
              data-code={refused.code}
            >
              {refusalText(refused)}
            </p>
          )}
          {page.rollback && page.canManage && (
            <p className="m-0 flex flex-wrap items-center gap-x-2 text-[12.5px] text-muted-foreground" data-testid="page-rollback">
              {t('pluginsPage.discover.previousKept', { version: page.rollback })}
              <button
                type="button"
                className="text-primary underline-offset-4 hover:underline disabled:opacity-50"
                disabled={page.busy === 'rollback'}
                onClick={page.revert}
              >
                {t('pluginsPage.discover.revert', { version: page.rollback })}
              </button>
            </p>
          )}

          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
            <div className="min-w-0">
              {page.readme
                ? (
                  <div
                    data-testid="page-readme"
                    className="chat-bubble rounded-xl bg-card px-6 py-5 text-[13.5px] [&_a]:break-words [&_pre]:max-w-full [&_pre]:overflow-x-auto"
                    // Sanitised twice: by the site, then here (`readmeHtml`), which loads nothing from elsewhere.
                    dangerouslySetInnerHTML={{ __html: page.readme.html }}
                  />
                )
                : <p className="m-0 rounded-xl bg-card px-6 py-5 text-sm text-muted-foreground">{t('pluginsPage.discover.noReadme')}</p>}
            </div>
            <aside className="flex min-w-0 flex-col gap-5">
              <Island label={t('pluginsPage.catalog.permissionsTitle')} testId="page-permissions">
                <CatalogPermissionLines permissions={offered?.permissions ?? plugin.permissions} sensitive={[]} />
              </Island>
              <Island label={t('pluginsPage.discover.details')}>
                {offered && <Fact label={t('pluginsPage.discover.version')}>{offered.version}</Fact>}
                {page.installedVersion && <Fact label={t('pluginsPage.discover.installedLabel')}>{page.installedVersion}</Fact>}
                {offered && <Fact label={t('pluginsPage.discover.published')}>{formatDate(offered.publishedAt)}</Fact>}
                {offered && <Fact label={t('pluginsPage.discover.size')}>{formatBytes(offered.size)}</Fact>}
                {plugin.license && <Fact label={t('pluginsPage.discover.license')}>{plugin.license}</Fact>}
                {plugin.installs !== null && <Fact label={t('pluginsPage.discover.installs')}>{formatNumber(plugin.installs)}</Fact>}
                {(plugin.homepage || plugin.repository || plugin.support) && (
                  <div className="flex flex-wrap gap-x-3 gap-y-1 pt-2">
                    {plugin.homepage && <OutLink href={plugin.homepage}>{t('pluginsPage.discover.homepage')}</OutLink>}
                    {plugin.repository && <OutLink href={plugin.repository}>{t('pluginsPage.discover.repository')}</OutLink>}
                    {plugin.support && <OutLink href={plugin.support}>{t('pluginsPage.discover.support')}</OutLink>}
                  </div>
                )}
              </Island>
              {page.versions.length > 0 && (
                <Island label={t('pluginsPage.discover.versions')}>
                  {page.versions.slice(0, 6).map((version) => (
                    <Fact key={version.version} label={version.version}>
                      {version.yanked ? t('pluginsPage.discover.withdrawn') : formatDate(version.publishedAt)}
                    </Fact>
                  ))}
                </Island>
              )}
              {sections.length > 0 && (
                <div className="flex flex-col gap-5" data-slot-region={MARKETPLACE_SECTION_SLOT}>{renderSlotEntries(sections)}</div>
              )}
            </aside>
          </div>
        </div>
      )}
    </div>
  );
}
