'use client';

/**
 * The mailed code an invited person types before the app opens
 * (docs/EMAIL-CODES.md, "Accepting an invitation"). The daemon keeps the
 * session limited to the code routes until then (`email_code_required`), so
 * this screen is all such an account sees: right after accepting, and at every
 * later visit or sign-in until the code is in.
 *
 * Accepting sends the first code at once (`autoSend`): the person just asked
 * for their account. A later visit waits for "Send the code", so a reload does
 * not mail again. Confirmed, the page starts afresh on the app: its stores were
 * mounted under the limited session.
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { LogOut, Mail } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EmailCodeHost, useNow, type EmailCodeResent, type EmailCodeVerdict } from '@/components/email-code/email-code';
import {
  confirmEmailVerification, requestEmailVerification, resendEmailVerification, RESTART_CODES, type CodeChallenge,
} from '@/components/email-code/email-code-api';
import { expiredChallenge, failureText, type CodeFailure } from '@/components/email-code/email-code-failure';
import { OnboardingBackdrop } from '@/components/onboarding-backdrop';
import { BrandLogo } from '@/components/brand-logo';
import { forgetAllChatMissions } from '@/lib/chat-mission-cache';
import { forgetAccountPrivateStorage } from '@/lib/account-private-storage';
import { t } from '@/lib/i18n';

/** Nothing left to confirm: the app is open. */
const SETTLED = 'email_already_confirmed';

function openApp(): void {
  forgetAllChatMissions();
  window.location.replace('/');
}

async function signOut(): Promise<void> {
  try {
    await fetch('/api/ui/auth/logout', { method: 'POST', credentials: 'same-origin' });
  } finally {
    forgetAllChatMissions();
    forgetAccountPrivateStorage();
    window.location.replace('/login');
  }
}

export function VerifyEmailStep({ email, autoSend = false }: { email: string; autoSend?: boolean }): ReactElement {
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<CodeChallenge | null>(null);
  const [failure, setFailure] = useState<CodeFailure | null>(null);
  const waiting = failureText(failure, now);
  const blocked = failure?.retryUntil != null && waiting !== null;
  const sentOnce = useRef(false);

  const ask = useCallback(async (): Promise<CodeChallenge | CodeFailure> => {
    const answer = await requestEmailVerification();
    return answer.ok ? answer.value : answer.failure;
  }, []);

  const send = useCallback(async (): Promise<void> => {
    setBusy(true);
    setFailure(null);
    const answer = await ask();
    setBusy(false);
    if ('challengeId' in answer) { setChallenge(answer); return; }
    if (answer.code === SETTLED) { openApp(); return; }
    setFailure(answer);
  }, [ask]);

  useEffect(() => {
    // Once, even when a development render mounts the effect twice.
    if (!autoSend || sentOnce.current) return;
    sentOnce.current = true;
    void send();
  }, [autoSend, send]);

  const verify = useCallback(async (code: string): Promise<EmailCodeVerdict> => {
    if (!challenge) return { ok: false, failure: expiredChallenge() };
    const answer = await confirmEmailVerification({ challengeId: challenge.challengeId, code });
    return answer.ok ? { ok: true } : { ok: false, failure: answer.failure };
  }, [challenge]);

  const resend = useCallback(async (): Promise<EmailCodeResent> => {
    if (!challenge) return { ok: false, failure: expiredChallenge() };
    const answer = await resendEmailVerification(challenge.challengeId);
    if (answer.ok) return { ok: true, resendAt: answer.value.resendAt };
    if (answer.failure.code && RESTART_CODES.has(answer.failure.code)) {
      const fresh = await ask();
      if (!('challengeId' in fresh)) return { ok: false, failure: fresh };
      setChallenge(fresh);
      return { ok: true, resendAt: fresh.resendAt };
    }
    return { ok: false, failure: answer.failure };
  }, [challenge, ask]);

  const back = useCallback((): void => { setChallenge(null); }, []);

  return (
    <OnboardingBackdrop center className="max-w-[560px]">
      {challenge ? (
        <div data-verify-email="code" className="flex w-full flex-col items-center">
          <EmailCodeHost
            purpose="verify"
            email={email}
            resendAt={challenge.resendAt}
            verify={verify}
            resend={resend}
            onVerified={openApp}
            changeEmail={back}
            emailFixed
          />
        </div>
      ) : (
        <div data-verify-email="ask" className="flex w-full max-w-[440px] flex-col items-center text-center">
          <BrandLogo className="mb-7 h-12" alt="Timon" />
          <h1 className="text-[28px] font-bold leading-tight tracking-[-0.02em]">{t('verifyEmail.title')}</h1>
          <p className="mt-2.5 text-[15px] text-muted-foreground">{t('verifyEmail.description', { email })}</p>
          <Button className="mt-6 w-full" disabled={busy || blocked} onClick={() => { void send(); }}>
            <Mail className="h-4 w-4" aria-hidden />
            {busy ? t('verifyEmail.sending') : t('verifyEmail.send')}
          </Button>
          <p role="status" aria-live="polite" data-verify-email-status="" className="mt-3 min-h-5 text-[12.5px] tabular-nums text-destructive">
            {waiting}
          </p>
          <Button variant="ghost" size="sm" className="mt-2 text-muted-foreground" onClick={() => { void signOut(); }}>
            <LogOut className="h-4 w-4" aria-hidden />
            {t('verifyEmail.signOut')}
          </Button>
        </div>
      )}
    </OnboardingBackdrop>
  );
}
