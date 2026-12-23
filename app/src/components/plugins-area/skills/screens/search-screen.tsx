'use client';

/** The skills that answer the words typed, then what the other spaces answer. */
import type { ReactElement } from 'react';
import { t } from '@/lib/i18n';
import { AlsoIn, SourceNotice } from '../../also-in';
import { SkillRows } from '../../items/entry-rows';
import { PluginEmptyState } from '../../pieces';
import { Loading, Screen, ScreenHead } from '../../screen-parts';
import { useAreaMatches } from '../../search';
import { useAreaSources } from '../../sources';

export function SkillsSearchScreen(): ReactElement {
  const source = useAreaSources().skills;
  const { q, terms, skills } = useAreaMatches();
  const found = q ? skills : source.items;
  const reading = source.status === 'idle' || source.status === 'loading';
  return (
    <Screen testId="skills-search">
      <ScreenHead title={q && !reading ? t('pluginsArea.search.skills', { count: found.length, query: q }) : t('nav.skills')} />
      <SourceNotice space="skills" standing={source} />
      {reading && <Loading />}
      {source.status === 'ready' && found.length === 0 && <PluginEmptyState title={t('pluginsArea.search.noSkill')} />}
      {found.length > 0 && (
        <div className="mt-5">
          <SkillRows entries={found} highlight={terms.length > 0 ? terms : undefined} />
        </div>
      )}
      <AlsoIn space="skills" />
    </Screen>
  );
}
