'use client';

/** Discover of the Skills space: every skill, by where it is read from. `?new=1` creates one. */
import type { ReactElement } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { SkillsClient } from '@/app/(main)/skills/skills-client';
import { t } from '@/lib/i18n';
import { Screen, ScreenHead } from '../../screen-parts';

export function SkillsHomeScreen(): ReactElement {
  const params = useSearchParams();
  return (
    <Screen testId="skills-home">
      <ScreenHead title={t('nav.skills')} subtitle={t('pluginsArea.skills.subtitle')} />
      <p className="m-0 mt-1 text-[13px] text-muted-foreground">
        <Link href="/edit" className="rounded font-medium text-primary underline-offset-4 hover:underline">
          {t('pluginsArea.skills.editFiles')}
        </Link>
      </p>
      <div className="mt-7">
        <SkillsClient openNew={params.get('new') === '1'} />
      </div>
    </Screen>
  );
}
