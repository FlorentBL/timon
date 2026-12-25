'use client';

/**
 * The claude.ai account connectors on the Claude provider's page: the same
 * global switch as the bottom of the Connectors page, and the one place that
 * brings them back once they were removed from Timon.
 */
import type { ReactElement } from 'react';
import { useMayManageConnectors } from '@/components/plugins-area/connectors/access';
import { useAccountConnectors } from '@/components/plugins-area/connectors/use-account-connectors';
import { ProviderSection, ProviderSettingRow } from '@/components/provider-page/provider-section';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { t } from '@/lib/i18n';

export function ClaudeAccountConnectorsPanel(): ReactElement | null {
  const mayManage = useMayManageConnectors();
  const { account, busy, change } = useAccountConnectors();
  if (!account) return null;
  const removed = account.policy === 'removed';
  const disabled = busy || account.locked || !mayManage;
  const status = account.locked ? 'locked' : account.policy;

  return (
    <ProviderSection
      title={t('providerPage.accountConnectors.section')}
      actions={mayManage && !removed && !account.locked ? (
        <button type="button" disabled={busy} className="text-[13px] font-medium text-primary hover:underline focus-visible:underline"
          onClick={() => { void change('removed'); }}>
          {t('providerPage.accountConnectors.remove')}
        </button>
      ) : null}
    >
      <ProviderSettingRow
        data-account-connectors={account.policy}
        title={t('providerPage.accountConnectors.title')}
        status={t(`providerPage.accountConnectors.status.${status}`)}
        action={removed ? (
          <Button type="button" size="sm" variant="outline" className="h-8" disabled={disabled} onClick={() => { void change('blocked'); }}>
            {t('providerPage.accountConnectors.restore')}
          </Button>
        ) : (
          <Switch
            checked={account.policy === 'allowed'}
            disabled={disabled}
            aria-label={t('providerPage.accountConnectors.title')}
            onCheckedChange={(next) => { void change(next ? 'allowed' : 'blocked'); }}
          />
        )}
      />
    </ProviderSection>
  );
}
