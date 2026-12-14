'use client';

import { useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { BrandLogo } from '@/components/brand-logo';
import { OnboardingBackdrop } from '@/components/onboarding-backdrop';
import { Button } from '@/components/ui/button';
import { OAUTH_AUTHORIZE_PATH } from '@/lib/auth';
import { useCapabilities } from '@/lib/capabilities';
import { t } from '@/lib/i18n';
import {
  consentParams, decideConsent, previewConsent, type ConsentPreview, type ConsentRefusal,
} from '@/lib/mcp-remote-access';

/**
 * The page an outside MCP client (Claude, ChatGPT, Cursor…) opens when a
 * person adds Timon to it: who asks, as whom it will act, Allow or Deny.
 * Outside the cockpit shell, like the sign-in page it follows. The daemon
 * checks the request twice (here, and again on the decision) and answers
 * where the browser goes next; this page never builds that address itself.
 */
function Shell({ children }: { children: ReactNode }): ReactElement {
  return (
    <OnboardingBackdrop center className="max-w-sm">
      <div className="mb-8 flex justify-center">
        <BrandLogo className="h-11" alt="Timon" />
      </div>
      <div className="rounded-xl bg-card p-6 shadow-elev-2 sm:p-7">{children}</div>
    </OnboardingBackdrop>
  );
}

type View =
  | { kind: 'loading' }
  | { kind: 'ask'; preview: ConsentPreview }
  | { kind: 'leaving'; approved: boolean }
  | { kind: 'error'; message: string };

function refusalView(refusal: ConsentRefusal): View | null {
  if (refusal.kind === 'signed_out') {
    window.location.replace(`/login?next=${encodeURIComponent(OAUTH_AUTHORIZE_PATH + window.location.search)}`);
    return null;
  }
  if (refusal.kind === 'refused' && refusal.redirect) {
    window.location.replace(refusal.redirect);
    return { kind: 'leaving', approved: false };
  }
  const code = refusal.kind === 'refused' ? refusal.code : '';
  const key = code === 'invalid_client' ? 'unknownClient' : code === 'invalid_request' ? 'badRedirect' : 'failed';
  return { kind: 'error', message: t(`remoteAccess.consent.${key}`) };
}

export default function AuthorizePage(): ReactElement {
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [busy, setBusy] = useState(false);
  const params = useMemo(() => (typeof window === 'undefined' ? {} : consentParams(window.location.search)), []);
  // Switched off on the daemon (the default), this page does not exist.
  const caps = useCapabilities();
  const enabled = caps?.remoteMcp === true;

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void previewConsent(params).then((out) => {
      if (!alive) return;
      if (out.ok) { setView({ kind: 'ask', preview: out.value }); return; }
      const next = refusalView(out.refusal);
      if (next) setView(next);
    });
    return () => { alive = false; };
  }, [params, enabled]);

  const decide = async (approve: boolean) => {
    setBusy(true);
    const out = await decideConsent(params, approve);
    if (out.ok) {
      setView({ kind: 'leaving', approved: approve });
      window.location.assign(out.redirect);
      return;
    }
    setBusy(false);
    const next = refusalView(out.refusal);
    if (next) setView(next);
  };

  if (caps && !enabled) notFound();
  if (view.kind === 'loading') {
    return <Shell><p className="m-0 text-sm text-muted-foreground">{t('common.loading')}</p></Shell>;
  }
  if (view.kind === 'error') {
    return (
      <Shell>
        <h1 className="m-0 text-lg font-semibold tracking-tight">{t('remoteAccess.consent.errorTitle')}</h1>
        <p className="mt-1.5 mb-0 text-sm text-muted-foreground">{view.message}</p>
      </Shell>
    );
  }
  if (view.kind === 'leaving') {
    return (
      <Shell>
        <h1 className="m-0 text-lg font-semibold tracking-tight">
          {t(view.approved ? 'remoteAccess.consent.allowedTitle' : 'remoteAccess.consent.deniedTitle')}
        </h1>
        <p className="mt-1.5 mb-0 text-sm text-muted-foreground">{t('remoteAccess.consent.backToApp')}</p>
      </Shell>
    );
  }
  const { client, account } = view.preview;
  return (
    <Shell>
      <h1 className="m-0 text-lg font-semibold tracking-tight">{t('remoteAccess.consent.title', { name: client.name })}</h1>
      <p className="mt-2 mb-0 text-sm text-muted-foreground">
        {t('remoteAccess.consent.actsAs', { email: account.email || account.name })}
      </p>
      <ul className="mt-4 mb-0 list-none space-y-1.5 rounded-lg bg-muted px-3.5 py-3 text-[13px]">
        <li>{t('remoteAccess.consent.grants')}</li>
        {client.redirectHost ? <li className="text-muted-foreground">{t('remoteAccess.consent.returnsTo', { host: client.redirectHost })}</li> : null}
        <li className="text-muted-foreground">{t('remoteAccess.consent.revocable')}</li>
      </ul>
      <div className="mt-6 flex justify-end gap-2">
        <Button type="button" variant="ghost" disabled={busy} onClick={() => void decide(false)}>
          {t('remoteAccess.consent.deny')}
        </Button>
        <Button type="button" disabled={busy} onClick={() => void decide(true)}>
          {t('remoteAccess.consent.allow')}
        </Button>
      </div>
    </Shell>
  );
}
