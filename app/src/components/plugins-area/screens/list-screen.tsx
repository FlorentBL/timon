'use client';

/**
 * The search, a domain's page and a type's: plugins, MCP connectors and skills
 * as one grid, its filters and its order in the address. Each is read apart:
 * the one that fails says so and leaves the others' answer on screen.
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
import { AlsoIn, SourceNotice } from '../also-in';
import { usePluginsArea } from '../area-data';
import { connectorBrowseEntry, pluginEntry, useSpaceRights } from '../browse';
import { CatalogNotice } from '../catalog-notice';
import { searchConnectors } from '../connectors/source';
import { AreaNotices, replaceAddress, Screen, ScreenHead } from '../screen-parts';
import { searchSkills } from '../skills/source';
import { useAreaSources } from '../sources';
import { PluginResults, useCatalogRead } from './plugin-results';

export function ListScreen(): ReactElement {
  const params = useSearchParams();
  const pathname = usePathname();
  const rights = useSpaceRights();
  const { views } = usePluginsArea();
  const sources = useAreaSources();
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
    ? sources.connectors.items.filter((entry) => inScope(connectorBrowseEntry(entry), { type, domain }))
    : [];
  const foundConnectors = q ? searchConnectors(inDomain, searchTerms(q)) : inDomain;
  // A skill says no domain: none is in a category. Without the plugins there is
  // no mixed list, so the connectors' own results hold connectors only.
  const withSkills = rights.plugins && rights.skills && domain === null && (type === null || type === 'skill');
  const skills = withSkills ? sources.skills.items : [];
  const foundSkills = q ? searchSkills(skills, searchTerms(q)) : skills;
  const read = (status: string): boolean => status === 'ready' || status === 'failed';
  const reading = (withConnectors && !read(sources.connectors.status)) || (withSkills && !read(sources.skills.status));
  const domainName = domain ? t(`pluginsArea.categories.${domain}.name`) : null;
  const typeName = type ? t(`pluginsArea.types.${type}`) : null;
  const total = found.length + foundConnectors.length + foundSkills.length;
  const tab = useMemo(() => ({ query: q }), [q]);

  // No count while a list is still being read: "0 results" would be a guess.
  const { pending } = useCatalogRead();
  const unread = (pending && rights.plugins) || reading;
  const title = q && !(unread && total === 0)
    ? t('pluginsList.results', { count: total, query: q })
    : domainName ?? typeName ?? (withConnectors || withSkills ? t('pluginsArea.types.all') : t('pluginsList.all'));
  const noPlugins = !rights.plugins || type === 'mcp' || type === 'skill';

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
      {withConnectors && <SourceNotice space="connectors" standing={sources.connectors} />}
      {withSkills && <SourceNotice space="skills" standing={sources.skills} />}
      {!noPlugins && <CatalogNotice />}
      {rights.plugins && <AreaNotices />}
      <PluginResults
        found={found}
        connectors={foundConnectors}
        skills={foundSkills}
        filters={filters}
        write={write}
        showCategory={false}
        layout="card"
        reading={reading}
        noPlugins={noPlugins}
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
      {onConnectors && <AlsoIn space="connectors" />}
    </Screen>
  );
}
