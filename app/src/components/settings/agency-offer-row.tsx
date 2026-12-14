'use client';

/**
 * The partner program application of the signed-in account, as one settings
 * row: title and state at the left, "Apply" at the right, withdrawing (and
 * updating a sent application) in the "…" menu. Shown on Settings › Profile
 * and Settings › License to an account that said it uses Timon for an agency,
 * or that already applied (so it can always withdraw). "Apply" opens the
 * application panel (`AgencyApplicationSheet`); "Withdraw" tells the daemon,
 * which tells the site.
 */
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { AgencyApplicationSheet } from '@/components/agency-application/agency-application-sheet';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { ProviderSection, ProviderSettingRow } from '@/components/provider-page/provider-section';
import { useMe } from '@/hooks/use-me';
import { t } from '@/lib/i18n';
import { formatDate } from '@/lib/intl';
import {
  loadAgencyOffer, loadUsageKind, withdrawAgencyOffer, type AgencyOfferView, type UsageKind,
} from '@/lib/agency-offer';

export function agencyOfferStatus(view: AgencyOfferView): string {
  switch (view.state) {
    case 'subscribed': return view.at ? t('agencyOffer.status.sentOn', { date: formatDate(view.at, 'long') }) : t('agencyOffer.status.sent');
    case 'pending': return t('agencyOffer.status.pending');
    case 'withdrawing': return t('agencyOffer.status.withdrawing');
    case 'rejected': return view.error === 'invalid' ? t('agencyOffer.status.invalid') : t('agencyOffer.status.refused');
    default: return t('agencyOffer.status.none');
  }
}

export function AgencyOfferRow(): ReactElement | null {
  const me = useMe();
  const [view, setView] = useState<AgencyOfferView | null>(null);
  const [usage, setUsage] = useState<UsageKind | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      const [offer, kind] = await Promise.all([loadAgencyOffer(), loadUsageKind().catch(() => null)]);
      setView(offer);
      setUsage(kind);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (failed) {
    return (
      <ProviderSection title={t('agencyOffer.label')}>
        <ProviderSettingRow title={t('agencyOffer.title')} status={t('agencyOffer.loadFailed')} />
      </ProviderSection>
    );
  }
  if (!view || (view.state === 'none' && usage !== 'agency')) return null;

  const withdraw = async (): Promise<void> => {
    setBusy(true);
    try {
      const next = await withdrawAgencyOffer();
      setView(next);
      if (next.state === 'none') toast.success(t('agencyOffer.withdrawn'));
    } catch {
      toast.error(t('agencyOffer.failed'));
    } finally {
      setBusy(false);
    }
  };

  const active = view.state === 'subscribed' || view.state === 'pending';
  // The daemon takes an application from an agency account only.
  const canApply = usage === 'agency' && (view.state === 'none' || view.state === 'rejected');

  const action = canApply ? (
    <Button type="button" size="sm" variant="outline" className="h-8" disabled={busy} onClick={() => setOpen(true)} data-agency-subscribe>
      {t('agencyOffer.apply')}
    </Button>
  ) : null;

  const menu = active ? (
    <>
      {usage === 'agency' && <DropdownMenuItem onSelect={() => setOpen(true)}>{t('agencyOffer.update')}</DropdownMenuItem>}
      <DropdownMenuItem onSelect={() => { void withdraw(); }} data-agency-withdraw>{t('agencyOffer.withdraw')}</DropdownMenuItem>
    </>
  ) : view.state === 'rejected' ? (
    <DropdownMenuItem onSelect={() => { void withdraw(); }} data-agency-withdraw>{t('agencyOffer.withdraw')}</DropdownMenuItem>
  ) : undefined;

  return (
    <ProviderSection title={t('agencyOffer.label')}>
      <ProviderSettingRow
        data-agency-offer={view.state}
        title={t('agencyOffer.title')}
        status={agencyOfferStatus(view)}
        action={action}
        menu={menu}
        menuLabel={t('agencyOffer.more')}
      />
      <AgencyApplicationSheet
        open={open}
        onOpenChange={setOpen}
        accountEmail={view.email ?? me?.user?.email ?? ''}
        onSent={(next) => { setView(next); setOpen(false); toast.success(t('agencyOffer.recorded')); }}
      />
    </ProviderSection>
  );
}
