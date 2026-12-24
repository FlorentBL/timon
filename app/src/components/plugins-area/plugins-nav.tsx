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
  Palette, PenLine, Plug, Plus, Users, type LucideIcon,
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
import { useInstallFile } from './install-entry';
import { useModulesGesture } from './modules-entry';
import { proEntry } from './pro-entry';
import { useAreaSources } from './sources';
import { SpaceNav, type SpaceEntry, type SpaceGesture, type SpaceModel } from './space-nav';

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

/** The column's navigation of this world. */
export function PluginsNav(): ReactElement {
  const install = useInstallFile();
  return (
    <>
      <SpaceNav model={usePluginsNav(install.gesture)} />
      {install.dialog}
    </>
  );
}

export function usePluginsNav(installFile: SpaceGesture | null): SpaceModel {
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
  const modules = useModulesGesture(space === 'plugins' && plugins.view === 'modules');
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

  const spaceViews: SpaceEntry[] = [];
  if (!rights.plugins || catalogOn) {
    spaceViews.push({
      id: 'discover',
      href: rights.plugins ? PLUGINS_HOME : CONNECTORS_HOME,
      current: onDiscover && !onInstalled,
      icon: Compass,
      label: t('pluginsArea.sidebar.discover'),
    });
  }
  spaceViews.push({
    id: 'installed',
    href: rights.plugins ? PLUGINS_INSTALLED : CONNECTORS_CONNECTED,
    current: onInstalled,
    icon: PackageCheck,
    label: t(rights.plugins ? 'pluginsArea.sidebar.installed' : 'pluginsArea.connectors.connected'),
    count: updates + waiting || null,
    hot: true,
  });
  if (rights.plugins) spaceViews.push(proEntry(space === 'plugins' && plugins.view === 'pro'));

  const gestures: SpaceGesture[] = [];
  if (rights.plugins) {
    gestures.push(modules);
    if (installFile) gestures.push(installFile);
  }
  if (rights.connectors && mayManage) {
    gestures.push({
      id: 'add-server',
      href: `${CONNECTORS_HOME}?new=1`,
      current: false,
      icon: Plus,
      label: t('pluginsArea.connectors.add'),
      sheet: { icon: Plug, title: t('pluginsArea.mobile.server.title'), text: t('pluginsArea.mobile.server.text'), rank: 1 },
    });
  }

  return {
    views: spaceViews,
    sectionLabel: t('pluginsArea.sidebar.categories'),
    sections: domainCounts(entries).map((entry) => ({
      id: entry.domain,
      href: hrefOf(entry.domain),
      current: domain === entry.domain,
      icon: DOMAIN_ICONS[entry.domain],
      label: t(`pluginsArea.categories.${entry.domain}.name`),
      count: entry.count,
    })),
    gestures,
  };
}
