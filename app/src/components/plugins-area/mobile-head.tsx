'use client';

/**
 * The head of the area under 900 px, on two lines: the search and "+", then the
 * views and "Filters". It stands in the area's one scroll, stuck to its top:
 * going down, the first line slides out of sight by a transform alone, so
 * nothing under it jumps.
 */
import { useState, type FocusEvent, type ReactElement } from 'react';
import Link from 'next/link';
import { Plus, SlidersHorizontal, X } from 'lucide-react';
import { t } from '@/lib/i18n';
import { useReturnFocus } from '@/lib/return-focus';
import { useMobileFilters } from './mobile-filters';
import { AddSheet, FilterSheet } from './mobile-sheets';
import { SidebarSearch } from './sidebar-search';
import { useSpaceModel } from './space-model';
import { useNarrow } from './use-narrow';

/** The first line and the gap under it: what slides away. */
export const HEAD_FIRST_LINE = 52;

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const ICON_BUTTON = `grid size-11 shrink-0 place-items-center rounded-[15px] bg-card ${FOCUS}`;
const BADGE = 'grid h-[18px] min-w-[18px] place-items-center rounded-full bg-primary px-1 text-[11px] font-bold tabular-nums text-primary-foreground';

export function PluginsMobileHead(): ReactElement | null {
  return useNarrow() === false ? null : <Head />;
}

/** The focus reaching a line out of sight brings it back. */
function reveal(event: FocusEvent<HTMLElement>): void {
  event.currentTarget.closest('[data-tight]')?.removeAttribute('data-tight');
}

function Head(): ReactElement {
  const model = useSpaceModel();
  const filters = useMobileFilters(model.sections, model.sectionLabel);
  const [sheet, setSheet] = useState<'filters' | 'add' | null>(null);
  const returnFocus = useReturnFocus();
  const openSheet = (name: 'filters' | 'add', control: HTMLElement): void => {
    returnFocus.remember(control);
    setSheet(name);
  };
  const active = filters?.active ?? [];

  return (
    <div
      className="sticky top-0 z-20 bg-background px-3 pb-2 pt-3 text-sm min-[900px]:hidden motion-safe:transition-transform motion-safe:group-data-[tight]/scroll:-translate-y-[52px]"
      data-testid="plugins-mobile-head"
    >
      <div
        onFocus={reveal}
        className="mb-2 flex h-11 gap-2 motion-safe:transition-opacity motion-safe:group-data-[tight]/scroll:opacity-0"
      >
        <div className="min-w-0 flex-1">
          <SidebarSearch band />
        </div>
        {model.gestures.length > 0 && (
          <button
            type="button"
            onClick={(event) => openSheet('add', event.currentTarget)}
            aria-label={t('pluginsArea.mobile.add')}
            title={t('pluginsArea.mobile.add')}
            className={ICON_BUTTON}
          >
            <Plus className="size-[18px]" aria-hidden />
          </button>
        )}
      </div>

      <div className="flex items-center gap-0.5">
        <nav aria-label={t('pluginsArea.mobile.views')} className="flex min-w-0 items-center gap-0.5">
          {model.views.map((view) => (
            <Link
              key={view.id}
              href={view.href}
              aria-current={view.current ? 'page' : undefined}
              className={`flex h-10 min-w-0 items-center gap-1.5 rounded-[11px] px-2.5 font-medium text-muted-foreground aria-[current=page]:bg-muted aria-[current=page]:text-foreground max-[419px]:px-2 ${FOCUS}`}
            >
              <span className="truncate">{view.short ?? view.label}</span>
              {view.count ? <span className={BADGE}>{view.count}</span> : null}
            </Link>
          ))}
        </nav>
        {filters && (
          <button
            type="button"
            onClick={(event) => openSheet('filters', event.currentTarget)}
            title={t('pluginsArea.mobile.filters')}
            className={`ml-auto flex h-10 shrink-0 items-center gap-[7px] rounded-xl bg-card px-3 font-medium max-[419px]:px-2.5 ${FOCUS}`}
          >
            <SlidersHorizontal className="size-[18px]" aria-hidden />
            <span className="max-[379px]:sr-only">{t('pluginsArea.mobile.filters')}</span>
            {active.length > 0 && <span className={BADGE}>{active.length}</span>}
          </button>
        )}
      </div>

      {active.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {active.map((option) => (
            <Link
              key={option.id}
              href={option.href}
              aria-label={t('pluginsArea.mobile.removeFilter', { name: option.label })}
              className={`flex h-8 items-center gap-1.5 rounded-full bg-foreground pl-3 pr-2.5 text-[13px] font-medium text-background ${FOCUS}`}
            >
              {option.label}
              <X className="size-3.5" aria-hidden />
            </Link>
          ))}
        </div>
      )}

      {filters && (
        <FilterSheet open={sheet === 'filters'} onClose={() => setSheet(null)} onCloseAutoFocus={returnFocus.restore} filters={filters} />
      )}
      <AddSheet open={sheet === 'add'} onClose={() => setSheet(null)} onCloseAutoFocus={returnFocus.restore} gestures={model.gestures} />
      {model.dialog}
    </div>
  );
}
