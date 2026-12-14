'use client';

/**
 * One Google account: what agents may do with each service, which agents
 * have each one, which plugins the person granted it to, and the way out.
 */

import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ProviderSection, ProviderSettingRow } from '@/components/provider-page/provider-section';
import { TonePill } from '@/components/provider-page/provider-status-pill';
import { confirmAction } from '@/components/confirm-dialog/confirm-dialog-context';
import { t } from '@/lib/i18n';
import { refreshGoogleAccountNames } from '@/components/chat/google-content-block';
import { AgentsDialog } from './agents-dialog';
import { GoogleCallError, googleApi, openConsent } from './api';
import {
  GOOGLE_SERVICES, agentsWithServer, accountTone, serviceState, shortScope, withLevel,
  type AgentEntry, type GoogleAccount, type GoogleLevel, type GooglePluginGrant, type GoogleService,
} from './model';
import { AccountInitial, GoogleHeader, LevelMenu, ServiceIcon, levelName, serviceName } from './parts';

/** The account's state, in words: connected, or why it must reconnect. */
export function accountStatus(account: GoogleAccount): string {
  if (account.state === 'reconnect_required') {
    const reason = account.reconnect_reason;
    return reason && ['invalid_grant', 'no_refresh_token', 'unauthorized', 'client_changed'].includes(reason)
      ? t(`googleConnector.reconnect.${reason}`)
      : t('googleConnector.reconnect.generic');
  }
  return accountTone(account) === 'action' ? t('googleConnector.account.partial') : t('googleConnector.account.connected');
}

function serviceLine(account: GoogleAccount, service: GoogleService): string {
  const state = serviceState(account, service);
  if (state.kind === 'off') return t('googleConnector.state.off');
  if (state.kind === 'partial') {
    return state.level === 'none'
      ? t('googleConnector.state.notGranted')
      : t('googleConnector.state.partial', { level: levelName(service, state.level), asked: levelName(service, state.asked) });
  }
  return levelName(service, state.level);
}

/** Starts the consent a change or a reconnect needs, or says it was applied at once. */
export async function applyLevels(account: GoogleAccount, levels: GoogleAccount['levels'] | undefined, refresh: () => Promise<void>): Promise<void> {
  try {
    const started = await googleApi.setLevels(account.id, levels);
    if (started.authorize_url) {
      openConsent(started.authorize_url);
      toast.info(started.remote ? t('googleConnector.connect.remote') : t('googleConnector.toast.consentOpened'));
    } else {
      toast.success(t('googleConnector.toast.levelsSaved'));
    }
  } catch (err) {
    toast.error((err as Error).message);
  } finally {
    await refresh();
  }
}

type Plugins = { kind: 'loading' } | { kind: 'hidden' } | { kind: 'ready'; grants: GooglePluginGrant[] };

