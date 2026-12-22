'use client';

/** The modules shipped with Timon: updated with it, turned off when not used. */
import type { ReactElement } from 'react';
import { useSearchParams } from 'next/navigation';
import { t } from '@/lib/i18n';
import { matchesView, moduleViews, sortViews } from '@/lib/plugin-view';
import { modulesHref } from '@/lib/plugins-routes';
import { usePluginsArea } from '../area-data';
import { PluginEmptyState, RowList } from '../pieces';
import { AreaNotices, FilterField, Loading, replaceAddress, Screen, ScreenHead } from '../screen-parts';
import { EnableSwitch, ViewRow } from '../view-row';

export function ModulesScreen(): ReactElement {
  const params = useSearchParams();
  const { installed, views } = usePluginsArea();
  const q = params.get('q') ?? '';
  const modules = sortViews(moduleViews(views), 'name');
  const shown = modules.filter((view) => matchesView(view, q));

  return (
    <Screen testId="plugins-modules">
      <ScreenHead
        title={t('pluginsModules.title')}
        subtitle={t('pluginsModules.subtitle')}
        aside={<FilterField value={q} onChange={(value) => replaceAddress(modulesHref(value))} label={t('pluginsModules.filter')} />}
      />
      <AreaNotices />
      {installed === null && <Loading />}
      {modules.length > 0 && shown.length === 0 && (
        <PluginEmptyState
          title={t('pluginsArea.pieces.noMatch')}
          action={{ label: t('pluginsArea.pieces.clearFilters'), run: () => replaceAddress(modulesHref()) }}
        />
      )}
      {shown.length > 0 && (
        <div className="mt-6">
          <RowList columns={2}>
            {shown.map((view) => <ViewRow key={view.id} view={view} dense action={<EnableSwitch view={view} />} />)}
          </RowList>
        </div>
      )}
    </Screen>
  );
}
