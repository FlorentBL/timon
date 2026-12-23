'use client';

/**
 * THE page of a plugin, whether the catalog lists it, this machine has it, or
 * both: header with its one main action and its switch, warnings, then tabs
 * held in the address. `page` is the catalog's half (`useMarketplacePage`),
 * `null` for a plugin the catalog does not know; this machine's half comes
 * from the area and `PluginViewContext`. Without either, the parts that need
 * it are simply not there.
 */
import { useContext, useEffect, useState, type ReactElement, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { ArrowLeft, CloudOff, ExternalLink, Loader2, TriangleAlert } from 'lucide-react';
import { BRAND_COLORS, BrandMark } from '@/components/brand-mark';
import { VoiceDestinationLines } from '@/components/dictation/voice-destination-lines';
import { Picto } from '@/components/picto';
import type { MarketplacePageValue } from '@/components/marketplace/marketplace-context';
import { CatalogPermissionLines, CatalogTrustBadge } from '@/components/plugin-install-catalog';
import { PluginKindBadge } from '@/components/plugin-kind-badge';
import { PluginTeamMembers } from '@/components/plugin-team-installations';
import { useOptionalPluginsArea, type PluginsArea } from '@/components/plugins-area/area-data';
import { AreaBackButton } from '@/components/plugins-area/area-nav';
import { PluginBrings } from '@/components/plugins-area/brings';
import { PluginCover, type CoverSource } from '@/components/plugins-area/cover';
import { HeadingBar, TileOnCover } from '@/components/plugins-area/cover-heading';
import { CATEGORY_ICONS, PluginTile, RowList } from '@/components/plugins-area/pieces';
import { ProGate, ProUpgradeActions, useProStanding } from '@/components/plugins-area/pro-actions';
import { ProBadge } from '@/components/plugins-area/pro-badge';
import { replaceAddress } from '@/components/plugins-area/screen-parts';
import { DirectoryAction, EnableSwitch, ViewRow } from '@/components/plugins-area/view-row';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatBytes, formatDate } from '@/lib/intl';
import { t } from '@/lib/i18n';
import { refusalText } from '@/lib/marketplace';
import { CATEGORY_HUES } from '@/lib/plugin-categories';
import { blockedTone, containedEntries } from '@/lib/plugin-gallery';
import { renderSlotEntries, useSlotEntries } from '@/lib/plugin-host/render';
import { MARKETPLACE_SECTION_SLOT } from '@/lib/plugin-host/slots';
import { directoryViews, sortViews, type PluginView } from '@/lib/plugin-view';
import { categoryHref } from '@/lib/plugins-routes';
import { useTeamAgents } from '@/lib/team-packs';
import { cn } from '@/lib/utils';
import { PluginMediaContext, PluginViewContext } from './context';
import { Gallery } from './gallery';
import { pageModel, primaryAction, type PageModel } from './model';
import { PermissionsTab } from './permissions-tab';
import { pluginPlaces } from './places';
import { SettingsTab } from './settings-tab';
import { VersionsTab } from './versions-tab';
import { WhereItAppears } from './where-it-appears';

export const PAGE_TABS = ['overview', 'settings', 'permissions', 'versions'] as const;
export type PageTab = (typeof PAGE_TABS)[number];

/** `?tab=` names the tab; `?sheet=1` (a notification) leads where rights are given. */
export function tabFromAddress(params: { get(name: string): string | null } | null): PageTab {
  const asked = params?.get('tab') as PageTab | null | undefined;
  if (asked && PAGE_TABS.includes(asked)) return asked;
  return params?.get('sheet') === '1' ? 'permissions' : 'overview';
}

function useTab(): [PageTab, (tab: PageTab) => void] {
  const params = useSearchParams();
  const pathname = usePathname();
  const asked = tabFromAddress(params);
  const [tab, setTab] = useState(asked);
  useEffect(() => { setTab(asked); }, [asked]);
  return [tab, (next) => {
    setTab(next);
    if (pathname) replaceAddress(next === 'overview' ? pathname : `${pathname}?tab=${next}`);
  }];
}

