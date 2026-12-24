'use client';

/**
 * The Plugins sidebar: the one search, then the navigation of the world on
 * screen (plugins with their MCP connectors, or skills). Under 900 px the head
 * of the content takes its place (`mobile-head.tsx`).
 */
import type { ReactElement } from 'react';
import { usePathname } from 'next/navigation';
import { t } from '@/lib/i18n';
import { spaceOfPath } from '@/lib/plugins-routes';
import { PluginsNav } from './plugins-nav';
import { SidebarSearch } from './sidebar-search';
import { SkillsNav } from './skills/sidebar-nav';
import { useNarrow } from './use-narrow';

export function PluginsSidebar(): ReactElement {
  const Nav = spaceOfPath(usePathname()) === 'skills' ? SkillsNav : PluginsNav;
  const narrow = useNarrow();
  return (
    <aside
      aria-label={t('pluginsArea.sidebar.label')}
      className="timon-island flex w-[244px] shrink-0 flex-col overflow-auto px-2.5 pb-2.5 pt-4 text-sm max-[900px]:hidden"
    >
      {/* Empty when narrow: its search must not answer `/` twice. */}
      {narrow !== true && (
        <>
          <SidebarSearch />
          <Nav />
        </>
      )}
    </aside>
  );
}
