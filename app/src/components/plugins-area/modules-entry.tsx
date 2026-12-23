'use client';

/**
 * The sidebar's way to the product's modules. Alone in its file: where this
 * entry lives is not settled, so moving it must not touch the sidebar.
 */
import type { ReactElement } from 'react';
import { Boxes } from 'lucide-react';
import { t } from '@/lib/i18n';
import { moduleViews } from '@/lib/plugin-view';
import { PLUGINS_MODULES } from '@/lib/plugins-routes';
import { usePluginsArea } from './area-data';
import { SidebarLink } from './sidebar-link';

export function ModulesEntry({ current }: { current: boolean }): ReactElement {
  const count = moduleViews(usePluginsArea().views).length;
  return (
    <SidebarLink href={PLUGINS_MODULES} current={current} icon={<Boxes className="h-4 w-4" aria-hidden />} count={count || null}>
      {t('pluginsArea.sidebar.modules')}
    </SidebarLink>
  );
}
