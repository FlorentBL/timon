'use client';

/** The navigation of the Plugins space: views, categories that hold something, then the modules and the install of a file. */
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
import { SpaceNav } from './space-nav';

export function PluginsNav(): ReactElement {
  const location = pluginsLocation(usePathname());
  const { installed, views, catalogOn } = usePluginsArea();
  const updates = views.filter((view) => view.update).length;
  const categories = categoryCounts(directoryViews(views));
  // With the module off, the area's home is the installed list.
  const onInstalled = location.view === 'installed' || (location.view === 'home' && installed !== null && !catalogOn);

  return (
    <SpaceNav
      views={(
        <>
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
        </>
      )}
      sectionLabel={t('pluginsArea.sidebar.categories')}
      sections={categories.length > 0 && categories.map(({ category, count }) => {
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
      footer={(
        <>
          <ModulesEntry current={location.view === 'modules'} />
          <InstallFileEntry />
        </>
      )}
    />
  );
}
