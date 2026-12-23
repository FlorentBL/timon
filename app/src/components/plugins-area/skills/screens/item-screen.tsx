'use client';

/** The page of one skill. `?source=&format=` name the entry when several share the id. */
import type { ReactElement } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { skillsLocation } from '@/lib/plugins-routes';
import { SourceNotice } from '../../also-in';
import { useAreaNav } from '../../area-nav';
import { ItemDetails } from '../../items/details';
import { openSkill, skillTile } from '../../items/entry-rows';
import { ItemPage, ItemTile } from '../../items/pieces';
import { PluginEmptyState } from '../../pieces';
import { Loading, Screen } from '../../screen-parts';
import { useAreaSources } from '../../sources';

export function SkillItemScreen(): ReactElement {
  const location = skillsLocation(usePathname());
  const params = useSearchParams();
  const id = location.view === 'item' ? location.id : '';
  const wantedSource = params.get('source');
  const wantedFormat = params.get('format');
  const source = useAreaSources().skills;
  const { back } = useAreaNav();
  const entry = source.items.find((candidate) => candidate.skill.id === id && (wantedSource
    ? candidate.skill.source === wantedSource && (!wantedFormat || candidate.skill.format === wantedFormat)
    : !candidate.skill.shadowed));

  if (!entry) {
    const reading = source.status === 'idle' || source.status === 'loading';
    return (
      <Screen testId="skills-item">
        <SourceNotice space="skills" standing={source} />
        {reading && <Loading />}
        {source.status === 'ready' && <PluginEmptyState title={t('pluginsArea.items.noSkill')} />}
      </Screen>
    );
  }

  return (
    <Screen testId="skills-item">
      <ItemPage
        value={{
          item: entry.item,
          tile: <ItemTile value={skillTile(entry, 'lg')} />,
          back: { label: t('nav.skills'), run: back },
          action: <Button onClick={() => openSkill(entry)}>{t('pluginsArea.skills.open')}</Button>,
          tabs: [],
          tab: '',
          selectTab: () => {},
          body: null,
          aside: (
            <ItemDetails
              facts={[
                { label: t('pluginsArea.items.type'), value: t('pluginsArea.items.skill') },
                { label: t('pluginsArea.items.origin'), value: entry.item.author ?? '' },
                { label: t('pluginsArea.items.identifier'), value: entry.skill.id },
              ]}
            />
          ),
        }}
      />
    </Screen>
  );
}