export function AccountView({ account, refresh, onGone }: {
  account: GoogleAccount;
  refresh: () => Promise<void>;
  /** The account was disconnected: back to the list. */
  onGone: () => void;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  const [agents, setAgents] = useState<AgentEntry[]>([]);
  const [plugins, setPlugins] = useState<Plugins>({ kind: 'loading' });
  const [choosing, setChoosing] = useState<GoogleService | null>(null);
  const reconnect = account.state === 'reconnect_required';

  const loadAgents = useCallback(async () => {
    try { setAgents(await googleApi.agents()); } catch { setAgents([]); }
  }, []);
  const loadPlugins = useCallback(async () => {
    try {
      setPlugins({ kind: 'ready', grants: (await googleApi.plugins(account.id)).plugins });
    } catch (err) {
      // A daemon without plugin grants answers a 404 of its own: the section is not shown.
      setPlugins(err instanceof GoogleCallError && err.code?.startsWith('google_') ? { kind: 'ready', grants: [] } : { kind: 'hidden' });
    }
  }, [account.id]);
  useEffect(() => { void loadAgents(); void loadPlugins(); }, [loadAgents, loadPlugins]);

  const change = async (service: GoogleService, level: GoogleLevel) => {
    setBusy(true);
    await applyLevels(account, withLevel(account.levels, service, level), refresh);
    setBusy(false);
  };

  const doReconnect = async () => {
    setBusy(true);
    await applyLevels(account, undefined, refresh);
    setBusy(false);
  };

  const withdraw = async (grant: GooglePluginGrant) => {
    const ok = await confirmAction({
      title: t('googleConnector.plugins.withdrawTitle', { plugin: grant.plugin, email: account.email }),
      confirmLabel: t('googleConnector.action.withdraw'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await googleApi.withdraw(account.id, grant.plugin);
      toast.success(t('googleConnector.toast.withdrawn', { plugin: grant.plugin, email: account.email }));
    } catch (err) {
      toast.error((err as Error).message);
    }
    await loadPlugins();
  };

  const disconnect = async () => {
    const ok = await confirmAction({
      title: t('googleConnector.disconnect.title', { email: account.email }),
      description: t('googleConnector.disconnect.detail'),
      confirmLabel: t('googleConnector.action.disconnect'),
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const done = await googleApi.disconnect(account.id);
      if (done.revocation && !done.revocation.ok) toast.warning(t('googleConnector.toast.revocationPending', { email: account.email }));
      else toast.success(t('googleConnector.toast.disconnected', { email: account.email }));
      await refresh();
      // Open conversations hide this account's Google content without waiting for their next read.
      refreshGoogleAccountNames();
      onGone();
    } catch (err) {
      toast.error((err as Error).message);
      setBusy(false);
    }
  };

  const served = GOOGLE_SERVICES.filter((s) => account.levels[s] !== 'none');
  const choosingServer = choosing ? account.servers?.[choosing] ?? null : null;

  return (
    <div className="space-y-6" data-google-account={account.id}>
      <GoogleHeader
        mark={<AccountInitial email={account.email} />}
        title={account.email}
        status={<TonePill tone={accountTone(account)} data-account-state={account.state}>{accountStatus(account)}</TonePill>}
        action={reconnect
          ? <Button type="button" onClick={() => void doReconnect()} disabled={busy} data-google-reconnect>{t('googleConnector.action.reconnect')}</Button>
          : null}
      />

      <ProviderSection title={t('googleConnector.section.access')}>
        {GOOGLE_SERVICES.map((service) => (
          <ProviderSettingRow key={service} data-access-service={service}
            leading={<ServiceIcon service={service} className="text-muted-foreground" />}
            title={serviceName(service)}
            status={serviceLine(account, service)}
            action={<LevelMenu service={service} value={account.levels[service]} disabled={busy}
              onChoose={(level) => void change(service, level)} />}
          />
        ))}
      </ProviderSection>

      {served.length > 0 ? (
        <ProviderSection title={t('googleConnector.section.agents')}>
          {served.map((service) => {
            const serverId = account.servers?.[service];
            const names = serverId ? agentsWithServer(agents, serverId) : [];
            return (
              <ProviderSettingRow key={service} data-agents-service={service}
                leading={<ServiceIcon service={service} className="text-muted-foreground" />}
                title={serviceName(service)}
                status={!serverId
                  ? t('googleConnector.agents.unavailable')
                  : names.length > 0 ? names.join(', ') : t('googleConnector.agents.none')}
                action={serverId
                  ? <Button type="button" variant="outline" size="sm" className="h-8" onClick={() => setChoosing(service)}
                    data-choose-agents={service}>{t('googleConnector.action.choose')}</Button>
                  : null}
              />
            );
          })}
        </ProviderSection>
      ) : null}

      {plugins.kind === 'ready' ? (
        <ProviderSection title={t('googleConnector.section.plugins')}>
          {plugins.grants.length === 0
            ? <ProviderSettingRow title={t('googleConnector.plugins.none')} />
            : plugins.grants.map((grant) => (
              <ProviderSettingRow key={grant.plugin} data-plugin-grant={grant.plugin}
                title={grant.plugin}
                status={grant.scopes.map(shortScope).join(', ')}
                action={<Button type="button" variant="ghost" size="sm" className="h-8" onClick={() => void withdraw(grant)}>
                  {t('googleConnector.action.withdraw')}
                </Button>}
              />
            ))}
        </ProviderSection>
      ) : null}

      <ProviderSection title={t('googleConnector.section.account')}>
        <ProviderSettingRow
          title={t('googleConnector.disconnect.row')}
          status={t('googleConnector.disconnect.status')}
          action={<Button type="button" variant="outline" size="sm" className="h-8 text-destructive hover:text-destructive"
            onClick={() => void disconnect()} disabled={busy} data-google-disconnect>{t('googleConnector.action.disconnect')}</Button>}
        />
      </ProviderSection>

      {choosing && choosingServer ? (
        <AgentsDialog open service={choosing} email={account.email} serverId={choosingServer} agents={agents}
          onOpenChange={(open) => { if (!open) setChoosing(null); }}
          onSaved={() => void loadAgents()} />
      ) : null}
    </div>
  );
}
