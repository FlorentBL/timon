'use client';

/** The mark of a Timon Pro plugin, beside its name. */
import type { ReactElement } from 'react';
import { t } from '@/lib/i18n';

export function ProBadge(): ReactElement {
  return (
    <span className="inline-flex h-5 shrink-0 items-center rounded-[7px] bg-primary px-2 text-[11.5px] font-semibold text-primary-foreground" data-pro-badge>
      {t('pluginsPro.badge')}
    </span>
  );
}
