'use client';

/**
 * The claude.ai account connectors, apart at the bottom of the Connectors page:
 * how many, whether agents get them, their names on demand, and the way to take
 * them out of Timon. Once removed, only the Claude provider's page brings them
 * back.
 */
import { useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { t } from '@/lib/i18n';
import { useConnectorActions } from './actions-context';
import { useAccountConnectors } from './use-account-connectors';

export function AccountConnectorsRow(): ReactElement | null {
  const { canManage } = useConnectorActions();
  const { account, busy, change } = useAccountConnectors();
  const [open, setOpen] = useState(false);
  if (!account || account.policy === 'removed' || account.names.length === 0) return null;
  const allowed = account.policy === 'allowed';
  const disabled = busy || account.locked || !canManage;

  const remove = async (): Promise<void> => {
    if (await change('removed')) toast.success(t('connectorsSpace.account.removedToast'));
  };

  return (
    <section aria-labelledby="connectors-account" className="mt-10">
      <h2 id="connectors-account" data-toc={t('connectorsSpace.account.title')} className="m-0 mb-3 text-[18px] font-semibold -tracking-[0.01em]">
        {t('connectorsSpace.account.title')}
      </h2>
      <div className="rounded-2xl bg-panel px-4 py-3.5" data-account-connectors={account.policy}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="min-w-0 flex-[1_1_260px]">
            <p className="m-0 text-[14px] font-medium">{t('connectorsSpace.account.found', { count: account.names.length })}</p>
            <p className="m-0 text-[13px] text-muted-foreground">{t(allowed ? 'connectorsSpace.account.allowed' : 'connectorsSpace.account.blocked')}</p>
          </div>
          <Button type="button" variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
            {t(open ? 'connectorsSpace.account.hideList' : 'connectorsSpace.account.showList')}
          </Button>
          {canManage && (
            <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => { void remove(); }}>
              {t('connectorsSpace.account.remove')}
            </Button>
          )}
          <label className="flex items-center gap-2 text-[13px] text-muted-foreground">
            {t('connectorsSpace.account.allow')}
            <Switch
              checked={allowed}
              disabled={disabled}
              aria-label={t('connectorsSpace.account.allowLabel')}
              onCheckedChange={(next) => { void change(next ? 'allowed' : 'blocked'); }}
            />
          </label>
        </div>
        {!allowed && account.notes_connector && (
          <p className="m-0 mt-2 text-[13px] text-muted-foreground">{t('connectorsSpace.account.notes', { name: account.notes_connector })}</p>
        )}
        {account.locked && <p className="m-0 mt-2 text-[13px] text-muted-foreground">{t('connectorsSpace.account.locked')}</p>}
        {open && (
          <ul className="m-0 mt-3 flex list-none flex-wrap gap-1.5 p-0">
            {account.names.map((name) => (
              <li key={name} className="rounded-lg bg-foreground/[0.06] px-2.5 py-1 text-[12.5px] text-muted-foreground">{name}</li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
