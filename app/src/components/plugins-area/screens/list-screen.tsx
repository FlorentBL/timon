'use client';

/** The search and a category's page: one list, its filters and its order in the address. */
import type { ReactElement, ReactNode } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { ChevronDown } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { t } from '@/lib/i18n';
import { directoryViews, filterViews, sortViews } from '@/lib/plugin-view';
import { listHref, pluginsLocation, readFilters, SORTS, TRUST_FILTERS, type ListFilters, type PluginSort } from '@/lib/plugins-routes';
import { cn } from '@/lib/utils';
import { usePluginsArea } from '../area-data';
import { CatalogNotice } from '../catalog-notice';
import { PluginEmptyState, RowList } from '../pieces';
import { AreaNotices, Loading, replaceAddress, Screen, ScreenHead } from '../screen-parts';
import { DirectoryAction, rowMeta, ViewRow } from '../view-row';

function Chip({ on, onClick, children, role }: { on: boolean; onClick: () => void; children: ReactNode; role?: 'radio' }): ReactElement {
  return (
    <button
      type="button"
      role={role}
      aria-checked={role ? on : undefined}
      aria-pressed={role ? undefined : on}
      onClick={onClick}
      className={cn(
        'inline-flex h-[30px] items-center gap-1.5 rounded-full px-3 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        on ? 'bg-foreground font-medium text-background' : 'bg-card text-muted-foreground hover:bg-muted hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}

export function ListScreen(): ReactElement {
  const params = useSearchParams();
  const location = pluginsLocation(usePathname());
  const category = location.view === 'category' ? location.category : null;
  const { installed, views, catalogOn } = usePluginsArea();
  const filters = readFilters(params);
  const write = (next: Partial<ListFilters>): void => replaceAddress(listHref(category, { ...filters, ...next }));

  const scope = directoryViews(views).filter((view) => !category || view.category === category);
  const found = filterViews(scope, { q: filters.q, only: catalogOn ? filters.only : 'all' });
  const shown = sortViews(filterViews(found, { trust: catalogOn ? filters.trust : 'all' }), filters.sort, filters.q);

  const title = category
    ? t(`pluginsArea.categories.${category}.name`)
    : filters.q ? t('pluginsList.results', { count: shown.length, query: filters.q }) : t('pluginsList.all');

  return (
    <Screen testId="plugins-list">
      <ScreenHead title={title} subtitle={category ? t(`pluginsArea.categories.${category}.text`) : null} />
      <div className="mb-3 mt-5 flex flex-wrap items-center gap-1.5">
        {catalogOn && (
          <>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label={t('pluginsPage.discover.trustLabel')}>
              {TRUST_FILTERS.map((trust) => (
                <Chip key={trust} role="radio" on={filters.trust === trust} onClick={() => write({ trust })}>
                  {trust === 'all' ? t('pluginsPage.typesAll') : t(`pluginsPage.catalog.trust.${trust}`)}
                  <span className="tabular-nums opacity-65">{filterViews(found, { trust }).length}</span>
                </Chip>
              ))}
            </div>
            <Chip on={filters.only === 'available'} onClick={() => write({ only: filters.only === 'available' ? 'all' : 'available' })}>
              {t('pluginsList.notInstalled')}
            </Chip>
          </>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger className="ml-auto inline-flex h-[30px] items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-muted-foreground hover:bg-card hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {t(`pluginsList.sort.${filters.sort}`)}
            <ChevronDown className="h-3.5 w-3.5" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuRadioGroup value={filters.sort} onValueChange={(sort) => write({ sort: sort as PluginSort })}>
              {SORTS.map((sort) => <DropdownMenuRadioItem key={sort} value={sort}>{t(`pluginsList.sort.${sort}`)}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <CatalogNotice />
      <AreaNotices />
      {installed === null && <Loading />}
      {installed !== null && shown.length === 0 && (
        scope.length === 0
          ? <PluginEmptyState title={t('pluginsList.nothing')} />
          : (
            <PluginEmptyState
              title={t('pluginsArea.pieces.noMatch')}
              action={{ label: t('pluginsArea.pieces.clearFilters'), run: () => replaceAddress(listHref(category)) }}
            />
          )
      )}
      <RowList>
        {shown.map((view) => (
          <ViewRow key={view.id} view={view} meta={rowMeta(view, { category: !category })} action={<DirectoryAction view={view} />} />
        ))}
      </RowList>
    </Screen>
  );
}
