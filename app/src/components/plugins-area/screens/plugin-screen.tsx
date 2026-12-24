'use client';

/**
 * A plugin's page, one for every plugin: with the catalog's half for what it
 * lists, without it for a plugin or a module the catalog does not know.
 */
import type { ReactElement } from 'react';
import { MarketplacePluginRoute } from '@/components/marketplace/plugin-page';
import { PluginViewContext } from '@/components/plugin-page/context';
import { PluginPageView } from '@/components/plugin-page/view';
import { t } from '@/lib/i18n';
import { SHIPPED_PRO_PLUGINS } from '@/lib/plugin-pro';
import { usePluginsArea } from '../area-data';
import { AreaBackButton } from '../area-nav';
import { PluginEmptyState } from '../pieces';
import { useProStanding } from '../pro-actions';
import { ShippedProPage } from '../pro-plugin';
import { Loading, Screen } from '../screen-parts';

/** The ids the catalog can list: never a scoped one. */
const CATALOG_ID = /^[a-z0-9-]{3,40}$/;

function ShippedPro({ id }: { id: string }): ReactElement {
  return <ShippedProPage id={id} standing={useProStanding()} />;
}

export function PluginScreen({ id }: { id: string }): ReactElement {
  const { installed, views, catalogOn, catalog } = usePluginsArea();
  const view = views.find((candidate) => candidate.id === id) ?? null;
  const listable = catalogOn && !view?.bundled && CATALOG_ID.test(id);
  // Until the catalog answers, a local page would be painted then replaced.
  const waiting = installed === null || (listable && !view?.entry && catalog.status === null && catalog.error === null);

  if (waiting) return <Screen testId="plugins-plugin" reading><Loading /></Screen>;
  // A Pro plugin neither installed nor listed keeps the page Timon ships for it.
  if (!view && SHIPPED_PRO_PLUGINS.includes(id)) return <ShippedPro id={id} />;
  if (listable && (view?.entry || !view)) {
    return (
      <div data-testid="plugins-plugin">
        <PluginViewContext.Provider value={view}>
          <MarketplacePluginRoute key={id} id={id} />
        </PluginViewContext.Provider>
      </div>
    );
  }
  if (view?.installed) {
    return (
      <div data-testid="plugins-plugin">
        <PluginViewContext.Provider value={view}>
          <PluginPageView key={id} page={null} />
        </PluginViewContext.Provider>
      </div>
    );
  }
  return (
    <Screen testId="plugins-plugin" reading>
      <AreaBackButton />
      <PluginEmptyState title={t('pluginsPlugin.unknown')} />
    </Screen>
  );
}
