'use client';

/**
 * The plugins and the MCP connectors of this viewer as one list, and who may
 * see which world: what the column, the type chips and the lists count.
 */
import { useMemo } from 'react';
import { usePathname } from 'next/navigation';
import { spaceGranted, type AreaSpace } from '@/lib/area-spaces';
import { useCapabilities } from '@/lib/capabilities';
import { compareText } from '@/lib/intl';
import { CONNECTOR_DOMAINS, PLUGIN_DOMAINS, pluginType, type BrowseDomain, type PluginType } from '@/lib/plugin-browse';
import { matchFields, searchTerms, type SearchHit } from '@/lib/plugin-search';
import { directoryViews, searchView, type PluginView } from '@/lib/plugin-view';
import { spaceOfPath, type PluginSort } from '@/lib/plugins-routes';
import { usePluginsArea } from './area-data';
import { connectorFields, type ConnectorEntry } from './connectors/source';
import { useAreaSources } from './sources';

export type BrowseEntry =
  | { kind: 'plugin'; key: string; type: PluginType; domain: BrowseDomain | null; view: PluginView }
  | { kind: 'connector'; key: string; type: 'mcp'; domain: BrowseDomain | null; connector: ConnectorEntry };

export function pluginEntry(view: PluginView): BrowseEntry {
  return { kind: 'plugin', key: `plugin:${view.id}`, type: pluginType(view), domain: PLUGIN_DOMAINS[view.category], view };
}

export function connectorBrowseEntry(connector: ConnectorEntry): BrowseEntry {
  const domain = connector.category ? CONNECTOR_DOMAINS[connector.category] : null;
  return { kind: 'connector', key: `connector:${connector.item.id}`, type: 'mcp', domain, connector };
}

export type WorldRights = Record<AreaSpace, boolean>;

/** A space whose menu entry is hidden stays open to the reader while they are on it. */
export function useWorldRights(): WorldRights {
  const caps = useCapabilities();
  const { offered } = useAreaSources();
  const current = spaceOfPath(usePathname());
  const shown = (space: AreaSpace): boolean => offered.includes(space) || (space === current && spaceGranted(caps, space));
  return { plugins: shown('plugins'), connectors: shown('connectors'), skills: shown('skills') };
}

/** Everything this viewer may browse: the modules of the product stay apart. */
export function useBrowseEntries(): BrowseEntry[] {
  const rights = useWorldRights();
  const { views } = usePluginsArea();
  const connectors = useAreaSources().connectors.items;
  return useMemo(() => [
    ...(rights.plugins ? directoryViews(views).map(pluginEntry) : []),
    ...(rights.connectors ? connectors.map(connectorBrowseEntry) : []),
  ], [rights.plugins, rights.connectors, views, connectors]);
}

function hitOf(entry: BrowseEntry, terms: readonly string[]): SearchHit | null {
  return entry.kind === 'plugin' ? searchView(entry.view, terms) : matchFields(terms, connectorFields(entry.connector));
}

export function searchEntries(entries: readonly BrowseEntry[], query: string): BrowseEntry[] {
  const terms = searchTerms(query);
  return entries.filter((entry) => hitOf(entry, terms) !== null);
}

export function entryName(entry: BrowseEntry): string {
  return entry.kind === 'plugin' ? entry.view.name : entry.connector.item.name;
}

export function entryInstalls(entry: BrowseEntry): number | null {
  return entry.kind === 'plugin' ? entry.view.installs : null;
}

/** As `sortViews` orders plugins; a connector has no install count. */
export function sortEntries(entries: readonly BrowseEntry[], sort: PluginSort, query = ''): BrowseEntry[] {
  const terms = searchTerms(query);
  const byName = (a: BrowseEntry, b: BrowseEntry): number => compareText(entryName(a), entryName(b));
  const byInstalls = (a: BrowseEntry, b: BrowseEntry): number => (entryInstalls(b) ?? 0) - (entryInstalls(a) ?? 0) || byName(a, b);
  if (sort === 'name') return [...entries].sort(byName);
  if (sort === 'installs' || terms.length === 0) return [...entries].sort(byInstalls);
  const scores = new Map(entries.map((entry) => [entry, hitOf(entry, terms)?.score ?? 0]));
  return [...entries].sort((a, b) => scores.get(b)! - scores.get(a)! || byInstalls(a, b));
}
