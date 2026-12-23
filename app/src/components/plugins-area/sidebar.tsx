'use client';

/**
 * The Plugins sidebar: the one search, then the navigation of the world on
 * screen (plugins with their MCP connectors, or skills). Under 900 px it is a
 * band on top of the content: the search, the views, the groups, each scrolling
 * sideways.
 */
import type { ReactElement } from 'react';
import { usePathname } from 'next/navigation';
import { t } from '@/lib/i18n';
import { spaceOfPath } from '@/lib/plugins-routes';
import { PluginsNav } from './plugins-nav';
import { SidebarSearch } from './sidebar-search';
import { SkillsNav } from './skills/sidebar-nav';

export function PluginsSidebar(): ReactElement {
  const Nav = spaceOfPath(usePathname()) === 'skills' ? SkillsNav : PluginsNav;
  return (
    <aside
      aria-label={t('pluginsArea.sidebar.label')}
      className="timon-island flex w-[244px] shrink-0 flex-col overflow-auto px-2.5 pb-2.5 pt-4 text-sm max-[900px]:w-full max-[900px]:overflow-visible max-[900px]:p-2"
    >
      <SidebarSearch />
      <Nav />
    </aside>
  );
}
