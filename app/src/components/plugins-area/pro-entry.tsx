'use client';

/** The "Timon Pro" entry of the column, under Installed. */
import type { ReactElement } from 'react';
import { Sparkles } from 'lucide-react';
import { t } from '@/lib/i18n';
import { PLUGINS_PRO } from '@/lib/plugins-routes';
import { SidebarLink } from './sidebar-link';

export function ProEntry({ current }: { current: boolean }): ReactElement {
  return (
    <SidebarLink href={PLUGINS_PRO} current={current} icon={<Sparkles className="h-4 w-4" aria-hidden />}>
      {t('pluginsPro.name')}
    </SidebarLink>
  );
}
