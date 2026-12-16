'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { t } from '@/lib/i18n';
import { sourceHref } from './model';

/** `/routines` became the scheduled triggers of `/triggers`: old links still land. */
export function RoutinesRedirect(): React.ReactElement {
  const router = useRouter();
  useEffect(() => { router.replace(sourceHref('schedule')); }, [router]);
  return <div className="px-6 pt-5 text-[13px] text-muted-foreground">{t('triggersPage.redirecting')}</div>;
}
