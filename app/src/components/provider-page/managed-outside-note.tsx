'use client';

import type { ReactElement } from 'react';
import { t } from '@/lib/i18n';

/** What stands where Install, Update or Sign in would be for a CLI managed outside Timon. */
export function ManagedOutsideNote(): ReactElement {
  return (
    <span className="whitespace-nowrap text-xs text-muted-foreground" data-managed-outside>
      {t('providerPage.managedOutside.note')}
    </span>
  );
}
