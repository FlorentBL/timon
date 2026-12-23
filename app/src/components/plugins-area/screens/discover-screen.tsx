'use client';

/**
 * Discover, the area's home while `@timon/marketplace` is on. The rules of its
 * sections are in `lib/plugin-discover.ts`; with nothing of the catalog to
 * show, it lists what is installed, by category.
 */
import { useState, type ReactElement } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { t } from '@/lib/i18n';
import { communityViews, featuredViews, popularViews, subscriptionViews, SUGGESTIONS } from '@/lib/plugin-discover';
import { categoryCounts, directoryViews, filterViews, sortViews } from '@/lib/plugin-view';
import { listHref } from '@/lib/plugins-routes';
import { usePluginsArea } from '../area-data';
import { CatalogNotice } from '../catalog-notice';
import { PluginEmptyState, RowList } from '../pieces';
import { AreaNotices, Loading, Screen } from '../screen-parts';
import { DirectoryAction, rowMeta, ViewRow } from '../view-row';
import { Featured, ProviderGrid, Section, Shelf } from './discover-parts';
import { useAskAgent, useCatalogRead } from './plugin-results';

export function DiscoverScreen(): ReactElement {
  const router = useRouter();
  const { views, catalog } = usePluginsArea();
  const [query, setQuery] = useState('');
  const { pending, known } = useCatalogRead();
  const ask = useAskAgent('');
  const directory = directoryViews(views);
  const suggestions = SUGGESTIONS.filter((suggestion) => filterViews(directory, { q: suggestion.query }).length > 0);

  // With no plugin in the catalog's copy, its sections would only repeat what is installed.
  const listed = catalog.items.length > 0;
  const featured = listed ? featuredViews(views) : [];
  const subscriptions = listed ? subscriptionViews(views) : [];
  const popular = listed ? popularViews(views, featured) : [];
  const community = listed ? communityViews(views, featured) : [];
  const bare = featured.length + subscriptions.length + popular.length + community.length === 0;
  const here = directory.filter((view) => view.installed !== null);

  return (
    <Screen testId="plugins-discover">
      <h1 className="m-0 max-w-[18em] text-[30px] font-semibold leading-tight -tracking-[0.018em] max-[680px]:text-[24px]">
        {t('pluginsDiscover.title')}
      </h1>
      <form
        className="relative mt-[18px] max-w-[620px]"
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
          className="h-[50px] rounded-[15px] border-transparent bg-card pl-11 text-[15px] shadow-none focus-visible:border-ring/60"
        />
      </form>
      {suggestions.length > 0 && (
        <ul className="m-0 mt-3 flex list-none flex-wrap gap-1.5 p-0" data-testid="discover-suggestions">
          {suggestions.map(({ key, query: words }) => (
            <li key={key}>
              <Link
                href={listHref(null, { q: words })}
                className="inline-flex h-[30px] items-center rounded-full bg-card px-3 text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t(`pluginsDiscover.want.${key}`)}
              </Link>
            </li>
          ))}
        </ul>
      )}
      <CatalogNotice />
      <AreaNotices />
      {pending && <Loading />}
      {!pending && (
        <>
          {featured.length > 0 && <Featured views={featured} />}
          {subscriptions.length > 0 && (
            <Section title={t('pluginsDiscover.subscriptions')} all={listHref('ai')}>
              <ProviderGrid views={subscriptions} />
            </Section>
          )}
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
          {bare && categoryCounts(here).map(({ category }) => (
            <Section key={category} title={t(`pluginsArea.categories.${category}.name`)} all={listHref(category)}>
              <RowList>
                {sortViews(here.filter((view) => view.category === category), 'name').map((view) => (
                  <ViewRow key={view.id} view={view} meta={rowMeta(view, { category: false })} action={<DirectoryAction view={view} />} />
                ))}
              </RowList>
            </Section>
          ))}
          {bare && here.length === 0 && known && (
            <PluginEmptyState title={t('pluginsDiscover.empty')} text={t('pluginsList.ask.text')} action={ask} />
          )}
        </>
      )}
    </Screen>
  );
}
