'use client';

/**
 * The way to the product's modules. Alone in its file: where this entry lives
 * is not settled, so moving it must not touch the navigation.
 */
import { Boxes } from 'lucide-react';
import { t } from '@/lib/i18n';
import { moduleViews } from '@/lib/plugin-view';
import { PLUGINS_MODULES } from '@/lib/plugins-routes';
import { usePluginsArea } from './area-data';
import type { SpaceGesture } from './space-nav';

export function useModulesGesture(current: boolean): SpaceGesture {
  const count = moduleViews(usePluginsArea().views).length;
  return {
    id: 'modules',
    href: PLUGINS_MODULES,
    current,
    icon: Boxes,
    label: t('pluginsArea.sidebar.modules'),
    count: count || null,
    sheet: { icon: Boxes, title: t('pluginsArea.mobile.modules.title'), text: t('pluginsArea.mobile.modules.text'), rank: 5 },
  };
}
