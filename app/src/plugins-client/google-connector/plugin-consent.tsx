'use client';

/**
 * A plugin asks for a Google account (`ctx.google.requestScopes`): before
 * anything reaches Google, the person sees which plugin, which account and
 * which access, and authorizes or declines it here. Only "Authorize" opens
 * Google's consent; the account is then granted to that plugin for those
 * scopes alone.
 */

import { useEffect, useState, type ReactElement } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ProviderSection, ProviderSettingRow } from '@/components/provider-page/provider-section';
import { TonePill } from '@/components/provider-page/provider-status-pill';
import { t } from '@/lib/i18n';
import { GoogleCallError, googleApi, openConsent } from './api';
import { scopesByService, type GooglePluginConsent } from './model';
import { GoogleHeader, GoogleMark, ServiceIcon, serviceName } from './parts';

type Loaded = { kind: 'loading' } | { kind: 'gone' } | { kind: 'failed'; message: string } | { kind: 'ready'; request: GooglePluginConsent };

export function PluginConsentView({ requestId, onDone }: { requestId: string; onDone: () => void }): ReactElement {
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    googleApi.consent(requestId)
      .then((request) => { if (live) setLoaded({ kind: 'ready', request }); })
      .catch((err: unknown) => {
        if (!live) return;
        setLoaded(err instanceof GoogleCallError && err.status === 404 ? { kind: 'gone' } : { kind: 'failed', message: (err as Error).message });
      });
    return () => { live = false; };
  }, [requestId]);

  if (loaded.kind === 'loading') return <p className="m-0 text-[13px] text-muted-foreground">{t('common.loading')}</p>;
  if (loaded.kind === 'failed') return <p role="alert" className="m-0 text-[13px] text-destructive">{loaded.message}</p>;
  if (loaded.kind === 'gone') {
    return (
      <div className="space-y-3" data-plugin-consent="gone">
        <p className="m-0 text-[13px] text-muted-foreground">{t('googleConnector.consent.gone')}</p>
        <Button type="button" variant="outline" size="sm" onClick={onDone}>{t('googleConnector.consent.back')}</Button>
      </div>
    );
  }

  const { request } = loaded;
  const plugin = request.plugin.name || request.plugin.id;

  const authorize = async () => {
    setBusy(true);
    try {
      const started = await googleApi.authorize(requestId);
      if (started.authorize_url) {
        openConsent(started.authorize_url);
        toast.info(started.remote ? t('googleConnector.connect.remote') : t('googleConnector.toast.consentOpened'));
      } else {
        toast.success(t('googleConnector.toast.granted', { plugin }));
      }
      onDone();
    } catch (err) {
      toast.error((err as Error).message);
      setBusy(false);
    }
  };

  const decline = async () => {
    setBusy(true);
    try {
      await googleApi.decline(requestId);
      toast.success(t('googleConnector.toast.declined', { plugin }));
    } catch {
      // Already gone: declining it again changes nothing.
    }
    onDone();
  };

  return (
    <div className="space-y-6" data-plugin-consent={request.plugin.id}>
      <GoogleHeader
        mark={<GoogleMark className="size-7" />}
        title={t('googleConnector.consent.title', { plugin })}
        status={<TonePill tone="action">{t('googleConnector.consent.waiting')}</TonePill>}
      />
      <ProviderSection title={t('googleConnector.consent.request')}>
        <ProviderSettingRow title={t('googleConnector.consent.plugin')} status={plugin} />
        <ProviderSettingRow title={t('googleConnector.consent.account')}
          status={request.email ?? t('googleConnector.consent.anyAccount')} />
      </ProviderSection>
      <ProviderSection title={t('googleConnector.section.access')}>
        {scopesByService(request.scopes).map(({ service, scopes }) => (
          <ProviderSettingRow key={service} data-consent-service={service}
            leading={<ServiceIcon service={service} className="text-muted-foreground" />}
            title={serviceName(service)}
            status={scopes.join(', ')} />
        ))}
      </ProviderSection>
      {request.remote ? <p className="m-0 text-xs text-muted-foreground" data-google-remote>{t('googleConnector.connect.remote')}</p> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={() => void decline()} disabled={busy} data-consent-decline>
          {t('googleConnector.action.decline')}
        </Button>
        <Button type="button" onClick={() => void authorize()} disabled={busy} data-consent-authorize>
          {t('googleConnector.action.authorize')}
        </Button>
      </div>
    </div>
  );
}
