'use client';

/** The skills of other tools on this machine: opening one offers to import it. */
import type { ReactElement } from 'react';
import { SkillsClient } from '@/app/(main)/skills/skills-client';
import { BRAND } from '@/lib/brand';
import { t } from '@/lib/i18n';
import { isImportableSource } from '@/lib/skill-import';
import { Screen, ScreenHead } from '../../screen-parts';

export function SkillsImportScreen(): ReactElement {
  return (
    <Screen testId="skills-import">
      <ScreenHead title={t('pluginsArea.skills.import')} subtitle={t('pluginsArea.skills.importSubtitle', { brand: BRAND.displayName })} />
      <div className="mt-7">
        <SkillsClient only={(skill) => isImportableSource(skill.source)} />
      </div>
    </Screen>
  );
}
