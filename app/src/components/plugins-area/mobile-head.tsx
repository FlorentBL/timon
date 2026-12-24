'use client';

/**
 * The head of the area under 900 px, on two lines: the two worlds with the
 * search and "+", then the views of the world on screen and "Filters". It
 * stands in the area's one scroll, stuck to its top: going down, the first line
 * slides out of sight by a transform alone, so nothing under it jumps.
 */
import { useEffect, useRef, useState, type FocusEvent, type ReactElement } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Blocks, Plus, ScrollText, Search, SlidersHorizontal, X, type LucideIcon } from 'lucide-react';
import { t } from '@/lib/i18n';
import { PLUGINS_WORLDS_SLOT } from '@/lib/plugin-host/slots';
import { useReturnFocus } from '@/lib/return-focus';
import { cn } from '@/lib/utils';
import { useHeadValues } from './head';
import type { PluginWorld } from './head-context';
import { isItemPage, useMobileFilters } from './mobile-filters';
import { AddSheet, FilterSheet } from './mobile-sheets';
import { useClaimed } from './pieces';
import { SidebarSearch, useListedSearch, useSlashKey } from './sidebar-search';
import { useSpaceModel } from './space-model';
import { useNarrow } from './use-narrow';

/** The first line and the gap under it: what slides away. */
export const HEAD_FIRST_LINE = 52;

const WORLD_ICONS: Record<PluginWorld['id'], LucideIcon> = { plugins: Blocks, skills: ScrollText };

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
  const pathname = usePathname();
  const model = useSpaceModel();
  const { worlds } = useHeadValues(true);
  const ownWorlds = useClaimed(PLUGINS_WORLDS_SLOT);
  const filters = useMobileFilters(model.sections, model.sectionLabel);
  const { words } = useListedSearch();
  // With a plugin's worlds, or one world only, the line is the search's.
  const segments = !ownWorlds && worlds.length > 1 ? worlds : null;
  const [asked, setAsked] = useState(false);
  const [sheet, setSheet] = useState<'filters' | 'add' | null>(null);
  const returnFocus = useReturnFocus();
  const openSheet = (name: 'filters' | 'add', control: HTMLElement): void => {
    returnFocus.remember(control);
    setSheet(name);
  };
  const searching = asked || words !== '';
  const fielded = !segments || searching;
  const loupe = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);

  useSlashKey(() => setAsked(true));

  useEffect(() => {
    if (isItemPage(pathname)) setAsked(false);
  }, [pathname]);

  useEffect(() => {
    if (fielded || !closed.current) return;
    closed.current = false;
    loupe.current?.focus();
  }, [fielded]);

  const active = filters?.active ?? [];
  const add = model.gestures.length > 0 && (
    <button
      type="button"
      onClick={(event) => openSheet('add', event.currentTarget)}
      aria-label={t('pluginsArea.mobile.add')}
      title={t('pluginsArea.mobile.add')}
      className={ICON_BUTTON}
    >
      <Plus className="size-[18px]" aria-hidden />
    </button>
  );

  return (
    <div
      className={cn(
        'sticky top-0 z-20 bg-background px-3 pb-2 pt-3 text-sm min-[900px]:hidden motion-safe:transition-transform',
        !searching && 'motion-safe:group-data-[tight]/scroll:-translate-y-[52px]',
      )}
      data-testid="plugins-mobile-head"
    >
      <div
        onFocus={reveal}
        className={cn(
          'mb-2 flex h-11 gap-2 motion-safe:transition-opacity',
          !searching && 'motion-safe:group-data-[tight]/scroll:opacity-0',
        )}
      >
        {fielded ? (
          // Typing keeps the field, even once the words are all erased.
          <div
            className="min-w-0 flex-1"
            onFocus={(event) => { if (segments && event.target instanceof HTMLInputElement) setAsked(true); }}
          >
            <SidebarSearch
              band
              autoFocus={asked && segments !== null}
              onClose={segments ? () => { closed.current = true; setAsked(false); } : undefined}
            />
          </div>
        ) : (
          <>
            <nav aria-label={t('pluginsArea.worlds.label')} className="flex min-w-0 flex-1 rounded-[15px] bg-chrome p-1">
              {segments.map((world) => {
                const Icon = WORLD_ICONS[world.id];
                return (
                  <Link
                    key={world.id}
                    href={world.href}
                    aria-current={world.current ? 'page' : undefined}
                    className={`flex h-9 min-w-0 flex-1 items-center justify-center gap-[7px] rounded-[11px] font-semibold text-muted-foreground aria-[current=page]:bg-card aria-[current=page]:text-foreground aria-[current=page]:[&>svg]:text-primary ${FOCUS}`}
                  >
                    <Icon className="size-[18px] shrink-0" aria-hidden />
                    <span className="truncate">{world.id === 'plugins' ? t('pluginsArea.mobile.plugins') : world.name}</span>
                  </Link>
                );
              })}
            </nav>
            <button
              ref={loupe}
              type="button"
              onClick={() => setAsked(true)}
              aria-label={t('pluginsArea.mobile.search')}
              title={t('pluginsArea.mobile.search')}
              className={ICON_BUTTON}
            >
              <Search className="size-[18px]" aria-hidden />
            </button>
          </>
        )}
        {(!segments || !searching) && add}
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
