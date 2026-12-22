'use client';

/**
 * A plugin's page. The catalog's page (`marketplace.page`) for what it lists,
 * with what this machine can do to an installed plugin above it; a local page
 * for a plugin or a module the catalog does not know.
 */
import { useState, type ReactElement } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { VoiceDestinationLines } from '@/components/dictation/voice-destination-lines';
import { MarketplacePluginRoute } from '@/components/marketplace/plugin-page';
import { PluginDetailDialog } from '@/components/plugin-detail-dialog';
import { CatalogTrustBadge } from '@/components/plugin-install-catalog';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import type { PluginView } from '@/lib/plugin-view';
import { cn } from '@/lib/utils';
import { usePluginsArea } from '../area-data';
import { AreaBackButton } from '../area-nav';
import { PluginEmptyState } from '../pieces';
import { AreaNotices, Loading, replaceAddress, Screen } from '../screen-parts';
import { EnableSwitch, InstallAction, rowMeta, ViewTile, viewStates } from '../view-row';

/** The ids the catalog can list: never a scoped one. */
const CATALOG_ID = /^[a-z0-9-]{3,40}$/;

function Manage({ view, update }: { view: PluginView; update: boolean }): ReactElement {
  const params = useSearchParams();
  const pathname = usePathname();
  const { cards, toggle, busy } = usePluginsArea();
  // `?sheet=1`: a notification sent the reader to approve something there.
  const [open, setOpen] = useState(params.get('sheet') === '1');
  return (
    <div className="flex flex-wrap items-center justify-end gap-3 max-[680px]:w-full max-[680px]:justify-start" data-testid="plugin-manage">
      {update && view.update && <InstallAction view={view} />}
      <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(true)}>{t('pluginsPlugin.settings')}</Button>
      <EnableSwitch view={view} />
      <PluginDetailDialog
        plugin={view.card}
        catalog={cards}
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next && params.get('sheet')) replaceAddress(pathname);
        }}
        onToggle={toggle}
        busyId={busy}
      />
    </div>
  );
}

function LocalPage({ view }: { view: PluginView }): ReactElement {
  return (
    <Screen testId="plugins-plugin">
      <AreaBackButton />
      <header className="mt-4 flex flex-wrap items-center gap-[22px]">
        <ViewTile view={view} size="lg" />
        <div className="min-w-0 flex-1">
          <h1 className="m-0 text-[30px] font-semibold leading-tight -tracking-[0.018em] max-[680px]:text-[24px]">{view.name}</h1>
          <p className="m-0 mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px] text-muted-foreground">
            {[...rowMeta(view), view.version, ...viewStates(view)].map((line) => line && <span key={line}>{line}</span>)}
            {view.trust && <CatalogTrustBadge trust={view.trust} plain />}
          </p>
        </div>
        <Manage view={view} update />
      </header>
      {view.description && <p className="m-0 mt-[18px] max-w-[62ch] text-[16.5px] leading-normal">{view.description}</p>}
      {view.refusal && (
        <p className={cn('m-0 mt-4 rounded-2xl bg-card px-4 py-3 text-[13.5px]', view.revoked ? 'text-destructive' : 'text-warning')}>{view.refusal}</p>
      )}
      {/* Where a dictation engine sends the voice is never a click away. */}
      <div className="mt-4"><VoiceDestinationLines lines={view.card.voice ?? []} /></div>
      <AreaNotices />
    </Screen>
  );
}

export function PluginScreen({ id }: { id: string }): ReactElement {
  const { installed, views, catalogOn, catalog } = usePluginsArea();
  const view = views.find((candidate) => candidate.id === id) ?? null;
  const listable = catalogOn && !view?.bundled && CATALOG_ID.test(id);
  // Until the catalog answers, a local page would be painted then replaced.
  const waiting = installed === null || (listable && !view?.entry && catalog.status === null && catalog.error === null);

  if (waiting) return <Screen testId="plugins-plugin"><Loading /></Screen>;
  if (listable && (view?.entry || !view)) {
    return (
      <div data-testid="plugins-plugin">
        {view?.installed && (
          <div className="mx-auto max-w-[1080px] px-8 pt-5 max-[680px]:px-4">
            <Manage view={view} update={false} />
          </div>
        )}
        <MarketplacePluginRoute id={id} />
      </div>
    );
  }
  if (view?.installed) return <LocalPage view={view} />;
  return (
    <Screen testId="plugins-plugin">
      <AreaBackButton />
      <PluginEmptyState title={t('pluginsPlugin.unknown')} />
    </Screen>
  );
}
