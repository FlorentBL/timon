/** The "Timon Pro" entry of a space's views, under Installed. */
import { Sparkles } from 'lucide-react';
import { t } from '@/lib/i18n';
import { PLUGINS_PRO } from '@/lib/plugins-routes';
import type { SpaceEntry } from './space-nav';

export function proEntry(current: boolean): SpaceEntry {
  return { id: 'pro', href: PLUGINS_PRO, current, icon: Sparkles, label: t('pluginsPro.name'), short: t('pluginsArea.mobile.pro') };
}
