'use client';

/** What this machine has installed, grouped by what it asks of the reader. */
import type { ReactElement } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { X } from 'lucide-react';
import { t } from '@/lib/i18n';
import { GALLERY_PROVENANCES, GALLERY_TYPES, kindLabel, matchesFilter, type GalleryType, type PluginProvenance } from '@/lib/plugin-gallery';
import { groupInstalled, matchesView } from '@/lib/plugin-view';
import { installedHref, PLUGINS_HOME } from '@/lib/plugins-routes';
import { usePluginsArea } from '../area-data';
import { PluginEmptyState, RowList } from '../pieces';
import { AreaNotices, FilterField, Loading, replaceAddress, Screen, ScreenHead } from '../screen-parts';
import { EnableSwitch, InstallAction, ViewRow } from '../view-row';

/** The provenance and type the old gallery kept in its address (`?p=`, `?t=`). */
function legacyFilters(params: { get(name: string): string | null }): { p: PluginProvenance | 'all'; t: GalleryType | 'all' } {
  const p = params.get('p') as PluginProvenance | null;
  const kind = params.get('t')?.split(',')[0]?.trim() as GalleryType | undefined;
  return {
    p: p && GALLERY_PROVENANCES.includes(p) ? p : 'all',
    t: kind && GALLERY_TYPES.includes(kind) ? kind : 'all',
  };
}

function FilterChip({ label, onRemove }: { label: string; onRemove: () => void }): ReactElement {
  return (
    <button
      type="button"
      onClick={onRemove}
      aria-label={t('pluginsInstalled.removeFilter', { filter: label })}
      className="inline-flex h-[30px] items-center gap-1.5 rounded-full bg-foreground px-3 text-[13px] font-medium text-background"
    >
      {label}
      <X className="h-3.5 w-3.5" aria-hidden />
    </button>
  );
}

export function InstalledScreen(): ReactElement {
  const router = useRouter();
  const params = useSearchParams();
  const { installed, views, catalogOn } = usePluginsArea();
  const q = params.get('q') ?? '';
  const legacy = legacyFilters(params);
  const write = (next: { q?: string; p?: string; t?: string }): void => replaceAddress(installedHref({ q, ...legacy, ...next }));

  const mine = views.filter((view) => view.installed !== null && !view.bundled);
  const shown = mine.filter((view) => matchesView(view, q) && matchesFilter(view.installed!, { provenance: legacy.p, type: legacy.t, query: '' }));
  const groups = groupInstalled(shown);

  return (
    <Screen testId="plugins-installed">
      <ScreenHead
        title={t('pluginsInstalled.title')}
        aside={<FilterField value={q} onChange={(value) => write({ q: value })} label={t('pluginsInstalled.filter')} />}
      />
      {(legacy.p !== 'all' || legacy.t !== 'all') && (
        <div className="mt-4 flex flex-wrap gap-1.5">
          {legacy.p !== 'all' && <FilterChip label={t(`pluginsPage.provenance.${legacy.p}`)} onRemove={() => write({ p: 'all' })} />}
          {legacy.t !== 'all' && <FilterChip label={kindLabel(legacy.t)} onRemove={() => write({ t: 'all' })} />}
        </div>
      )}
      <AreaNotices />
      {installed === null && <Loading />}
      {installed !== null && mine.length === 0 && (
        <PluginEmptyState
          title={t('pluginsInstalled.empty')}
          text={t('pluginsInstalled.emptyText')}
          action={catalogOn ? { label: t('pluginsInstalled.discover'), run: () => router.push(PLUGINS_HOME) } : null}
        />
      )}
      {mine.length > 0 && shown.length === 0 && (
        <PluginEmptyState
          title={t('pluginsArea.pieces.noMatch')}
          action={{ label: t('pluginsArea.pieces.clearFilters'), run: () => replaceAddress(installedHref()) }}
        />
      )}
      {groups.map(({ group, views: rows }) => (
        <section key={group} className="mt-7" data-group={group}>
          <h2 className="m-0 mb-1 flex min-h-[34px] items-center text-[14.5px] font-semibold">{t(`pluginsInstalled.group.${group}`)}</h2>
          <RowList>
            {rows.map((view) => (
              <ViewRow
                key={view.id}
                view={view}
                meta={[
                  view.update ? t('pluginsInstalled.versions', { from: view.version ?? '', to: view.update }) : view.version ?? '',
                  t(`pluginsArea.categories.${view.category}.name`),
                ].filter(Boolean)}
                action={view.update ? <InstallAction view={view} /> : <EnableSwitch view={view} />}
              />
            ))}
          </RowList>
        </section>
      ))}
    </Screen>
  );
}
