'use client';

/**
 * The area's sidebar, the same everywhere: the one search, then the navigation.
 * Under 900 px the head of the content takes its place (`mobile-head.tsx`).
 */
import type { ReactElement } from 'react';
import { t } from '@/lib/i18n';
import { PluginsNav } from './plugins-nav';
import { SidebarSearch } from './sidebar-search';
import { useNarrow } from './use-narrow';

export function PluginsSidebar(): ReactElement {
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
          <PluginsNav />
        </>
      )}
    </aside>
  );
}
