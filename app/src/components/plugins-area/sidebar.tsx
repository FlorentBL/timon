'use client';

/**
 * The Plugins sidebar: search, views, categories that hold something, then the
 * modules and the install of a file. Under 900 px it is a band on top of the
 * content: the search, the views, the categories, each scrolling sideways.
 */
import type { ReactElement } from 'react';
import { usePathname } from 'next/navigation';
import { Compass, PackageCheck } from 'lucide-react';
import { t } from '@/lib/i18n';
import { categoryCounts, directoryViews } from '@/lib/plugin-view';
import { listHref, PLUGINS_HOME, PLUGINS_INSTALLED, pluginsLocation } from '@/lib/plugins-routes';
import { usePluginsArea } from './area-data';
import { InstallFileEntry } from './install-entry';
import { ModulesEntry } from './modules-entry';
import { CATEGORY_ICONS } from './pieces';
import { SidebarLink } from './sidebar-link';
import { SidebarSearch } from './sidebar-search';

const BAND = 'max-[900px]:flex-row max-[900px]:overflow-x-auto max-[900px]:[scrollbar-width:none]';

export function PluginsSidebar(): ReactElement {
  const location = pluginsLocation(usePathname());
  const { installed, views, catalogOn } = usePluginsArea();
  const updates = views.filter((view) => view.update).length;
  const categories = categoryCounts(directoryViews(views));
  // With the module off, the area's home is the installed list.
  const onInstalled = location.view === 'installed' || (location.view === 'home' && installed !== null && !catalogOn);

  return (
    <aside
      aria-label={t('pluginsArea.sidebar.label')}
      className="timon-island flex w-[244px] shrink-0 flex-col overflow-auto px-2.5 pb-2.5 pt-4 text-sm max-[900px]:w-full max-[900px]:overflow-visible max-[900px]:p-2"
    >
      <h2 className="m-0 px-2.5 pb-3 text-[17px] font-semibold max-[900px]:sr-only">{t('pluginsArea.sidebar.label')}</h2>
      <SidebarSearch />
      <nav className="mt-3 flex min-h-0 flex-1 flex-col gap-px max-[900px]:mt-1.5 max-[900px]:gap-1.5">
        <div className={`flex flex-col gap-px ${BAND}`}>
          {catalogOn && (
            <SidebarLink href={PLUGINS_HOME} current={location.view === 'home'} icon={<Compass className="h-4 w-4" aria-hidden />}>
              {t('pluginsArea.sidebar.discover')}
            </SidebarLink>
          )}
          <SidebarLink
            href={PLUGINS_INSTALLED}
            current={onInstalled}
            icon={<PackageCheck className="h-4 w-4" aria-hidden />}
            count={updates || null}
            hot
          >
            {t('pluginsArea.sidebar.installed')}
          </SidebarLink>
          {/* In the band the footer's two entries follow the views. */}
          <div className="contents min-[901px]:hidden">
            <ModulesEntry current={location.view === 'modules'} />
            <InstallFileEntry />
          </div>
        </div>
        {categories.length > 0 && (
          <>
            <p className="m-0 px-2.5 pb-1.5 pt-3.5 text-[12px] text-muted-foreground max-[900px]:sr-only">{t('pluginsArea.sidebar.categories')}</p>
            <div className={`flex flex-col gap-px ${BAND}`}>
              {categories.map(({ category, count }) => {
                const Icon = CATEGORY_ICONS[category];
                return (
                  <SidebarLink
                    key={category}
                    href={listHref(category)}
                    current={location.view === 'category' && location.category === category}
                    icon={<Icon className="h-4 w-4" aria-hidden />}
                    count={count}
                  >
                    {t(`pluginsArea.categories.${category}.name`)}
                  </SidebarLink>
                );
              })}
            </div>
          </>
        )}
        <div className="mt-auto flex flex-col gap-px pt-3.5 max-[900px]:hidden">
          <ModulesEntry current={location.view === 'modules'} />
          <InstallFileEntry />
        </div>
      </nav>
    </aside>
  );
}
