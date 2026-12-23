'use client';

/**
 * The modules shipped with Timon: updated with it, turned off when not used.
 * Where this view lives is not settled: `ModulesView` knows nothing of the
 * address, `ModulesScreen` is its page of today.
 */
import type { ReactElement } from 'react';
import { useSearchParams } from 'next/navigation';
import { t } from '@/lib/i18n';
import { MODULE_GROUPS, moduleGroupOf, moduleNote } from '@/lib/module-groups';
import type { PluginPublic } from '@/lib/plugin-gallery';
import { fold, moduleViews, sortViews, type PluginView } from '@/lib/plugin-view';
import { modulesHref } from '@/lib/plugins-routes';
import { usePluginsArea } from '../area-data';
import { PluginEmptyState, RowList } from '../pieces';
import { AreaNotices, FilterField, Loading, replaceAddress, Screen, ScreenHead } from '../screen-parts';
import { EnableSwitch, ViewRow } from '../view-row';

function matchesModule(view: PluginView, query: string): boolean {
  const needle = fold(query);
  return !needle || fold(`${view.name} ${view.description ?? ''}`).includes(needle);
}

/**
 * The row says why a module does not run, in the reader's words; "always on"
 * stands at its right and is not repeated under it.
 */
function moduleRow(view: PluginView, installed: readonly PluginPublic[]): PluginView {
  const note = view.card.locked || !view.installed || view.card.blockedReason ? null : moduleNote(view.installed, installed);
  return { ...view, card: { ...view.card, note } };
}

function ModuleAction({ view }: { view: PluginView }): ReactElement {
  if (!view.card.locked) return <EnableSwitch view={view} />;
  return (
    <span className="whitespace-nowrap text-[13px] text-muted-foreground" title={t('pluginsModules.alwaysOnHint')}>
      {t('pluginsArea.pieces.alwaysOn')}
    </span>
  );
}

export function ModulesView({ query, onQuery }: { query: string; onQuery: (query: string) => void }): ReactElement {
  const { installed, views } = usePluginsArea();
  const modules = sortViews(moduleViews(views), 'name');
  const shown = modules.filter((view) => matchesModule(view, query));

  return (
    <Screen testId="plugins-modules">
      <ScreenHead
        title={t('pluginsModules.title')}
        subtitle={t('pluginsModules.subtitle')}
        aside={<FilterField value={query} onChange={onQuery} label={t('pluginsModules.filter')} />}
      />
      <AreaNotices />
      {installed === null && <Loading />}
      {modules.length > 0 && shown.length === 0 && (
        <PluginEmptyState
          title={t('pluginsModules.noMatch')}
          action={{ label: t('pluginsArea.pieces.clearFilters'), run: () => onQuery('') }}
        />
      )}
      {MODULE_GROUPS.map((group) => {
        const rows = shown.filter((view) => moduleGroupOf(view.id) === group);
        if (rows.length === 0) return null;
        return (
          <section key={group} className="mt-7" data-module-group={group}>
            <h2 className="m-0 mb-1 flex min-h-[34px] items-center gap-2 text-[14.5px] font-semibold">
              {t(`pluginsModules.group.${group}`)} <span className="font-normal tabular-nums text-muted-foreground">{rows.length}</span>
            </h2>
            <RowList columns={2}>
              {rows.map((view) => <ViewRow key={view.id} view={moduleRow(view, installed ?? [])} dense lines={2} action={<ModuleAction view={view} />} />)}
            </RowList>
          </section>
        );
      })}
    </Screen>
  );
}

export function ModulesScreen(): ReactElement {
  const params = useSearchParams();
  return <ModulesView query={params.get('q') ?? ''} onQuery={(value) => replaceAddress(modulesHref(value))} />;
}
