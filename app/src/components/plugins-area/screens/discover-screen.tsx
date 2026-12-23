'use client';

/**
 * Discover, the area's home while `@timon/marketplace` is on: the search, the
 * bento, then what the catalog ranks. The bento never depends on the catalog
 * answering; the sections under it show only with data.
 */
import { useState, type ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import { Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { t } from '@/lib/i18n';
import { communityViews, featuredPlugins, popularViews } from '@/lib/plugin-discover';
import { listHref } from '@/lib/plugins-routes';
import { usePluginsArea } from '../area-data';
import { CatalogNotice } from '../catalog-notice';
import { proActions, ProBanner } from '../pro-banner';
import { AreaNotices, Screen } from '../screen-parts';
import { DiscoverBento } from './discover-bento';
import { Section, Shelf } from './discover-parts';

export function DiscoverScreen(): ReactElement {
  const router = useRouter();
  const { views, catalog } = usePluginsArea();
  const [query, setQuery] = useState('');

  // With no plugin in the catalog's copy, its sections would only repeat what is installed.
  const listed = catalog.items.length > 0;
  const above = new Set(featuredPlugins(views).map((feature) => feature.id));
  const popular = listed ? popularViews(views, above) : [];
  const community = listed ? communityViews(views, above) : [];

  return (
    <Screen testId="plugins-discover" className="max-w-[1240px]">
      <header className="flex flex-wrap items-center gap-x-8 gap-y-4">
        <h1 className="m-0 min-w-0 flex-[1_1_360px] text-balance text-[30px] font-semibold leading-tight -tracking-[0.018em] max-[680px]:basis-full max-[680px]:text-[24px]">
          {t('pluginsDiscover.title')}
        </h1>
        <form
          className="relative min-w-[min(260px,100%)] flex-[0_1_420px] max-[680px]:basis-full"
          onSubmit={(event) => { event.preventDefault(); router.push(listHref(null, { q: query.trim() })); }}
        >
          <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('pluginsDiscover.search')}
            aria-label={t('pluginsDiscover.search')}
            maxLength={100}
            className="h-12 rounded-[15px] border-transparent bg-card pl-11 text-[15px] shadow-none focus-visible:border-ring/60"
          />
        </form>
      </header>
      <CatalogNotice />
      <AreaNotices />
      <DiscoverBento />
      <div className="mt-3.5">
        <ProBanner
          value={{
            variant: 'band',
            title: t('pluginsPro.name'),
            text: t('pluginsPro.band'),
            status: null,
            actions: proActions(['offer'], { canActivate: false }).map((action) => ({ ...action, label: t('pluginsPro.discoverOffer') })),
          }}
        />
      </div>
      {popular.length > 0 && (
        <Section title={t('pluginsDiscover.popular')} all={listHref(null, { sort: 'installs' })}>
          <Shelf views={popular} />
        </Section>
      )}
      {community.length > 0 && (
        <Section title={t('pluginsDiscover.community')}>
          <Shelf views={community} />
        </Section>
      )}
    </Screen>
  );
}
