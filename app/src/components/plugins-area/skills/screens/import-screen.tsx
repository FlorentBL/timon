'use client';

/** The skills of other tools on this machine, each one click from a Timon copy. */
import type { ReactElement } from 'react';
import { BRAND } from '@/lib/brand';
import { t } from '@/lib/i18n';
import { isImportableSource } from '@/lib/skill-import';
import { SourceNotice } from '../../also-in';
import { Loading, Screen, ScreenHead } from '../../screen-parts';
import { useAreaSources } from '../../sources';
import { SkillCards } from '../lists';

export function SkillsImportScreen(): ReactElement {
  const source = useAreaSources().skills;
  const entries = source.items.filter((entry) => isImportableSource(entry.skill.source));
  const reading = source.status === 'idle' || source.status === 'loading';
  return (
    <Screen testId="skills-import">
      <ScreenHead title={t('pluginsArea.skills.import')} subtitle={t('pluginsArea.skills.importSubtitle', { brand: BRAND.displayName })} />
      <SourceNotice space="skills" standing={source} />
      {reading && entries.length === 0 && <Loading />}
      {source.status === 'ready' && entries.length === 0 && (
        <p className="m-0 mt-6 text-[13px] text-muted-foreground">{t('pluginsArea.skills.noneHere')}</p>
      )}
      {entries.length > 0 && (
        <div className="mt-7">
          <SkillCards entries={entries} />
        </div>
      )}
    </Screen>
  );
}
