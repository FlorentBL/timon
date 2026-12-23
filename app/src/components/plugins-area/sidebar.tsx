'use client';

/**
 * The Plugins sidebar: the switch between the three spaces, the one search, then
 * the navigation of the space on screen. Under 900 px it is a band on top of the
 * content: the switch, the search, the views, the groups, each scrolling
 * sideways.
 */
import type { ReactElement } from 'react';
import { usePathname } from 'next/navigation';
import { t } from '@/lib/i18n';
import { spaceOfPath } from '@/lib/plugins-routes';
import { ConnectorsNav } from './connectors/sidebar-nav';
import { PluginsNav } from './plugins-nav';
import { SidebarSearch } from './sidebar-search';
import { SkillsNav } from './skills/sidebar-nav';
import { SpaceSwitch } from './space-switch';

const NAVS = { plugins: PluginsNav, connectors: ConnectorsNav, skills: SkillsNav };

export function PluginsSidebar(): ReactElement {
  const space = spaceOfPath(usePathname());
  const Nav = NAVS[space];
  return (
    <aside
      aria-label={t('pluginsArea.sidebar.label')}
      className="timon-island flex w-[244px] shrink-0 flex-col overflow-auto px-2.5 pb-2.5 pt-4 text-sm max-[900px]:w-full max-[900px]:overflow-visible max-[900px]:p-2"
    >
      <SpaceSwitch space={space} />
      <SidebarSearch />
      <Nav />
    </aside>
  );
}
