'use client';

/**
 * The Plugins sidebar: search, then the navigation of the space. Under 900 px
 * it is a band on top of the content: the search, the views, the categories,
 * each scrolling sideways.
 */
import type { ReactElement } from 'react';
import { t } from '@/lib/i18n';
import { PluginsNav } from './plugins-nav';
import { SidebarSearch } from './sidebar-search';

export function PluginsSidebar(): ReactElement {
  return (
    <aside
      aria-label={t('pluginsArea.sidebar.label')}
      className="timon-island flex w-[244px] shrink-0 flex-col overflow-auto px-2.5 pb-2.5 pt-4 text-sm max-[900px]:w-full max-[900px]:overflow-visible max-[900px]:p-2"
    >
      <h2 className="m-0 px-2.5 pb-3 text-[17px] font-semibold max-[900px]:sr-only">{t('pluginsArea.sidebar.label')}</h2>
      <SidebarSearch />
      <PluginsNav />
    </aside>
  );
}
