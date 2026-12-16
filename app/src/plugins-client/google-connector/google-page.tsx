'use client';

/**
 * The Google connector's page (`/connectors/google`), where everything about
 * the agents' Google accounts lives: the list of accounts, one account
 * (`?account=<id>`), and a plugin's request for one (`?consent=<id>`). A
 * finished consent comes back here (`?oauth=success|error`).
 */

import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ChevronRight } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ProviderSection, ProviderSettingRow } from '@/components/provider-page/provider-section';
import { TonePill } from '@/components/provider-page/provider-status-pill';
import { t } from '@/lib/i18n';
import { AccountView, accountStatus, applyLevels } from './account-view';
import { googleApi, openConsent, useGoogleAccounts } from './api';
import {
  GOOGLE_CONNECTOR_ROUTE, accountHref, accountTone, connectorAbsent, servicesAsked,
  type GoogleAccount, type GoogleAccountsAnswer,
} from './model';
import { AccountInitial, GoogleBreadcrumb, GoogleHeader, GoogleMark, serviceName } from './parts';
import { PluginConsentView } from './plugin-consent';
import { connectorStatus } from './status';

/** The flow id the daemon labels the connector's consents with (`GOOGLE_FLOW_ID`). */
const GOOGLE_FLOW = 'google:connector';

/** An account's line in the list: its services, or what it waits for. */
function accountLine(account: GoogleAccount): string {
  if (account.state === 'reconnect_required') return accountStatus(account);
  const services = servicesAsked(account).map(serviceName);
  return services.length > 0 ? services.join(', ') : t('googleConnector.account.noService');
}

function AccountRow({ account, busy, onOpen, onReconnect }: {
  account: GoogleAccount;
  busy: boolean;
  onOpen: () => void;
  onReconnect: () => void;
}): ReactElement {
  const reconnect = account.state === 'reconnect_required';
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg pr-3 hover:bg-background/60" data-google-account-row={account.id}>
      <button type="button" onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-3 py-2.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
        <AccountInitial email={account.email} />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="block truncate text-[13px] font-medium">{account.email}</span>
          <TonePill tone={accountTone(account)}>{accountLine(account)}</TonePill>
        </span>
        {reconnect ? null : <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
      </button>
      {reconnect
        ? <Button type="button" size="sm" className="h-8" onClick={onReconnect} disabled={busy} data-row-reconnect>{t('googleConnector.action.reconnect')}</Button>
        : null}
    </div>
  );
}

