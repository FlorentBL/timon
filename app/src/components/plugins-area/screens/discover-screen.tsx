'use client';

/** Discover, the area's home while `@timon/marketplace` is on. */
import { useState, type ReactElement } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { t } from '@/lib/i18n';
import { categoryCounts, directoryViews, sortViews } from '@/lib/plugin-view';
import { listHref } from '@/lib/plugins-routes';
import { usePluginsArea } from '../area-data';
import { CatalogNotice } from '../catalog-notice';
import { PluginEmptyState, RowList } from '../pieces';
import { AreaNotices, Loading, Screen } from '../screen-parts';
import { DirectoryAction, rowMeta, ViewRow } from '../view-row';

const TOP = 8;

export function DiscoverScreen(): ReactElement {
  const router = useRouter();
  const { views, catalog } = usePluginsArea();
  const [query, setQuery] = useState('');
  const directory = directoryViews(views);
  const top = sortViews(directory.filter((view) => view.entry !== null), 'installs').slice(0, TOP);
  const read = catalog.status !== null || catalog.error !== null;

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
      <ul className="m-0 mt-3 flex list-none flex-wrap gap-1.5 p-0">
        {categoryCounts(directory).map(({ category }) => (
          <li key={category}>
            <Link
              href={listHref(category)}
              className="inline-flex h-[30px] items-center rounded-full bg-card px-3 text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t(`pluginsArea.categories.${category}.name`)}
            </Link>
          </li>
        ))}
      </ul>
      <CatalogNotice />
      <AreaNotices />
      {!read && <Loading />}
      {read && top.length === 0 && !catalog.error && catalog.status?.index.seq !== null && (
        <PluginEmptyState title={t('pluginsPage.discover.empty')} />
      )}
      {top.length > 0 && (
        <section className="mt-10">
          <header className="mb-3 flex items-baseline gap-3">
            <h2 className="m-0 text-[18px] font-semibold">{t('pluginsDiscover.popular')}</h2>
            <Link href={listHref(null)} className="ml-auto rounded text-[13px] font-medium text-primary underline-offset-4 hover:underline">
              {t('pluginsDiscover.all')}
            </Link>
          </header>
          <RowList columns={2}>
            {top.map((view) => <ViewRow key={view.id} view={view} meta={rowMeta(view)} action={<DirectoryAction view={view} />} />)}
          </RowList>
        </section>
      )}
    </Screen>
  );
}
