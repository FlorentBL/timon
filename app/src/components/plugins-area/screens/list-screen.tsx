'use client';

/**
 * The search, a domain's page and a type's: plugins and MCP connectors as one
 * grid, its filters and its order in the address. Each is read apart: the one
 * that fails says so and leaves the other's answer on screen.
 */
import { useMemo, type ReactElement } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { t } from '@/lib/i18n';
import { inScope } from '@/lib/plugin-browse';
import { searchTerms } from '@/lib/plugin-search';
import { directoryViews, filterViews } from '@/lib/plugin-view';
import { MCP_FEATURED_SLOT, McpTabProvider } from '@/lib/mcp-tab-context';
import { Slot } from '@/lib/plugin-host/render';
import { browseState, filtersHref, listHref, readFilters, spaceOfPath, type ListFilters } from '@/lib/plugins-routes';
import { AlsoIn, SourceNotice, useStandings } from '../also-in';
import { usePluginsArea } from '../area-data';
import { connectorBrowseEntry, pluginEntry, useWorldRights } from '../browse';
import { CatalogNotice } from '../catalog-notice';
import { searchConnectors } from '../connectors/source';
import { AreaNotices, replaceAddress, Screen, ScreenHead } from '../screen-parts';
import { useAreaSources } from '../sources';
import { PluginResults, useCatalogRead } from './plugin-results';

export function ListScreen(): ReactElement {
  const params = useSearchParams();
  const pathname = usePathname();
  const rights = useWorldRights();
  const { views } = usePluginsArea();
  const connectors = useAreaSources().connectors.items;
  const standing = useStandings().connectors;
  const { type, domain, q } = browseState(pathname, params);
  // The connectors' search keeps its own address, the type already said by it.
  const onConnectors = spaceOfPath(pathname) === 'connectors';
  const filters: ListFilters = { ...readFilters(params), type, q };
  const write = (next: Partial<ListFilters>): void => replaceAddress(onConnectors
    ? filtersHref(pathname, { ...filters, ...next, type: null })
    : listHref(domain, { ...filters, ...next }));

  const found = filterViews(
    rights.plugins ? directoryViews(views).filter((view) => inScope(pluginEntry(view), { type, domain })) : [],
    { q },
  );
  const withConnectors = rights.connectors && (type === null || type === 'mcp');
  const inDomain = withConnectors
    ? connectors.filter((entry) => inScope(connectorBrowseEntry(entry), { type, domain }))
    : [];
  const foundConnectors = q ? searchConnectors(inDomain, searchTerms(q)) : inDomain;
  const reading = withConnectors && (standing.status === 'idle' || standing.status === 'loading');
  const domainName = domain ? t(`pluginsArea.categories.${domain}.name`) : null;
  const typeName = type ? t(`pluginsArea.types.${type}`) : null;
  const total = found.length + foundConnectors.length;
  const tab = useMemo(() => ({ query: q }), [q]);

  // No count while a list is still being read: "0 results" would be a guess.
  const { pending } = useCatalogRead();
  const unread = (pending && rights.plugins) || reading;
  const title = q && !(unread && total === 0)
    ? t('pluginsList.results', { count: total, query: q })
    : domainName ?? typeName ?? (withConnectors ? t('pluginsArea.worlds.plugins.name') : t('pluginsList.all'));

  return (
    <Screen testId="plugins-list">
      <ScreenHead title={title} subtitle={domain && !q ? t(`pluginsArea.categories.${domain}.text`) : null} />
      {domain && q && (
        <p className="m-0 mt-1.5 text-muted-foreground">
          {t('pluginsList.within', { category: domainName! })}{' '}
          <Link href={listHref(null, filters)} className="rounded font-medium text-primary underline-offset-4 hover:underline">
            {t('pluginsList.everywhere')}
          </Link>
        </p>
      )}
      {withConnectors && <SourceNotice space="connectors" standing={standing} />}
      {rights.plugins && type !== 'mcp' && <CatalogNotice />}
      {rights.plugins && <AreaNotices />}
      <PluginResults
        found={found}
        connectors={foundConnectors}
        filters={filters}
        write={write}
        showCategory={false}
        layout="card"
        reading={reading}
        connectorsOnly={!rights.plugins || type === 'mcp'}
        wanted={q || domainName || ''}
      />
      {/* A plugin's section of the connectors' page filters with the words typed. */}
      {onConnectors && q && (
        <div className="mt-8">
          <McpTabProvider value={tab}>
            <Slot name={MCP_FEATURED_SLOT} />
          </McpTabProvider>
        </div>
      )}
      {/* A domain is a place of this world: only a search reaches the skills. */}
      {!domain && <AlsoIn space={onConnectors ? 'connectors' : 'plugins'} only={['skills']} />}
    </Screen>
  );
}
