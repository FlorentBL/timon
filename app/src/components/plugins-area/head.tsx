'use client';

/**
 * The head of the area's homes and lists: the types as filters. It is a host
 * that paints its slot's occupant, the product's while no plugin took it. An
 * item's page has none. Under 900 px the area's head (`mobile-head.tsx`) says
 * them itself from the same values: only a plugin's occupant stays painted here.
 */
import type { ReactElement } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { LayoutGrid } from 'lucide-react';
import { t } from '@/lib/i18n';
import { BROWSE_TYPES, inScope, typeCounts, type BrowseType } from '@/lib/plugin-browse';
import { PLUGINS_TYPES_SLOT } from '@/lib/plugin-host/slots';
import {
  browseHref, browseState, connectorsLocation, pluginsLocation, skillsLocation, spaceOfPath,
} from '@/lib/plugins-routes';
import { cn } from '@/lib/utils';
import { usePluginsArea } from './area-data';
import { searchEntries, useBrowseEntries, useSpaceRights } from './browse';
import { TYPE_ICONS } from './card-shell';
import { CATALOG_COLUMN } from './column';
import { PluginTypesProvider, usePluginTypes, type PluginTypeChip, type PluginTypesValue } from './head-context';
import { Piece, useClaimed } from './pieces';
import { useAreaSources } from './sources';

export function ProductPluginTypes(): ReactElement | null {
  const value = usePluginTypes();
  if (!value) return null;
  return (
    <nav aria-label={t('pluginsArea.types.label')} className="flex flex-wrap gap-2">
      {value.types.map((chip) => {
        const Icon = chip.id === 'all' ? LayoutGrid : TYPE_ICONS[chip.id];
        return (
          <Link
            key={chip.id}
            href={chip.href}
            aria-current={chip.current ? 'page' : undefined}
            data-type={chip.id}
            className={cn(
              'inline-flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-card px-3.5 text-[13.5px] text-muted-foreground transition-colors',
              'hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              'aria-[current=page]:bg-foreground aria-[current=page]:font-medium aria-[current=page]:text-background',
              '[.light_&]:shadow-[0_1px_2px_hsl(20_25%_30%/0.05),0_8px_24px_-16px_hsl(20_30%_30%/0.22)]',
            )}
          >
            <Icon className="size-4" aria-hidden />
            {chip.label}
            {chip.count !== null && <span className="tabular-nums opacity-65">{chip.count}</span>}
          </Link>
        );
      })}
    </nav>
  );
}

export function PluginTypes({ value }: { value: PluginTypesValue }): ReactElement {
  return (
    <PluginTypesProvider value={value}>
      <Piece slot={PLUGINS_TYPES_SLOT} Product={ProductPluginTypes} />
    </PluginTypesProvider>
  );
}

/** Whether the address on screen shows the chips: an item's page, the modules and the import do not. */
export function typesShown(pathname: string, catalogOn: boolean): boolean {
  const space = spaceOfPath(pathname);
  if (space === 'skills') {
    const { view } = skillsLocation(pathname);
    return view === 'home' || view === 'origin' || view === 'search';
  }
  if (space === 'connectors') {
    const { view } = connectorsLocation(pathname);
    return view === 'home' || view === 'category' || view === 'search';
  }
  const { view } = pluginsLocation(pathname);
  // With the marketplace off the home is the installed list.
  return view === 'search' || view === 'category' || (view === 'home' && catalogOn);
}

/**
 * What the chips are painted with. `everywhere`: whatever the view, for the
 * narrow screen's head, which stays up from a view to another.
 */
export function useTypeChips(everywhere = false): PluginTypeChip[] {
  const pathname = usePathname();
  const params = useSearchParams();
  const rights = useSpaceRights();
  const { installed, catalogOn } = usePluginsArea();
  const sources = useAreaSources();
  const entries = useBrowseEntries();

  const shown = typesShown(pathname, catalogOn);
  if (!everywhere && !shown) return [];
  // Connectors alone, or skills alone, are one type: nothing to filter.
  if (!rights.plugins && !(rights.connectors && rights.skills)) return [];

  // A view that lists nothing to filter holds no type nor domain.
  const { type, domain, q } = everywhere && !shown ? { type: null, domain: null, q: '' } : browseState(pathname, params);
  const read = (status: string): boolean => status === 'ready' || status === 'failed';
  const counted = (id: BrowseType): boolean => (id === 'mcp' ? read(sources.connectors.status)
    : id === 'skill' ? read(sources.skills.status)
      : installed !== null);
  const found = q ? searchEntries(entries, q) : entries;
  // A domain says nothing of a skill: its chip counts them all, as it leads to them all.
  const counts = typeCounts(found.filter((entry) => entry.kind === 'skill' || inScope(entry, { type: null, domain })));

  const allowed = BROWSE_TYPES.filter((id) => (id === 'mcp' ? rights.connectors : id === 'skill' ? rights.skills : rights.plugins));
  const chips = allowed.map((id): PluginTypeChip => ({
    id,
    label: t(`pluginsArea.types.${id}`),
    count: counted(id) ? counts[id] : null,
    href: browseHref({ type: id, domain, q }),
    current: type === id,
  }));
  // The mixed list is the plugins' space: without it there is no "All".
  if (!rights.plugins) return chips;
  const all: PluginTypeChip = {
    id: 'all', label: t('pluginsArea.types.all'), count: null, href: browseHref({ type: null, domain, q }), current: type === null,
  };
  return [all, ...chips];
}

export function AreaHead(): ReactElement | null {
  const types = useTypeChips();
  const own = useClaimed(PLUGINS_TYPES_SLOT);
  if (types.length === 0) return null;
  return (
    // Narrow, Timon's own chips are said by the area's head: a plugin's stay.
    <div className={cn(CATALOG_COLUMN, 'pt-[22px]', own ? 'max-[900px]:pt-3' : 'max-[900px]:hidden')} data-testid="area-head">
      <PluginTypes value={{ types }} />
    </div>
  );
}