function AccountsList({ answer, refresh, open }: {
  answer: GoogleAccountsAnswer;
  refresh: () => Promise<void>;
  open: (id: string) => void;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  const status = connectorStatus(answer);
  const { connector, accounts } = answer;
  const canConnect = connector.available && connector.vault;

  // Straight to Google, every service asked at its highest level: the person
  // unticks there what agents should not have (decision of 5 December 2026,
  // docs/ADR-GOOGLE-AGENTS-CONNECTOR.md §1). The account view lowers or raises later.
  const connect = async () => {
    setBusy(true);
    try {
      const started = await googleApi.connect();
      if (started.authorize_url) openConsent(started.authorize_url);
      toast.info(started.remote ? t('googleConnector.connect.remote') : t('googleConnector.toast.consentOpened'));
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const reconnect = async (account: GoogleAccount) => {
    setBusy(true);
    await applyLevels(account, undefined, refresh);
    setBusy(false);
  };

  return (
    <div className="space-y-6">
      <GoogleHeader
        mark={<GoogleMark className="size-7" />}
        title={t('googleConnector.title')}
        status={<>
          <TonePill tone={status.tone} data-connector-status>{status.text}</TonePill>
          {connector.available && connector.testing
            ? <TonePill tone="action" data-connector-testing>{t('googleConnector.status.testing')}</TonePill>
            : null}
        </>}
      />
      <ProviderSection title={t('googleConnector.section.accounts')}>
        {accounts.map((account) => (
          <AccountRow key={account.id} account={account} busy={busy}
            onOpen={() => open(account.id)} onReconnect={() => void reconnect(account)} />
        ))}
        <ProviderSettingRow data-google-connect-row
          title={accounts.length === 0 ? t('googleConnector.connect.first') : t('googleConnector.connect.another')}
          status={!connector.available
            ? t('googleConnector.connect.misconfigured', { setting: connector.misconfigured_setting ?? 'google.agentClient' })
            : !connector.vault ? t('googleConnector.connect.vaultOff') : t('googleConnector.connect.services')}
          action={<Button type="button" size="sm" className="h-8" disabled={!canConnect || busy}
            onClick={() => void connect()} data-google-connect>{t('googleConnector.action.connect')}</Button>}
        />
      </ProviderSection>
    </div>
  );
}

export function GoogleConnectorPage(): ReactElement {
  const router = useRouter();
  const params = useSearchParams();
  const go = useCallback((href: string, push = true) => {
    if (push) router.push(href, { scroll: false }); else router.replace(href, { scroll: false });
  }, [router]);
  return <GoogleConnectorView params={params} go={go} />;
}

/** The page without Next's router: what it reads from the address, and how it moves. */
export function GoogleConnectorView({ params, go }: {
  params: Pick<URLSearchParams, 'get'>;
  /** Pushes `href` (or replaces the current entry when `push` is false). */
  go: (href: string, push?: boolean) => void;
}): ReactElement {
  const accountId = params.get('account');
  const consentId = params.get('consent');
  const { state, refresh } = useGoogleAccounts();

  // The outcome of a consent, once: in the tab the callback sends back here,
  // and in the one that opened it, through the callback page's broadcast.
  useEffect(() => {
    const oauth = params.get('oauth');
    if (oauth === 'success') toast.success(t('googleConnector.toast.connected'));
    else if (oauth === 'error') toast.error(t('googleConnector.toast.consentFailed', { error: (params.get('error') ?? '').slice(0, 200) || t('apiErrors.unknown') }));
    if (oauth) go(accountId ? accountHref(accountId) : GOOGLE_CONNECTOR_ROUTE, false);
  }, [params, accountId, go]);

  useEffect(() => {
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel('timon-mcp-oauth');
      channel.onmessage = (event: MessageEvent<{ ok?: boolean; mcpId?: string; error?: string }>) => {
        if (event.data?.mcpId !== GOOGLE_FLOW) return;
        if (event.data.ok) toast.success(t('googleConnector.toast.connected'));
        else if (event.data.error) toast.error(t('googleConnector.toast.consentFailed', { error: String(event.data.error).slice(0, 200) }));
      };
    } catch { /* no BroadcastChannel: the return to this page says it */ }
    return () => channel?.close();
  }, []);

  const toList = () => go(GOOGLE_CONNECTOR_ROUTE);
  const answer = state.kind === 'ready' ? state.answer : null;

  // Painted like the catch-all route (`(main)/[...route]/route-view.tsx`): until
  // the daemon has answered, then, with no Google client in this install, as a
  // route nobody registered, so a direct link shows what an unknown path shows.
  if (state.kind === 'loading' || (answer && connectorAbsent(answer.connector))) {
    return (
      <main className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground" data-google-connector-absent={answer ? '' : undefined}>
        {answer ? t('route.unknown', { path: GOOGLE_CONNECTOR_ROUTE }) : t('route.loading')}
      </main>
    );
  }
  const account = accountId && answer ? answer.accounts.find((a) => a.id === accountId) ?? null : null;

  const trail: { label: string; onClick?: () => void }[] = [
    { label: t('googleConnector.breadcrumbRoot'), onClick: () => go('/capabilities?tab=mcp') },
    { label: t('googleConnector.name'), onClick: accountId || consentId ? toList : undefined },
  ];
  if (account) trail.push({ label: account.email });
  else if (consentId) trail.push({ label: t('googleConnector.consent.crumb') });

  return (
    <div className="h-full overflow-auto px-6 pb-8 pt-4" data-google-connector-page>
      <div className="mx-auto max-w-3xl space-y-6">
        <GoogleBreadcrumb trail={trail} />
        {consentId ? <PluginConsentView key={consentId} requestId={consentId} onDone={toList} />
          : state.kind === 'failed' ? <p role="alert" className="m-0 text-[13px] text-destructive">{state.message}</p>
              : accountId
                ? account
                  ? <AccountView account={account} refresh={refresh} onGone={() => go(GOOGLE_CONNECTOR_ROUTE, false)} />
                  : (
                    <div className="space-y-3">
                      <p className="m-0 text-[13px] text-muted-foreground">{t('googleConnector.account.gone')}</p>
                      <Button type="button" variant="outline" size="sm" onClick={toList}>{t('googleConnector.consent.back')}</Button>
                    </div>
                  )
                : <AccountsList answer={state.answer} refresh={refresh} open={(id) => go(accountHref(id))} />}
      </div>
    </div>
  );
}
