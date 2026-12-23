'use client';

/** Discover of the Skills space: writing one, then the first skills of each origin. `?new=1` creates one. */
import type { ReactElement } from 'react';
import Link from 'next/link';
import { t } from '@/lib/i18n';
import { NEW_SKILL_PATH } from '@/components/skills/new-skill-dialog';
import { SourceNotice } from '../../also-in';
import { Loading, Screen, ScreenHead } from '../../screen-parts';
import { useAreaSources } from '../../sources';
import { SkillPreviews } from '../lists';
import { useNewSkill } from '../use-new-skill';
import { SkillsBento } from './bento';

export function SkillsHomeScreen(): ReactElement {
  const source = useAreaSources().skills;
  const { create, dialog } = useNewSkill();
  const reading = source.status === 'idle' || source.status === 'loading';
  return (
    <Screen testId="skills-home">
      <ScreenHead title={t('pluginsArea.skills.heroTitle')} subtitle={t('pluginsArea.skills.subtitle')} />
      <p className="m-0 mt-1 text-[13px] text-muted-foreground">
        <Link href="/edit" className="rounded font-medium text-primary underline-offset-4 hover:underline">
          {t('pluginsArea.skills.editFiles')}
        </Link>
      </p>
      <SkillsBento entries={source.items} onWrite={create} />
      <SourceNotice space="skills" standing={source} />
      {reading && source.items.length === 0 && <Loading />}
      {source.status === 'ready' && source.items.length === 0 && (
        <p className="m-0 mt-6 break-words text-[13px] text-muted-foreground">{t('pluginsArea.skills.none', { path: NEW_SKILL_PATH })}</p>
      )}
      {source.items.length > 0 && (
        <div className="mt-9">
          <SkillPreviews entries={source.items} />
        </div>
      )}
      {dialog}
    </Screen>
  );
}
