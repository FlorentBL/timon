'use client';

/**
 * What a Pro plugin's page offers where Install would stand: the offers and the
 * licence without one, "Coming soon" with one while the catalog lacks it.
 */
import type { ReactElement } from 'react';
import Link from 'next/link';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useMe } from '@/hooks/use-me';
import { actingUser } from '@/lib/auth';
import { t } from '@/lib/i18n';
import { useLicense } from '@/lib/license';
import { proStanding, type ProStanding } from '@/lib/plugin-pro';
import { proActions, ProBanner } from './pro-banner';

export function useProStanding(): ProStanding {
  const license = useLicense();
  const superadmin = actingUser(useMe())?.is_superadmin === true;
  return proStanding(license, superadmin);
}

/** Without a licence: enter one, or see the offers. */
export function ProUpgradeActions({ standing }: { standing: ProStanding }): ReactElement {
  const [plans, activate] = [proActions(['plans'], standing)[0]!, proActions(['activate'], standing)[0]];
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="pro-upgrade">
      {activate && (
        <Button asChild size="lg" variant="outline">
          <Link href={activate.href} data-pro-action="activate">{t('pluginsPro.haveLicence')}</Link>
        </Button>
      )}
      <Button asChild size="lg">
        <a href={plans.href} target="_blank" rel="noopener noreferrer" onClick={plans.select} data-pro-action="plans">
          {activate ? t('pluginsPro.upgrade') : plans.label}
          <ExternalLink aria-hidden />
        </a>
      </Button>
    </div>
  );
}

export function ProComingSoon(): ReactElement {
  return <Button type="button" size="lg" variant="secondary" disabled data-testid="pro-soon">{t('pluginsPro.comingSoon')}</Button>;
}

/** "Included in Timon Pro", worded for what stands in the way. */
export function ProGate({ standing, refused }: {
  standing: ProStanding;
  /** Installed here and not loaded for want of the right licence. */
  refused: boolean;
}): ReactElement | null {
  if (standing.licensed !== false && !refused) return null;
  const why = standing.ended ? 'ended' : standing.licensed ? 'notCovered' : 'locked';
  return (
    <ProBanner
      value={{
        variant: 'gate',
        title: t('pluginsPro.gate.title'),
        text: t(`pluginsPro.gate.${why}`),
        status: null,
        actions: proActions(['offer'], standing),
      }}
    />
  );
}
