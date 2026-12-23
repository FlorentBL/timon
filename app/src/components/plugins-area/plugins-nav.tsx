'use client';

/**
 * The navigation of the plugins' world, MCP connectors included: views, what a
 * plugin or a connector is for, then the modules, the install of a file and a
 * server to add.
 */
import type { ReactElement } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  Activity, AudioLines, Blocks, Briefcase, CodeXml, Compass, CreditCard, Database, MessageCircle, PackageCheck,
  Palette, PenLine, Plus, Users, type LucideIcon,
} from 'lucide-react';
import { t } from '@/lib/i18n';
import { domainCounts, type BrowseDomain } from '@/lib/plugin-browse';
import {
  browseHref, browseState, CONNECTORS_CONNECTED, CONNECTORS_HOME, connectorsLocation, listHref, PLUGINS_HOME,
  PLUGINS_INSTALLED, pluginsLocation, spaceOfPath,
} from '@/lib/plugins-routes';
import { usePluginsArea } from './area-data';
import { useBrowseEntries, useWorldRights } from './browse';
import { useMayManageConnectors } from './connectors/access';
import { InstallFileEntry } from './install-entry';
import { ModulesEntry } from './modules-entry';
import { ProEntry } from './pro-entry';
import { SidebarLink } from './sidebar-link';
import { useAreaSources } from './sources';
import { SpaceNav } from './space-nav';

const DOMAIN_ICONS: Record<BrowseDomain, LucideIcon> = {
  communication: MessageCircle,
  development: CodeXml,
  publishing: PenLine,
  agents: Users,
  voice: AudioLines,
  monitoring: Activity,
  productivity: Briefcase,
  data: Database,
  design: Palette,
  payments: CreditCard,
  other: Blocks,
};

export function PluginsNav(): ReactElement {
  const pathname = usePathname();
  const params = useSearchParams();
  const rights = useWorldRights();
  const mayManage = useMayManageConnectors();
  const { installed, views, catalogOn } = usePluginsArea();
  const connectors = useAreaSources().connectors.items;
  const entries = useBrowseEntries();

  const space = spaceOfPath(pathname);
  const plugins = pluginsLocation(pathname);
  const mcp = connectorsLocation(pathname);
  const updates = rights.plugins ? views.filter((view) => view.update).length : 0;
  const waiting = rights.connectors ? connectors.filter((entry) => entry.item.state === 'attention').length : 0;
  const onDiscover = space === 'connectors' ? mcp.view === 'home' : plugins.view === 'home';
  // With the module off, the area's home is the installed list.
  const onInstalled = space === 'connectors'
    ? mcp.view === 'connected'
    : plugins.view === 'installed' || (plugins.view === 'home' && installed !== null && !catalogOn);
  // An item's page lights the domain it sits in.
  const domain = space === 'connectors' && mcp.view === 'item'
    ? entries.find((entry) => entry.key === `connector:${mcp.id}`)?.domain ?? null
    : space === 'plugins' && plugins.view === 'plugin'
      ? entries.find((entry) => entry.key === `plugin:${plugins.id}`)?.domain ?? null
      : browseState(pathname, params).domain;
  const hrefOf = (id: BrowseDomain): string => (rights.plugins ? listHref(id) : browseHref({ type: 'mcp', domain: id, q: '' }));
  const sections = domainCounts(entries);

  return (
    <SpaceNav
      views={(
        <>
          {(!rights.plugins || catalogOn) && (
            <SidebarLink
              href={rights.plugins ? PLUGINS_HOME : CONNECTORS_HOME}
              current={onDiscover && !onInstalled}
              icon={<Compass className="h-4 w-4" aria-hidden />}
            >
              {t('pluginsArea.sidebar.discover')}
            </SidebarLink>
          )}
          <SidebarLink
            href={rights.plugins ? PLUGINS_INSTALLED : CONNECTORS_CONNECTED}
            current={onInstalled}
            icon={<PackageCheck className="h-4 w-4" aria-hidden />}
            count={updates + waiting || null}
            hot
          >
            {t(rights.plugins ? 'pluginsArea.sidebar.installed' : 'pluginsArea.connectors.connected')}
          </SidebarLink>
          {rights.plugins && <ProEntry current={space === 'plugins' && plugins.view === 'pro'} />}
        </>
      )}
      sectionLabel={t('pluginsArea.sidebar.categories')}
      sections={sections.length > 0 && sections.map((entry) => {
        const Icon = DOMAIN_ICONS[entry.domain];
        return (
          <SidebarLink
            key={entry.domain}
            href={hrefOf(entry.domain)}
            current={domain === entry.domain}
            icon={<Icon className="h-4 w-4" aria-hidden />}
            count={entry.count}
          >
            {t(`pluginsArea.categories.${entry.domain}.name`)}
          </SidebarLink>
        );
      })}
      footer={(
        <>
          {rights.plugins && (
            <>
              <ModulesEntry current={space === 'plugins' && plugins.view === 'modules'} />
              <InstallFileEntry />
            </>
          )}
          {rights.connectors && mayManage && (
            <SidebarLink href={`${CONNECTORS_HOME}?new=1`} current={false} icon={<Plus className="h-4 w-4" aria-hidden />}>
              {t('pluginsArea.connectors.add')}
            </SidebarLink>
          )}
        </>
      )}
    />
  );
}
