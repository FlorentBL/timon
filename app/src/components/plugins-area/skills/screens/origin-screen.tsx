'use client';

/** The skills of one origin. */
import type { ReactElement } from 'react';
import { usePathname } from 'next/navigation';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { t } from '@/lib/i18n';
import { skillsLocation } from '@/lib/plugins-routes';
import { SourceNotice } from '../../also-in';
import { Loading, Screen, ScreenHead } from '../../screen-parts';
import { useAreaSources } from '../../sources';
import { SkillSections } from '../lists';
import { originLabel } from '../source';
import { useNewSkill } from '../use-new-skill';

export function SkillsOriginScreen(): ReactElement {
  const location = skillsLocation(usePathname());
  const origin = location.view === 'origin' ? location.origin : null;
  const source = useAreaSources().skills;
  const { create, dialog } = useNewSkill();
  const entries = source.items.filter((entry) => !origin || entry.origin === origin);
  const reading = source.status === 'idle' || source.status === 'loading';
  return (
    <Screen testId="skills-origin">
      <ScreenHead
        title={origin ? originLabel(origin) : t('nav.skills')}
        aside={origin === 'you' && (
          <Button type="button" onClick={create}>
            <Plus aria-hidden />
            {t('pluginsArea.skills.create')}
          </Button>
        )}
      />
      <SourceNotice space="skills" standing={source} />
      {reading && entries.length === 0 && <Loading />}
      {source.status === 'ready' && entries.length === 0 && (
        <p className="m-0 mt-6 text-[13px] text-muted-foreground">{t('pluginsArea.skills.noneHere')}</p>
      )}
      {entries.length > 0 && (
        <div className="mt-7">
          <SkillSections entries={entries} origin={origin ?? undefined} />
        </div>
      )}
      {dialog}
    </Screen>
  );
}
