'use client';

/** The search and a category's page: one list, its filters and its order in the address. */
import type { ReactElement } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { t } from '@/lib/i18n';
import { directoryViews, filterViews } from '@/lib/plugin-view';
import { listHref, pluginsLocation, readFilters, type ListFilters } from '@/lib/plugins-routes';
import { AlsoIn } from '../also-in';
import { usePluginsArea } from '../area-data';
import { CatalogNotice } from '../catalog-notice';
import { AreaNotices, replaceAddress, Screen, ScreenHead } from '../screen-parts';
import { PluginResults, useCatalogRead } from './plugin-results';

export function ListScreen(): ReactElement {
  const params = useSearchParams();
  const location = pluginsLocation(usePathname());
  const category = location.view === 'category' ? location.category : null;
  const { views } = usePluginsArea();
  const filters = readFilters(params);
  const write = (next: Partial<ListFilters>): void => replaceAddress(listHref(category, { ...filters, ...next }));

  const scope = directoryViews(views).filter((view) => !category || view.category === category);
  const found = filterViews(scope, { q: filters.q });
  const categoryName = category ? t(`pluginsArea.categories.${category}.name`) : null;

  // No count while the catalogue is still being read: "0 results" would be a guess.
  const { pending } = useCatalogRead();
  const title = filters.q && !(pending && found.length === 0)
    ? t('pluginsList.results', { count: found.length, query: filters.q })
    : categoryName ?? t('pluginsList.all');

  return (
    <Screen testId="plugins-list">
      <ScreenHead title={title} subtitle={category && !filters.q ? t(`pluginsArea.categories.${category}.text`) : null} />
      {category && filters.q && (
        <p className="m-0 mt-1.5 text-muted-foreground">
          {t('pluginsList.within', { category: categoryName! })}{' '}
          <Link href={listHref(null, filters)} className="rounded font-medium text-primary underline-offset-4 hover:underline">
            {t('pluginsList.everywhere')}
          </Link>
        </p>
      )}
      <CatalogNotice />
      <AreaNotices />
      <PluginResults
        found={found}
        filters={filters}
        write={write}
        showCategory={!category}
        wanted={filters.q || categoryName || ''}
      />
      {/* A category is a place of the Plugins space: only a search spans the three. */}
      {!category && <AlsoIn space="plugins" />}
    </Screen>
  );
}
