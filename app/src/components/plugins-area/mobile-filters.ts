'use client';

/**
 * What the narrow screen's "Filters" sheet offers: types and categories
 * together (skills: their origins). Each option is an address, the one source
 * of what is chosen: following a chosen one takes it off.
 */
import { usePathname, useSearchParams } from 'next/navigation';
import { t } from '@/lib/i18n';
import { inScope, type BrowseDomain } from '@/lib/plugin-browse';
import { PLUGINS_TYPES_SLOT } from '@/lib/plugin-host/slots';
import {
  browseHref, browseState, connectorsLocation, pluginsLocation, SKILLS_HOME, skillsLocation, spaceOfPath,
} from '@/lib/plugins-routes';
import { usePluginsArea } from './area-data';
import { searchEntries, useBrowseEntries, useWorldRights } from './browse';
import { headOf, useHeadValues } from './head';
import { useClaimed } from './pieces';
import { useAreaSources } from './sources';
import type { SpaceEntry } from './space-nav';

export type FilterOption = { id: string; label: string; count: number | null; current: boolean; href: string };

export type MobileFilters = {
  groups: Array<{ id: string; label: string; options: FilterOption[] }>;
  active: FilterOption[];
  clearHref: string;
};

/** The page of one plugin, connector or skill. */
export function isItemPage(pathname: string): boolean {
  const space = spaceOfPath(pathname);
  if (space === 'skills') return skillsLocation(pathname).view === 'item';
  if (space === 'connectors') return connectorsLocation(pathname).view === 'item';
  return pluginsLocation(pathname).view === 'plugin';
}

/** `null` where there is nothing to filter. */
export function useMobileFilters(sections: SpaceEntry[], sectionLabel: string): MobileFilters | null {
  const pathname = usePathname();
  const params = useSearchParams();
  const rights = useWorldRights();
  const { catalogOn } = usePluginsArea();
  const skills = useAreaSources().skills.items;
  const entries = useBrowseEntries();
  const { types } = useHeadValues(true);
  // A plugin that redraws the types keeps them on screen: not said twice.
  const ownTypes = useClaimed(PLUGINS_TYPES_SLOT);
  if (isItemPage(pathname)) return null;

  const groups: MobileFilters['groups'] = [];
  let clearHref = SKILLS_HOME;
  const add = (id: string, label: string, options: FilterOption[]): void => {
    if (options.length > 0) groups.push({ id, label, options });
  };

  if (spaceOfPath(pathname) === 'skills') {
    const options = sections.map((section): FilterOption => ({
      id: section.id,
      label: section.label,
      count: section.count ?? null,
      current: section.current,
      href: section.current ? SKILLS_HOME : section.href,
    }));
    if (skills.length > 0 || options.some((option) => option.current)) add('origin', sectionLabel, options);
  } else {
    const { type, domain, q } = headOf(pathname, catalogOn).types
      ? browseState(pathname, params)
      : { type: null, domain: null, q: '' };
    // Connectors alone are one type, held by their addresses.
    const scope = rights.plugins ? type : 'mcp';
    clearHref = browseHref({ type: rights.plugins ? null : 'mcp', domain: null, q });
    add('type', t('pluginsArea.types.label'), ownTypes ? [] : types.filter((chip) => chip.id !== 'all').map((chip) => ({
      id: chip.id,
      label: chip.label,
      count: chip.count,
      current: chip.current,
      href: chip.current ? browseHref({ type: null, domain, q }) : chip.href,
    })));
    const found = q ? searchEntries(entries, q) : entries;
    add('domain', sectionLabel, sections.map((section) => {
      const id = section.id as BrowseDomain;
      const current = domain === id;
      return {
        id,
        label: section.label,
        count: found.filter((entry) => inScope(entry, { type: scope, domain: id })).length,
        current,
        href: browseHref({ type: scope, domain: current ? null : id, q }),
      };
    }));
  }

  if (groups.length === 0) return null;
  return { groups, active: groups.flatMap((group) => group.options.filter((option) => option.current)), clearHref };
}