function Note({ children, tone = 'amber', testId, ...data }: {
  children: ReactNode;
  tone?: 'amber' | 'red' | 'plain';
  testId?: string;
  title?: string;
  'data-code'?: string;
}): ReactElement {
  const Icon = testId === 'page-stale' ? CloudOff : TriangleAlert;
  return (
    <p
      className={cn(
        'm-0 flex gap-2.5 rounded-2xl px-3.5 py-3 text-[13.5px]',
        tone === 'red' ? 'bg-destructive/10 text-destructive' : tone === 'amber' ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400' : 'bg-card text-muted-foreground',
      )}
      role="status"
      data-testid={testId}
      {...data}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** Community code, a missing signature, a refusal, a copy kept offline. */
function Warnings({ model, page, view, unread }: {
  model: PageModel;
  page: MarketplacePageValue | null;
  view: PluginView | null;
  /** The catalog's page of an installed plugin could not be read. */
  unread: string | null;
}): ReactElement {
  const installed = model.installed;
  const refused = page?.state === 'refused' ? page.entry?.refusal ?? null : null;
  const unsigned = installed?.source === 'third-party' && !installed.builtin && installed.signed === false;
  return (
    <>
      {unread && <Note tone="plain" testId="page-unread">{unread}</Note>}
      {page?.stale && (
        <Note tone="plain" testId="page-stale">{t('pluginsPage.discover.pageStale', { date: page.fetchedAt ? formatDate(page.fetchedAt) : '' })}</Note>
      )}
      {refused && (
        <Note tone={refused.code === 'revoked' ? 'red' : 'amber'} testId="page-refused" title={refused.message} data-code={refused.code}>
          {refusalText(refused)}
        </Note>
      )}
      {view?.installed && view.refusal && !unsigned && (
        <p className={cn('m-0 rounded-2xl px-3.5 py-3 text-[13.5px]', blockedTone(view))} role="status" data-testid="page-blocked">{view.refusal}</p>
      )}
      {model.trust === 'community' && !refused && <Note testId="page-community">{t('pluginsPage.catalog.trustHint.community')}</Note>}
      {unsigned && (
        <Note testId="page-unsigned">
          {t('pluginsPlugin.warnings.unsigned')}
          {/* The daemon's reason for not loading it is about the same missing signature: one block, not two. */}
          {view?.refusal && <span className="mt-1 block opacity-80" data-testid="page-blocked">{view.refusal}</span>}
        </Note>
      )}
      {view?.card.awaitingApproval && (
        <Note testId="page-awaiting">{t(view.card.builtin ? 'pluginsPage.awaitingApprovalBuiltinHint' : 'pluginsPage.awaitingApprovalHint')}</Note>
      )}
      {view?.card.note && <Note tone="plain">{view.card.note}</Note>}
    </>
  );
}

function Actions({ model, page, view, area }: {
  model: PageModel;
  page: MarketplacePageValue | null;
  view: PluginView | null;
  area: PluginsArea | null;
}): ReactElement {
  const canManage = page ? page.canManage : area?.canInstall === true;
  const action = primaryAction(model, page, canManage);
  const reading = page ? page.busy === 'install' || page.busy === 'update' : area?.staging === model.id;
  return (
    <div className="flex shrink-0 flex-col items-end gap-1.5 max-[680px]:items-start">
      <div className="flex flex-wrap items-center gap-4">
        {action === 'open' && model.route && (
          <Button asChild size="lg">
            <Link href={model.route} data-testid="page-open">{t('pluginsPlugin.open', { name: model.name })}</Link>
          </Button>
        )}
        {(action === 'install' || action === 'update') && (
          <Button
            type="button"
            size="lg"
            disabled={reading}
            onClick={action === 'install' ? page?.install : page?.update ? page.updateNow : () => area?.update(model.id)}
            data-testid={action === 'update' ? 'page-update' : 'page-install'}
          >
            {reading && <Loader2 className="animate-spin" aria-hidden />}
            {action === 'update' && model.update ? t('pluginsPage.discover.updateTo', { version: model.update.version }) : t('pluginsPage.discover.install')}
          </Button>
        )}
        {area && view?.installed && (
          <span className="flex items-center gap-2 text-[13px] text-muted-foreground" data-testid="page-switch">
            {!view.card.locked && t(view.card.enabled ? 'pluginsPlugin.active' : 'pluginsArea.pieces.disabled')}
            <EnableSwitch view={view} />
          </span>
        )}
      </div>
      {model.update?.asksMore && (
        <span className="text-[12px] text-amber-700 dark:text-amber-400">{t('pluginsPage.discover.updateAsksMore')}</span>
      )}
    </div>
  );
}

/** A Pro plugin not installed here: without a licence, the offers and the key stand where Install would. */
function ProActions(props: Parameters<typeof Actions>[0]): ReactElement | null {
  const standing = useProStanding();
  if (standing.licensed === null) return null;
  return standing.licensed ? <Actions {...props} /> : <ProUpgradeActions standing={standing} />;
}

function PageGate({ view }: { view: PluginView | null }): ReactElement | null {
  return <ProGate standing={useProStanding()} refused={view?.installed?.reason === 'skipped:unlicensed'} />;
}

/** The mark of the banner's watermark: what the tile shows, on its own. */
function coverMark(model: PageModel): ReactElement {
  if (model.brand) return <BrandMark brand={model.brand} className="size-full" />;
  // A file of the daemon (`/api/ui/…`), which next/image would only proxy again.
  // eslint-disable-next-line @next/next/no-img-element
  if (model.imageUrl) return <img src={model.imageUrl} alt="" className="size-full rounded-[26%] object-cover" />;
  if (model.iconUrl) return <Picto icon={model.iconUrl} className="size-full" />;
  const Icon = CATEGORY_ICONS[model.category];
  return <Icon className="size-full" strokeWidth={1.1} />;
}

function coverSource(model: PageModel, view: PluginView | null): CoverSource {
  return {
    kind: 'plugin',
    id: model.id,
    name: model.name,
    imageUrl: model.coverUrl,
    palette: model.palette,
    logo: model.brand ? BRAND_COLORS[model.brand] : undefined,
    // A module of the product wears a one-ink glyph, not a logo: its category speaks.
    svgs: view?.bundled ? [] : [model.imageUrl, model.iconUrl],
    hue: CATEGORY_HUES[model.category],
    mark: coverMark(model),
  };
}

function Header({ model, page, view, area }: Parameters<typeof Actions>[0]): ReactElement {
  return (
    <div>
      <PluginCover source={coverSource(model, view)} />
      <HeadingBar>
        <TileOnCover>
          <PluginTile value={{ id: model.id, name: model.name, category: model.category, brand: model.brand, iconUrl: model.iconUrl, imageUrl: model.imageUrl, size: 'lg' }} />
        </TileOnCover>
        {/* The basis sends the actions to the next line before the name has to fold. */}
        <div className="min-w-0 flex-1 basis-[200px] pt-11">
          <h1 className="m-0 flex flex-wrap items-center gap-3 text-[30px] font-semibold leading-tight -tracking-[0.018em] max-[680px]:text-[24px]">
            {model.name}
            {model.pro && <ProBadge />}
          </h1>
          <p className="m-0 mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px] text-muted-foreground">
            {model.publisher && (model.publisherHref
              ? <Link href={model.publisherHref} className="text-foreground underline-offset-4 hover:underline">{t('pluginsPage.catalog.publisher', { publisher: model.publisher })}</Link>
              : <span>{t('pluginsPage.catalog.publisher', { publisher: model.publisher })}</span>)}
            {model.trust && <CatalogTrustBadge trust={model.trust} plain />}
            {model.installs !== null && <span className="tabular-nums">{t('pluginsArea.pieces.installs', { count: model.installs })}</span>}
          </p>
        </div>
        <div className="pt-11 max-[680px]:w-full max-[680px]:pt-0">
          {model.pro && !model.present
            ? <ProActions model={model} page={page} view={view} area={area} />
            : <Actions model={model} page={page} view={view} area={area} />}
        </div>
      </HeadingBar>
    </div>
  );
}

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
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 break-words text-right tabular-nums">{children}</span>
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

/** Manifest words: slot names, places a plugin declares. */
function Identifiers({ values }: { values: readonly string[] }): ReactElement {
  return (
    <span className="flex flex-wrap justify-end gap-1">
      {values.map((value) => (
        <span /* code-font: manifest identifier */ key={value} className="break-all rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">{value}</span>
      ))}
    </span>
  );
}

function Aside({ model, page, view, tab, onTab }: {
  model: PageModel;
  page: MarketplacePageValue | null;
  view: PluginView | null;
  tab: PageTab;
  onTab: (tab: PageTab) => void;
}): ReactElement {
  const sections = useSlotEntries(MARKETPLACE_SECTION_SLOT);
  const plugin = page?.plugin ?? null;
  const entry = page?.entry ?? view?.entry ?? null;
  const declares = Object.entries(model.declares).map(([name, mode]) => `${name} (${mode})`);
  const inserts = [...model.slots, ...(model.route ? [model.route] : [])];
  return (
    <aside className="flex min-w-0 flex-col gap-5">
      {/* A module of the product asks nothing: its card is not there at all. */}
      {tab !== 'permissions' && !view?.bundled && (
        <Island label={t('pluginsPlugin.permissions.summary')} testId="page-permissions">
          <CatalogPermissionLines permissions={model.permissions} sensitive={model.sensitive} />
          {model.permissions.length > 0 && (
            <button type="button" className="mt-2 text-[12.5px] text-primary underline-offset-4 hover:underline" onClick={() => onTab('permissions')}>
              {t('pluginsPlugin.permissions.all')}
            </button>
          )}
        </Island>
      )}
      <Island label={t('pluginsPage.discover.details')}>
        {model.offeredVersion && <Fact label={t('pluginsPage.discover.version')}>{model.offeredVersion}</Fact>}
        {model.installedVersion && <Fact label={t('pluginsPage.discover.installedLabel')}>{model.installedVersion}</Fact>}
        {entry && <Fact label={t('pluginsPage.discover.published')}>{formatDate(entry.publishedAt)}</Fact>}
        {entry && <Fact label={t('pluginsPage.discover.size')}>{formatBytes(entry.size)}</Fact>}
        {plugin?.license && <Fact label={t('pluginsPage.discover.license')}>{plugin.license}</Fact>}
        {!view?.bundled && (
          <Fact label={t('pluginsPlugin.category')}>
            <Link href={categoryHref(model.category)} className="text-primary underline-offset-4 hover:underline">{t(`pluginsArea.categories.${model.category}.name`)}</Link>
          </Fact>
        )}
        <Fact label={t('pluginsPlugin.identifier')}><Identifiers values={[model.id]} /></Fact>
        {inserts.length > 0 && <Fact label={t('pluginsPage.inserts')}><Identifiers values={inserts} /></Fact>}
        {declares.length > 0 && <Fact label={t('pluginsPage.declares')}><Identifiers values={declares} /></Fact>}
        {model.modifies.length > 0 && <Fact label={t('pluginsPage.modifies')}><Identifiers values={model.modifies} /></Fact>}
        {(model.kinds.length > 0 || view?.card.tier) && (
          <div className="flex flex-wrap gap-1.5 pt-2">
            {model.kinds.map((kind) => <PluginKindBadge key={kind} kind={kind} />)}
            {view?.card.tier && <span className="rounded-md bg-foreground/[0.06] px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{t(`pluginsPage.tier.${view.card.tier}`)}</span>}
          </div>
        )}
      </Island>
      {(model.publisherHref || plugin?.homepage || plugin?.repository || plugin?.support) && (
        <Island label={t('pluginsPlugin.publisher')}>
          <div className="flex flex-col items-start gap-1.5">
            {model.publisherHref && <Link href={model.publisherHref} className="text-[12.5px] text-primary underline-offset-4 hover:underline">{t('pluginsPlugin.publisherAll')}</Link>}
            {plugin?.homepage && <OutLink href={plugin.homepage}>{t('pluginsPage.discover.homepage')}</OutLink>}
            {plugin?.repository && <OutLink href={plugin.repository}>{t('pluginsPage.discover.repository')}</OutLink>}
            {plugin?.support && <OutLink href={plugin.support}>{t('pluginsPage.discover.support')}</OutLink>}
          </div>
        </Island>
      )}
      {/* The blocks plugins add read `useMarketplacePage()`: only a catalog page has it. */}
      {page && sections.length > 0 && (
        <div className="flex flex-col gap-5" data-slot-region={MARKETPLACE_SECTION_SLOT}>{renderSlotEntries(sections)}</div>
      )}
    </aside>
  );
}

/** A bundle's plugins, each with its own page and its own switch. */
function Contained({ ids, area }: { ids: readonly string[]; area: PluginsArea }): ReactElement | null {
  if (ids.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" data-testid="page-contains">
      <h2 className="m-0 text-[16px] font-semibold">{t('pluginsPage.contains')}</h2>
      <RowList>
        {containedEntries(ids, area.views).map(({ id, plugin }) => (plugin
          ? <ViewRow key={id} view={plugin} dense action={plugin.installed ? <EnableSwitch view={plugin} /> : <DirectoryAction view={plugin} />} />
          : (
            <li key={id} className="px-3 py-2 text-[13px] text-muted-foreground" data-plugin-id={id}>
              {id} · {t('pluginsPage.containedMissing')}
            </li>
          )))}
      </RowList>
    </section>
  );
}

/** The most installed of the same category. */
function Similar({ model, area }: { model: PageModel; area: PluginsArea }): ReactElement | null {
  const others = sortViews(
    directoryViews(area.views).filter((other) => other.category === model.category && other.id !== model.id && other.state !== 'refused'),
    'installs',
  ).slice(0, 4);
  if (others.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" data-testid="page-similar">
      <h2 className="m-0 text-[16px] font-semibold">{t('pluginsPlugin.similar')}</h2>
      <RowList columns={2}>
        {others.map((other) => <ViewRow key={other.id} view={other} dense action={<DirectoryAction view={other} />} />)}
      </RowList>
    </section>
  );
}

function Overview({ model, page, view }: { model: PageModel; page: MarketplacePageValue | null; view: PluginView | null }): ReactElement {
  const area = useOptionalPluginsArea();
  const isTeam = model.kinds.includes('team');
  const agents = useTeamAgents(model.id, isTeam && view?.card.enabled === true);
  const places = pluginPlaces({ kinds: model.kinds, slots: model.slots, route: model.route });
  const where = places.length > 0 && <WhereItAppears places={places} route={model.route} />;
  return (
    <div className="flex flex-col gap-7" data-testid="page-tab-overview">
      <Gallery key={model.id} slides={model.slides} name={model.name} />
      {model.slides.length === 0 && where}
      {page && (page.readme
        ? (
          <div
            data-testid="page-readme"
            className="chat-bubble rounded-xl bg-card px-6 py-5 text-[13.5px] [&_a]:break-words [&_pre]:max-w-full [&_pre]:overflow-x-auto"
            // Sanitised twice: by the site, then here (`readmeHtml`), which loads nothing from elsewhere.
            dangerouslySetInnerHTML={{ __html: page.readme.html }}
          />
        )
        : <p className="m-0 rounded-xl bg-card px-6 py-5 text-sm text-muted-foreground">{t('pluginsPage.discover.noReadme')}</p>)}
      {model.slides.length > 0 && where}
      {view?.installed && <PluginBrings ids={[model.id, ...model.contains]} />}
      {area && <Contained ids={model.contains} area={area} />}
      {isTeam && <PluginTeamMembers agents={agents} />}
      {area && !view?.bundled && <Similar model={model} area={area} />}
    </div>
  );
}

export function PluginPageView({ page }: { page: MarketplacePageValue | null }): ReactElement {
  const view = useContext(PluginViewContext);
  const media = useContext(PluginMediaContext);
  const area = useOptionalPluginsArea();
  const [tab, setTab] = useTab();
  // An installed plugin keeps its page when the catalog cannot be read.
  const local = page?.error && view?.installed ? null : page;
  const unread = local !== page ? page?.error?.message ?? null : null;
  const model = pageModel(local, view, media);
  const known = local ? local.plugin !== null : view !== null;

  const versions = local?.versions ?? [];
  const tabs: PageTab[] = [
    'overview',
    ...(view?.installed ? ['settings' as const] : []),
    ...(view?.bundled ? [] : ['permissions' as const]),
    ...(versions.length > 0 || model.installedVersion ? ['versions' as const] : []),
  ];
  const shown = tabs.includes(tab) ? tab : 'overview';

  return (
    <div className="mx-auto w-full max-w-[1080px] px-8 pb-16 pt-5 max-[680px]:px-4" data-testid="marketplace-page" data-state={local?.state ?? 'unknown'}>
      {local
        ? (
          <Button type="button" variant="ghost" size="sm" className="-ml-2 text-muted-foreground" onClick={local.back}>
            <ArrowLeft aria-hidden />
            {t('pluginsPlugin.back')}
          </Button>
        )
        : <AreaBackButton />}

      {local?.loading && <p className="mt-6 text-sm text-muted-foreground">{t('common.loading')}</p>}
      {local?.error && (
        <p className="mt-6 text-sm text-muted-foreground" role="alert" data-testid="page-error" data-failure={local.error.failure}>{local.error.message}</p>
      )}

      {known && (
        <div className="mt-4 flex flex-col gap-5">
          <Header model={model} page={local} view={view} area={area} />
          {model.description && <p className="m-0 max-w-[62ch] text-[16.5px] leading-normal">{model.description}</p>}
          {view?.bundled && model.kinds.length === 1 && model.kinds[0] === 'behavior' && !model.description && (
            <p className="m-0 text-[14px] text-muted-foreground">{t('pluginsPage.backendHint')}</p>
          )}
          {/* Where a dictation engine sends the voice is never a click away. */}
          <VoiceDestinationLines lines={view?.card.voice ?? []} />
          <Warnings model={model} page={local} view={view} unread={unread} />
          {model.pro && <PageGate view={view} />}

          <Tabs value={shown} onValueChange={(next) => setTab(next as PageTab)}>
            <TabsList className="h-auto max-w-full justify-start overflow-x-auto scrollbar-none rounded-xl bg-card">
              {tabs.map((name) => (
                <TabsTrigger key={name} value={name} className="gap-1.5 max-[480px]:gap-1 max-[480px]:px-1.5 max-[480px]:text-[12.5px]" data-tab={name}>
                  {t(`pluginsPlugin.tabs.${name}`)}
                  {name === 'permissions' && model.permissions.length > 0 && <span className="tabular-nums text-muted-foreground">{model.permissions.length}</span>}
                </TabsTrigger>
              ))}
            </TabsList>
            <div className="mt-3 grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
              <div className="min-w-0">
                <TabsContent value="overview" className="mt-0"><Overview model={model} page={local} view={view} /></TabsContent>
                {view?.installed && area && (
                  <TabsContent value="settings" className="mt-0">
                    <SettingsTab view={view} canUninstall={area.canInstall} onRemoved={area.reload} />
                  </TabsContent>
                )}
                <TabsContent value="permissions" className="mt-0"><PermissionsTab model={model} view={view} /></TabsContent>
                <TabsContent value="versions" className="mt-0">
                  <VersionsTab
                    versions={versions}
                    installedVersion={model.installedVersion}
                    rollback={local?.rollback ?? null}
                    canRevert={local?.canManage === true}
                    reverting={local?.busy === 'rollback'}
                    onRevert={() => local?.revert()}
                  />
                </TabsContent>
              </div>
              <Aside model={model} page={local} view={view} tab={shown} onTab={setTab} />
            </div>
          </Tabs>
        </div>
      )}
    </div>
  );
}

/**
 * Under a `marketplace.page` a plugin redraws: what only this machine can do
 * with an installed plugin stays the product's, whoever paints the page.
 */
export function InstalledControls(): ReactElement | null {
  const view = useContext(PluginViewContext);
  const area = useOptionalPluginsArea();
  const [tab, setTab] = useTab();
  if (!view?.installed || !area) return null;
  const shown = tab === 'permissions' ? 'permissions' : 'settings';
  return (
    <div className="mx-auto w-full max-w-[1080px] px-8 pb-16 pt-5 max-[680px]:px-4" data-testid="plugin-manage">
      <Tabs value={shown} onValueChange={(next) => setTab(next as PageTab)}>
        <div className="flex flex-wrap items-center gap-4">
          <TabsList className="h-auto rounded-xl bg-card">
            <TabsTrigger value="settings">{t('pluginsPlugin.tabs.settings')}</TabsTrigger>
            <TabsTrigger value="permissions">{t('pluginsPlugin.tabs.permissions')}</TabsTrigger>
          </TabsList>
          <span className="ml-auto flex items-center gap-2 text-[13px] text-muted-foreground">
            {view.name}
            <EnableSwitch view={view} />
          </span>
        </div>
        <TabsContent value="settings" className="mt-3"><SettingsTab view={view} canUninstall={area.canInstall} onRemoved={area.reload} /></TabsContent>
        <TabsContent value="permissions" className="mt-3"><PermissionsTab model={pageModel(null, view, null)} view={view} /></TabsContent>
      </Tabs>
    </div>
  );
}
