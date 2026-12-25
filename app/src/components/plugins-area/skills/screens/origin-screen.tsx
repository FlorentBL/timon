'use client';

/** The skills of one origin, narrowed by the area's search. */
import type { ReactElement } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { searchTerms } from '@/lib/plugin-search';
import { skillsLocation } from '@/lib/plugins-routes';
import { SourceNotice } from '../../also-in';
import { useSpaceRights } from '../../browse';
import { PluginEmptyState } from '../../pieces';
import { Loading, Screen, ScreenHead, useSearchEverywhere } from '../../screen-parts';
import { useAreaSources } from '../../sources';
import { SkillSections } from '../lists';
import { originLabel, searchSkills } from '../source';
import { useNewSkill } from '../use-new-skill';

export function SkillsOriginScreen(): ReactElement {
  const location = skillsLocation(usePathname());
  const origin = location.view === 'origin' ? location.origin : null;
  const q = useSearchParams().get('q') ?? '';
  const rights = useSpaceRights();
  const everywhere = useSearchEverywhere(q, rights.plugins ? 'plugins' : 'skills');
  const source = useAreaSources().skills;
  const { create, dialog } = useNewSkill();
  const all = source.items.filter((entry) => !origin || entry.origin === origin);
  const entries = q ? searchSkills(all, searchTerms(q)) : all;
  const reading = source.status === 'idle' || source.status === 'loading';
  return (
    <Screen testId="skills-origin">
      <ScreenHead
        title={origin ? originLabel(origin) : t('nav.skills')}
        aside={origin === 'timon' && (
          <Button type="button" onClick={create}>
            <Plus aria-hidden />
            {t('pluginsArea.skills.create')}
          </Button>
        )}
      />
      <SourceNotice space="skills" standing={source} />
      {reading && entries.length === 0 && <Loading />}
      {source.status === 'ready' && all.length === 0 && (
        <p className="m-0 mt-6 text-[13px] text-muted-foreground">{t('pluginsArea.skills.noneHere')}</p>
      )}
      {!reading && q !== '' && all.length > 0 && entries.length === 0 && (
        <PluginEmptyState title={t('pluginsArea.search.noSkill')} action={everywhere} />
      )}
      {origin && entries.length > 0 && (
        <div className="mt-7">
          <SkillSections entries={entries} origin={origin} />
        </div>
      )}
      {dialog}
    </Screen>
  );
}
