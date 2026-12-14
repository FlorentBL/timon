'use client';

/**
 * The "App" section of a plugin's sheet: one row for a `page` plugin that
 * offers a standalone app, or that the person already installed as one. Its
 * title and status say where the app stands; its one action swaps the sheet
 * for the "Install as an app" view, in the same dialog, where everything else
 * lives.
 */
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { Button } from '@/components/ui/button';
import { ProviderSection, ProviderSettingRow } from '@/components/provider-page/provider-section';
import { AppIconImage } from '@/components/standalone-install/standalone-install-dialog';
import type { StandaloneLauncherState } from '@/lib/desktop';
import { currentHomeScreenPlatform } from '@/lib/home-screen';
import { t } from '@/lib/i18n';
import { sseOn } from '@/lib/sse-stream';
import {
  badgeLogo, launcherLine, readStandaloneInstallView, standaloneApi, standaloneDesktop, type StandaloneInstallView,
} from '@/lib/standalone-install';

/** The list of `GET /api/standalone-apps` for one plugin, read again when an app or a plugin changes. */
export function useStandaloneInstallView(pluginId: string, active: boolean): { view: StandaloneInstallView | null; reload: () => void } {
  const [view, setView] = useState<StandaloneInstallView | null>(null);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    if (!active) return;
    let live = true;
    void standaloneApi.list().then((res) => {
      // A daemon too old for the route, or one that does not answer: no section, never an error in a sheet.
      if (live) setView(res.ok ? readStandaloneInstallView(res.body, pluginId) : null);
    });
    return () => { live = false; };
  }, [active, pluginId, tick]);
  useEffect(() => {
    if (!active) return;
    const offs = [sseOn('standalone_apps_changed', reload), sseOn('plugins_changed', reload)];
    return () => { for (const off of offs) off(); };
  }, [active, reload]);
  return { view, reload };
}

/**
 * The row of the sheet. `view` is read by the sheet, which keeps it while it
 * swaps in the install view: `onOpen` asks for that swap.
 */
export function StandaloneInstallSection({ pluginId, view, onOpen }: {
  pluginId: string;
  view: StandaloneInstallView | null;
  onOpen: () => void;
}): ReactElement | null {
  const [launcher, setLauncher] = useState<StandaloneLauncherState | null>(null);
  const appId = view?.app?.id ?? null;

  // Read each time the sheet comes back: the install view may have written or removed the launcher.
  useEffect(() => {
    const desktop = standaloneDesktop();
    if (!desktop || !appId) { setLauncher(null); return; }
    let live = true;
    void desktop.state(appId).then((state) => { if (live) setLauncher(state); }).catch(() => {});
    return () => { live = false; };
  }, [appId]);

  if (!view || (!view.eligible && !view.app)) return null;
  const { app, eligible } = view;
  const desktop = standaloneDesktop() !== null;
  const line = launcherLine(desktop, launcher, app, !desktop && currentHomeScreenPlatform() !== null);
  const icon = app?.logo ?? eligible?.icon ?? badgeLogo(app?.name ?? eligible?.defaultName ?? '?', app?.id ?? pluginId);
  const status = !app
    ? t('pluginsPage.standalone.rowOffer', { name: eligible?.defaultName ?? '' })
    : !app.available
      ? t('pluginsPage.standalone.unavailable')
      : t(`pluginsPage.standalone.row.${line}`);

  return (
    <ProviderSection title={t('pluginsPage.standalone.section')}>
      <ProviderSettingRow
        data-standalone-row={app ? line : 'offer'}
        leading={<AppIconImage src={icon} size={32} className="rounded-md" />}
        title={app ? app.name : t('pluginsPage.standalone.rowTitle')}
        status={status}
        action={(
          <Button type="button" size="sm" variant={app ? 'outline' : 'default'} className="h-8" onClick={onOpen}>
            {t(app ? 'pluginsPage.standalone.manage' : 'pluginsPage.standalone.installOpen')}
          </Button>
        )}
      />
    </ProviderSection>
  );
}
