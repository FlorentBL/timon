'use client';

/**
 * The head of the area's homes and lists: the two worlds (plugins with their
 * MCP connectors, and skills), then the types as filters. Each is a host that
 * paints its slot's occupant, the product's while no plugin took it. An item's
 * page has neither.
 */
import { useEffect, useRef, type ReactElement } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { Blocks, Cpu, LayoutGrid, Palette, Plug, ScrollText, type LucideIcon } from 'lucide-react';
import { t } from '@/lib/i18n';
import { BROWSE_TYPES, inScope, typeCounts, type BrowseType } from '@/lib/plugin-browse';
import { PLUGINS_TYPES_SLOT, PLUGINS_WORLDS_SLOT } from '@/lib/plugin-host/slots';
import { searchTerms } from '@/lib/plugin-search';
import {
  browseHref, browseState, connectorsLocation, CONNECTORS_HOME, listHref, PLUGINS_HOME, pluginsLocation, SKILLS_HOME,
  skillsLocation, spaceOfPath, spaceSearchHref,
} from '@/lib/plugins-routes';
import { cn } from '@/lib/utils';
import { usePluginsArea } from './area-data';
import { searchEntries, useBrowseEntries, useWorldRights } from './browse';
import {
  PluginTypesProvider, PluginWorldsProvider, usePluginTypes, usePluginWorlds,
  type PluginTypeChip, type PluginTypesValue, type PluginWorld, type PluginWorldsValue,
} from './head-context';
import { Piece } from './pieces';
import { searchSkills } from './skills/source';
import { useAreaSources } from './sources';

const WORLD_ICONS: Record<PluginWorld['id'], LucideIcon> = { plugins: Blocks, skills: ScrollText };

const TYPE_ICONS: Record<'all' | BrowseType, LucideIcon> = {
  all: LayoutGrid, app: Blocks, mcp: Plug, ai: Cpu, look: Palette,
};

export function ProductPluginWorlds(): ReactElement | null {
  const value = usePluginWorlds();
  if (!value) return null;
  return (
    <nav aria-label={t('pluginsArea.worlds.label')} className="grid grid-cols-2 gap-2 rounded-3xl bg-chrome p-2 max-[520px]:gap-1 max-[520px]:p-1">
      {value.worlds.map((world) => {
        const Icon = WORLD_ICONS[world.id];
        return (
          <Link
            key={world.id}
            href={world.href}
            aria-current={world.current ? 'page' : undefined}
            data-world={world.id}
            className={cn(
              'group flex min-w-0 items-center gap-3.5 rounded-[17px] px-4 py-3.5 text-left text-muted-foreground transition-colors max-[680px]:gap-2.5 max-[680px]:px-2.5 max-[680px]:py-2.5',
              'hover:bg-card/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
              'aria-[current=page]:bg-card aria-[current=page]:text-foreground aria-[current=page]:shadow-sm',
            )}
          >
            <span className="grid size-11 shrink-0 place-items-center rounded-[13px] bg-foreground/[0.08] group-aria-[current=page]:bg-primary group-aria-[current=page]:text-primary-foreground max-[680px]:size-8 max-[680px]:rounded-[10px]">
              <Icon className="size-5 max-[680px]:size-4" aria-hidden />
            </span>
            <span className="min-w-0">
              <span className="block text-[17px] font-semibold -tracking-[0.01em] max-[680px]:text-[14px]">
                {world.name}
                {world.count !== null && <span className="ml-1.5 text-[14px] font-normal tabular-nums text-muted-foreground max-[680px]:hidden">{world.count}</span>}
              </span>
              <span className="block text-[13px] leading-snug text-muted-foreground max-[680px]:hidden">{world.text}</span>
            </span>
          </Link>
        );
      })}
    </nav>
  );
}

