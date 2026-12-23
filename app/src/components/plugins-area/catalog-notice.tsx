'use client';

/** What the reader must know of the catalog's copy: unreadable, old, or never read. */
import type { ReactElement } from 'react';
import { CloudOff, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { catalogIsStale } from '@/lib/marketplace';
import { usePluginsArea } from './area-data';

export function CatalogNotice(): ReactElement | null {
  const { catalogOn, catalog, retryCatalog } = usePluginsArea();
  if (!catalogOn) return null;
  const { error, status } = catalog;
  if (error) {
    return (
      <div className="mt-4 flex flex-wrap items-center gap-3 text-sm text-muted-foreground" role="alert" data-testid="discover-error" data-failure={error.failure}>
        <span>{error.message}</span>
        {error.failure !== 'off' && (
          <Button type="button" variant="ghost" size="sm" onClick={retryCatalog}>
            <RotateCw aria-hidden />
            {t('pluginsPage.discover.retry')}
          </Button>
        )}
      </div>
    );
  }
  if (!status) return null;
  if (status.index.seq === null) {
    // A first read that failed will not show "in a moment": say so.
    const why = !status.online ? 'notReadOffline' : status.lastRefresh?.outcome === 'failed' ? 'notReadFailed' : 'notReadYet';
    return (
      <p className="m-0 mt-4 text-sm text-muted-foreground" data-testid="discover-never-read">
        {t(`pluginsPage.discover.${why}`)}
      </p>
    );
  }
  if (!catalogIsStale(status)) return null;
  return (
    <p className="m-0 mt-4 flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-[12px] text-muted-foreground" role="status" data-testid="discover-stale">
      <CloudOff className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {t(status.online ? 'pluginsPage.discover.stale' : 'pluginsPage.discover.offline')}
    </p>
  );
}
