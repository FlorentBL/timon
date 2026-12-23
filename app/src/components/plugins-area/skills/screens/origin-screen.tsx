'use client';

/** The skills of one origin. */
import type { ReactElement } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { SkillsClient } from '@/app/(main)/skills/skills-client';
import { t } from '@/lib/i18n';
import { skillsLocation } from '@/lib/plugins-routes';
import { Screen, ScreenHead } from '../../screen-parts';
import { originLabel, skillOrigin } from '../source';

export function SkillsOriginScreen(): ReactElement {
  const params = useSearchParams();
  const location = skillsLocation(usePathname());
  const origin = location.view === 'origin' ? location.origin : null;
  return (
    <Screen testId="skills-origin">
      <ScreenHead title={origin ? originLabel(origin) : t('nav.skills')} />
      <div className="mt-7">
        <SkillsClient
          openNew={params.get('new') === '1'}
          only={origin ? (skill) => skillOrigin(skill) === origin : undefined}
        />
      </div>
    </Screen>
  );
}
