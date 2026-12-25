'use client';

/**
 * What stands under the head while a view is on its way: the `loading.tsx` of
 * the area's segments and the shell's own boundary. The sidebar and the head
 * stay where they are.
 */
import type { ReactElement } from 'react';
import { Loader2 } from 'lucide-react';
import { t } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { CATALOG_COLUMN } from './column';

export function AreaPending(): ReactElement {
  return (
    // Tall enough for the scroll not to collapse between two views.
    <div className={cn(CATALOG_COLUMN, 'flex min-h-[60vh] justify-center pt-20')} role="status" data-testid="area-pending">
      {/* Shown late: a view that comes at once must not flash a spinner. */}
      <span className="h-fit text-muted-foreground animate-in fade-in-0 delay-300 fill-mode-both">
        <Loader2 aria-hidden className="size-5 animate-spin motion-reduce:animate-none" />
        <span className="sr-only">{t('common.loading')}</span>
      </span>
    </div>
  );
}
