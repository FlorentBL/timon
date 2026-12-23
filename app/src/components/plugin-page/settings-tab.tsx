'use client';

/**
 * Everything an installed plugin lets a person set: its declared settings, its
 * own settings pane, its webhooks, where a team pack is set up, the app it
 * offers to install, and, last, uninstalling it.
 */
import { useCallback, useState, type ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import { PluginTeamInstallations } from '@/components/plugin-team-installations';
import { PluginWebhooksPane } from '@/components/plugin-webhooks-pane';
import { ProviderSection, ProviderSettingRow } from '@/components/provider-page/provider-section';
import { StandaloneInstallPanel } from '@/components/standalone-install/standalone-install-dialog';
import { StandaloneInstallSection, useStandaloneInstallView } from '@/components/standalone-install/standalone-install-section';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { useMe } from '@/hooks/use-me';
import { actingUser } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { useSlotEntries } from '@/lib/plugin-host/render';
import { canUninstallPlugin } from '@/lib/plugin-uninstall';
import type { PluginView } from '@/lib/plugin-view';
import { PLUGINS_INSTALLED } from '@/lib/plugins-routes';
import { legacyGroupTarget } from '@/lib/settings-layout';
import { openSettingsFromAnywhere, PROVIDERS_TARGET } from '@/lib/settings-navigation';
import { SettingsRows } from './settings-rows';
import { UninstallRow } from './uninstall-row';

/** The ids a manifest can take: a module of the product has none of these rows. */
const PACKAGE_ID = /^[a-z0-9-]{3,40}$/;

export function SettingsTab({ view, canUninstall, onRemoved }: {
  view: PluginView;
  canUninstall: boolean;
  /** Read again once the plugin is gone. */
  onRemoved: () => Promise<void>;
}): ReactElement | null {
  const router = useRouter();
  const superadmin = actingUser(useMe())?.is_superadmin === true;
  const ownPane = useSlotEntries('settings.section').some((entry) => entry.key === view.id);
  const installed = view.installed;
  const offersApp = view.card.kinds.includes('page');
  const standalone = useStandaloneInstallView(view.id, offersApp);
  const [appOpen, setAppOpen] = useState(false);
  const [appLocked, setAppLocked] = useState(false);
  const closeApp = useCallback(() => setAppOpen(false), []);
  if (!installed) return null;

  const isTeam = view.card.kinds.includes('team');
  const isProvider = view.card.kinds.includes('provider');
  const webhooks = PACKAGE_ID.test(view.id) && (installed.webhooks?.length ?? 0) > 0;
  const hasApp = Boolean(standalone.view && (standalone.view.eligible || standalone.view.app));
  const hasRows = installed.settings.length > 0 || ownPane || isProvider;
  const appView = appOpen && hasApp ? standalone.view : null;

  return (
    <div className="flex flex-col gap-5" data-testid="page-tab-settings">
      {hasRows && (
        <ProviderSection title={t('pluginsPlugin.settings.section')}>
          {installed.settings.length > 0 && <SettingsRows pluginId={view.id} declared={installed.settings} canEdit={superadmin} />}
          {ownPane && (
            <ProviderSettingRow
              data-own-settings=""
              title={t('pluginsPlugin.settings.own', { name: view.name })}
              action={(
                <Button type="button" size="sm" variant="outline" onClick={() => openSettingsFromAnywhere(legacyGroupTarget(view.id))}>
                  {t('pluginsPlugin.settings.open')}
                </Button>
              )}
            />
          )}
          {isProvider && (
            <ProviderSettingRow
              data-provider-settings=""
              title={t('pluginsPlugin.settings.provider')}
              action={(
                <Button type="button" size="sm" variant="outline" onClick={() => openSettingsFromAnywhere(PROVIDERS_TARGET)}>
                  {t('pluginsPlugin.settings.open')}
                </Button>
              )}
            />
          )}
        </ProviderSection>
      )}
      {webhooks && <PluginWebhooksPane pluginId={view.id} />}
      {isTeam && <PluginTeamInstallations pluginId={view.id} label={view.name} canInstall={view.card.enabled === true} />}
      {offersApp && <StandaloneInstallSection pluginId={view.id} view={standalone.view} onOpen={() => setAppOpen(true)} />}
      {!hasRows && !webhooks && !isTeam && !hasApp && (
        <div className="rounded-xl bg-panel p-1">
          <ProviderSettingRow title={t('pluginsPlugin.settings.nothing')} status={t('pluginsPlugin.settings.nothingHint')} />
        </div>
      )}
      {canUninstall && canUninstallPlugin(installed) && (
        <UninstallRow
          pluginId={view.id}
          name={view.name}
          onRemoved={() => { router.push(PLUGINS_INSTALLED); void onRemoved().catch(() => {}); }}
        />
      )}

      {appView && (
        // Nothing closes it while it writes the app or its launcher.
        <Dialog open onOpenChange={(open) => { if (!open && !appLocked) closeApp(); }}>
          <DialogContent className="flex max-h-[min(90vh,780px)] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
            <StandaloneInstallPanel
              view={appView}
              pluginLabel={view.name}
              onChanged={standalone.reload}
              onBack={closeApp}
              onClose={closeApp}
              onLockedChange={setAppLocked}
            />
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