export function ProductPluginTypes(): ReactElement | null {
  const value = usePluginTypes();
  const row = useRef<HTMLElement>(null);
  // Counts arriving change the widths as much as another type being shown.
  const layout = value?.types.map((chip) => `${chip.id}:${chip.count}:${chip.current}`).join();
  // On a narrow screen the row scrolls: the type on screen is brought into it,
  // by moving the row alone and never the page.
  useEffect(() => {
    const nav = row.current;
    const chip = nav?.querySelector('[aria-current="page"]');
    if (!nav || !chip) return;
    const box = nav.getBoundingClientRect();
    const { left, right } = chip.getBoundingClientRect();
    if (right > box.right) nav.scrollLeft += right - box.right;
    else if (left < box.left) nav.scrollLeft -= box.left - left;
  }, [layout]);
  if (!value) return null;
  return (
    <nav ref={row} aria-label={t('pluginsArea.types.label')} className="mt-3.5 flex flex-wrap gap-2 max-[680px]:flex-nowrap max-[680px]:overflow-x-auto max-[680px]:[scrollbar-width:none]">
      {value.types.map((chip) => {
        const Icon = TYPE_ICONS[chip.id];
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

export function PluginWorlds({ value }: { value: PluginWorldsValue }): ReactElement {
  return (
    <PluginWorldsProvider value={value}>
      <Piece slot={PLUGINS_WORLDS_SLOT} Product={ProductPluginWorlds} />
    </PluginWorldsProvider>
  );
}

export function PluginTypes({ value }: { value: PluginTypesValue }): ReactElement {
  return (
    <PluginTypesProvider value={value}>
      <Piece slot={PLUGINS_TYPES_SLOT} Product={ProductPluginTypes} />
    </PluginTypesProvider>
  );
}

/** Which of the two the address on screen shows: an item's page, the modules and the import show neither. */
export function headOf(pathname: string, catalogOn: boolean): { worlds: boolean; types: boolean } {
  const space = spaceOfPath(pathname);
  if (space === 'skills') {
    const { view } = skillsLocation(pathname);
    return { worlds: view === 'home' || view === 'origin' || view === 'search', types: false };
  }
  if (space === 'connectors') {
    const { view } = connectorsLocation(pathname);
    return { worlds: view !== 'item', types: view === 'home' || view === 'category' || view === 'search' };
  }
  const { view } = pluginsLocation(pathname);
  return {
    worlds: view !== 'plugin' && view !== 'modules',
    // With the marketplace off the home is the installed list.
    types: view === 'search' || view === 'category' || (view === 'home' && catalogOn),
  };
}

export function AreaHead(): ReactElement | null {
  const pathname = usePathname();
  const params = useSearchParams();
  const rights = useWorldRights();
  const { installed, catalogOn } = usePluginsArea();
  const sources = useAreaSources();
  const entries = useBrowseEntries();

  const shown = headOf(pathname, catalogOn);
  const space = spaceOfPath(pathname);
  const state = space === 'skills'
    ? { type: null, domain: null, q: skillsLocation(pathname).view === 'search' ? params.get('q') ?? '' : '' }
    : browseState(pathname, params);
  const { q, domain, type } = state;
  const read = (status: string): boolean => status === 'ready' || status === 'failed';
  const listed = (!rights.plugins || installed !== null) && (!rights.connectors || read(sources.connectors.status));
  const found = q ? searchEntries(entries, q) : entries;

  const mainWorld = rights.plugins || rights.connectors;
  const worlds: PluginWorld[] = [];
  if (shown.worlds && mainWorld && rights.skills) {
    const terms = searchTerms(q);
    worlds.push({
      id: 'plugins',
      name: t('pluginsArea.worlds.plugins.name'),
      text: t('pluginsArea.worlds.plugins.text'),
      count: listed ? found.length : null,
      href: rights.plugins
        ? (q ? listHref(null, { q }) : PLUGINS_HOME)
        : (q ? spaceSearchHref('connectors', q) : CONNECTORS_HOME),
      current: space !== 'skills',
    });
    worlds.push({
      id: 'skills',
      name: t('pluginsArea.worlds.skills.name'),
      text: t('pluginsArea.worlds.skills.text'),
      count: read(sources.skills.status) ? (q ? searchSkills(sources.skills.items, terms).length : sources.skills.items.length) : null,
      href: q ? spaceSearchHref('skills', q) : SKILLS_HOME,
      current: space === 'skills',
    });
  }

  // Connectors alone are one type: nothing to filter.
  const allowed = rights.plugins ? BROWSE_TYPES.filter((id) => id !== 'mcp' || rights.connectors) : [];
  const counts = typeCounts(found.filter((entry) => inScope(entry, { type: null, domain })));
  const types: PluginTypeChip[] = shown.types && allowed.length > 0
    ? [
      { id: 'all', label: t('pluginsArea.types.all'), count: null, href: browseHref({ type: null, domain, q }), current: type === null },
      ...allowed.map((id): PluginTypeChip => ({
        id,
        label: t(`pluginsArea.types.${id}`),
        count: listed ? counts[id] : null,
        href: browseHref({ type: id, domain, q }),
        current: type === id,
      })),
    ]
    : [];

  if (worlds.length === 0 && types.length === 0) return null;
  const wide = space === 'plugins' && pluginsLocation(pathname).view === 'home' && catalogOn;
  return (
    <div className={cn('mx-auto w-full px-8 pt-[22px] max-[680px]:px-4 max-[680px]:pt-4', wide ? 'max-w-[1240px]' : 'max-w-[1080px]')} data-testid="area-head">
      {worlds.length > 0 && <PluginWorlds value={{ worlds }} />}
      {types.length > 0 && <PluginTypes value={{ types }} />}
    </div>
  );
}
